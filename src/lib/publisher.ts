/**
 * The publishing queue.
 *
 * Rows the user schedules become `todo`. A tick (every minute, plus right after
 * the user clicks) walks the queue one row at a time:
 *
 *   YouTube, Facebook  — have server-side scheduling, so they are uploaded at
 *                        once with the Scheduled Date attached; the platform
 *                        publishes by itself later. `done` = handed over.
 *   TikTok, Instagram  — have NO scheduling field. The row waits until its
 *                        Scheduled Date (minus a small lookahead) and is then
 *                        published for real. `done` = live (TikTok inbox: in drafts).
 *                        This only happens while the server is running.
 *
 * Lifecycle: todo → inprogress → done | error. A crash mid-upload leaves the
 * row at inprogress on purpose — retrying blindly could post twice.
 */
import { describeDate, parseScheduledDate } from "./datetime";
import { readPosts, updatePosts } from "./excel";
import * as facebook from "./facebook";
import * as instagram from "./instagram";
import * as tiktok from "./tiktok";
import { isConnected as tiktokConnected } from "./tiktok-auth";
import * as youtube from "./youtube";
import { isConnected as youtubeConnected } from "./youtube-auth";
import type { Platform, Post } from "./types";

const LOOKAHEAD_MS = (Number(process.env.TIKTOK_DUE_LOOKAHEAD_MINUTES) || 1) * 60_000;
const TICK_MS = 60_000;

type SchedulerState = { running: boolean; timer?: NodeJS.Timeout; lastTick?: string; current?: number | null };
// globalThis: survives dev-server hot reloads, so there is only ever one timer and one lock.
const g = globalThis as unknown as { __publisher?: SchedulerState };
const state: SchedulerState = (g.__publisher ??= { running: false });

export function schedulerInfo() {
  return { running: state.running, lastTick: state.lastTick ?? null, current: state.current ?? null };
}

/** Platforms that keep the schedule themselves. */
export const SERVER_SCHEDULED: Platform[] = ["youtube", "facebook"];

function isDue(post: Post, now: number): boolean {
  if (SERVER_SCHEDULED.includes(post.platform)) return true;
  if (!post.scheduledDate) return true; // no date = as soon as possible
  const when = parseScheduledDate(post.scheduledDate);
  return when !== null && when.getTime() <= now + LOOKAHEAD_MS;
}

async function publishOne(post: Post): Promise<{ postId: string; note: string }> {
  const when = parseScheduledDate(post.scheduledDate);
  const at = when ? describeDate(when) : null;
  switch (post.platform) {
    case "youtube": {
      if (!(await youtubeConnected())) throw new Error("Chưa kết nối kênh YouTube. Bấm \"Kết nối YouTube\".");
      const id = await youtube.publishVideo(post);
      return { postId: id, note: at ? `Đã upload, YouTube tự công khai lúc ${at}` : "Đã đăng công khai trên YouTube" };
    }
    case "facebook": {
      const id = await facebook.publishVideo(post);
      return { postId: id, note: at ? `Facebook sẽ tự đăng lúc ${at}` : "Đã đăng lên Facebook" };
    }
    case "tiktok": {
      if (!(await tiktokConnected())) throw new Error("Chưa kết nối TikTok. Bấm \"Kết nối TikTok\".");
      const id = await tiktok.publishVideo(post);
      return {
        postId: id,
        note:
          tiktok.getPostMode() === "inbox"
            ? "Đã gửi vào Hộp thư TikTok — mở app TikTok, dán caption rồi bấm đăng"
            : "Đã đăng lên TikTok",
      };
    }
    case "instagram": {
      const id = await instagram.publishReel(post);
      return { postId: id, note: "Đã đăng Reels lên Instagram" };
    }
  }
}

function patch(id: number, fields: Partial<Post>) {
  return updatePosts((posts) => posts.map((p) => (p.id === id ? { ...p, ...fields } : p)));
}

/** One pass over the queue. Returns how many rows were processed. */
export async function tick(): Promise<number> {
  if (state.running) return 0;
  state.running = true;
  state.lastTick = new Date().toISOString();
  let processed = 0;
  try {
    // Re-read before every row: the user may edit or cancel while uploads run.
    for (;;) {
      const now = Date.now();
      const next = (await readPosts()).find((p) => p.status === "todo" && isDue(p, now));
      if (!next) break;
      state.current = next.id;
      await patch(next.id, { status: "inprogress", note: "Đang upload ..." });
      try {
        const { postId, note } = await publishOne(next);
        await patch(next.id, { status: "done", postId, note });
      } catch (error) {
        const message = error instanceof Error ? error.message : "Lỗi không xác định";
        await patch(next.id, { status: "error", note: message });
      }
      processed++;
    }
  } finally {
    state.running = false;
    state.current = null;
  }
  return processed;
}

/** Fire-and-forget tick for API routes: the upload can take minutes, the click should not. */
export function kick(): void {
  void tick().catch((e) => console.error("[publisher]", e));
}

export function startScheduler(): void {
  if (state.timer) return;
  state.timer = setInterval(kick, TICK_MS);
  // First pass shortly after boot, to pick up anything that came due while the server was off.
  setTimeout(kick, 5_000);
  console.log("[publisher] Bộ lập lịch đăng bài đã chạy (mỗi 60 giây).");
}

/** Connection status for the UI. */
export async function connections() {
  return {
    youtube: { configured: youtube.isConfigured(), connected: await youtubeConnected() },
    tiktok: { configured: tiktok.isConfigured(), connected: await tiktokConnected(), mode: tiktok.getPostMode() },
    facebook: { configured: facebook.isConfigured(), connected: facebook.isConfigured() },
    instagram: { configured: instagram.isConfigured(), connected: instagram.isConfigured() },
  };
}
