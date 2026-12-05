/**
 * Facebook Page — video publishing with server-side scheduling.
 *
 *   short (≤ 90s, 9:16) → Reels:      POST /{page}/video_reels start → rupload → finish
 *                                       video_state=SCHEDULED + scheduled_publish_time
 *   long  (16:9)        → Page video: resumable POST graph-video /{page}/videos
 *                                       published=false + scheduled_publish_time
 *
 * Scheduling model: like YouTube, NOT like TikTok — Facebook keeps the schedule
 * and publishes by itself, so `done` means "handed to Facebook". The app does
 * not need to be running when the time comes.
 *
 * Auth: Page access token from .env (pages_manage_posts, pages_read_engagement,
 * pages_show_list).
 */
import fs from "node:fs/promises";

import { describeDate, MIN_SCHEDULE_LEAD_MS, parseScheduledDate } from "./datetime";
import { resolveVideoPath } from "./paths";
import type { Post } from "./types";

const GRAPH_VERSION = process.env.FACEBOOK_GRAPH_VERSION?.trim() || "v21.0";
const GRAPH_HOST =
  process.env.FACEBOOK_GRAPH_BASE_URL?.trim().replace(/\/$/, "") || "https://graph.facebook.com";
const GRAPH_VIDEO_HOST =
  process.env.FACEBOOK_GRAPH_VIDEO_BASE_URL?.trim().replace(/\/$/, "") ||
  (process.env.FACEBOOK_GRAPH_BASE_URL ? GRAPH_HOST : "https://graph-video.facebook.com");
const RUPLOAD_HOST =
  process.env.FACEBOOK_RUPLOAD_BASE_URL?.trim().replace(/\/$/, "") || "https://rupload.facebook.com";
const GRAPH_BASE = `${GRAPH_HOST}/${GRAPH_VERSION}`;

/** Reels are sent in one request, so the file is held in memory. Memory guard, not Facebook's limit. */
const MAX_REEL_BYTES = 1024 * 1024 * 1024;

export class FacebookError extends Error {}

type Credentials = { pageId: string; accessToken: string };

export function getCredentials(): Credentials {
  const pageId = process.env.FACEBOOK_PAGE_ID?.trim();
  const accessToken = process.env.FACEBOOK_PAGE_ACCESS_TOKEN?.trim();
  const missing: string[] = [];
  if (!pageId) missing.push("FACEBOOK_PAGE_ID");
  if (!accessToken) missing.push("FACEBOOK_PAGE_ACCESS_TOKEN");
  if (missing.length) {
    throw new FacebookError(
      `Thiếu biến môi trường: ${missing.join(", ")}. Hãy điền vào file .env rồi khởi động lại server.`,
    );
  }
  return { pageId: pageId!, accessToken: accessToken! };
}

export function isConfigured(): boolean {
  try {
    getCredentials();
    return true;
  } catch {
    return false;
  }
}

type GraphErrorBody = {
  error?: { message?: string; code?: number; error_subcode?: number; error_user_msg?: string };
};

const ERROR_HINTS: Record<number, string> = {
  190: "Page Access Token không hợp lệ hoặc đã hết hạn. Lấy token mới (long-lived) rồi khởi động lại server.",
  10: "Token thiếu quyền đăng video. Cần pages_show_list, pages_read_engagement, pages_manage_posts.",
  200: "Token thiếu quyền đăng video lên Page (pages_manage_posts).",
  100: "Tham số không hợp lệ — thường là Scheduled Date nằm ngoài khoảng Facebook cho phép (10 phút – 75 ngày).",
};

function describeGraphError(body: GraphErrorBody | null, status: number): string {
  const err = body?.error;
  if (!err) return `HTTP ${status}`;
  const raw = err.error_user_msg || err.message || `HTTP ${status}`;
  const code = err.code !== undefined ? ` (code ${err.code}${err.error_subcode ? `/${err.error_subcode}` : ""})` : "";
  const hint = err.code !== undefined ? ERROR_HINTS[err.code] : undefined;
  return hint ? `${hint} — ${raw}${code}` : `${raw}${code}`;
}

async function graph<T>(
  method: "GET" | "POST",
  url: string,
  params: Record<string, string> | FormData,
): Promise<T> {
  const isForm = params instanceof FormData;
  const query = isForm ? null : new URLSearchParams(params);
  const response = await fetch(method === "GET" ? `${url}?${query}` : url, {
    method,
    headers: method === "POST" && !isForm ? { "Content-Type": "application/x-www-form-urlencoded" } : undefined,
    body: method === "POST" ? (isForm ? params : query) : undefined,
  });
  const json = (await response.json().catch(() => null)) as (T & GraphErrorBody) | null;
  if (!response.ok || !json || json.error) throw new FacebookError(describeGraphError(json, response.status));
  return json;
}

/** Caption = Description (Title is only used by YouTube). */
export function composeCaption(post: Post): string {
  return post.description.trim();
}

/**
 * Unix timestamp for scheduled_publish_time, or null to publish immediately.
 * Facebook needs ≥ 10 minutes of lead time; the upper bound is left to Facebook
 * so its own error message reaches the user verbatim.
 */
function scheduledTimestamp(post: Post): number | null {
  if (!post.scheduledDate.trim()) return null;
  const when = parseScheduledDate(post.scheduledDate);
  if (!when) throw new FacebookError("Scheduled Date không đúng định dạng YYYY-MM-DD HH:mm.");
  const leadMs = when.getTime() - Date.now();
  if (leadMs < MIN_SCHEDULE_LEAD_MS) {
    const minutes = Math.floor(leadMs / 60000);
    const late = minutes < 0 ? `đã qua ${Math.abs(minutes)} phút` : `chỉ còn ${minutes} phút`;
    throw new FacebookError(
      `Scheduled Date (${describeDate(when)}) ${late}. Facebook yêu cầu lịch đăng cách hiện tại ít nhất 10 phút ` +
        "(hoặc để trống để đăng ngay).",
    );
  }
  return Math.floor(when.getTime() / 1000);
}

async function videoFile(post: Post): Promise<{ path: string; size: number }> {
  const filePath = resolveVideoPath(post.video);
  if (!filePath) throw new FacebookError(`Đường dẫn video không hợp lệ: "${post.video}".`);
  try {
    const size = (await fs.stat(filePath)).size;
    if (size === 0) throw new FacebookError(`Video "${post.video}" rỗng (0 byte).`);
    return { path: filePath, size };
  } catch (error) {
    if (error instanceof FacebookError) throw error;
    throw new FacebookError(`Không tìm thấy video "${post.video}" trong output/.`);
  }
}

// --- Reels -------------------------------------------------------------------

async function publishReel(post: Post, creds: Credentials, publishAt: number | null): Promise<string> {
  const file = await videoFile(post);
  if (file.size > MAX_REEL_BYTES) throw new FacebookError("Video lớn hơn 1GB, quá lớn để đăng Reels.");

  const start = await graph<{ video_id?: string; upload_url?: string }>(
    "POST",
    `${GRAPH_BASE}/${creds.pageId}/video_reels`,
    { upload_phase: "start", access_token: creds.accessToken },
  );
  if (!start.video_id) throw new FacebookError("Facebook không trả về video_id cho Reels.");

  const uploadUrl = process.env.FACEBOOK_RUPLOAD_BASE_URL || !start.upload_url
    ? `${RUPLOAD_HOST}/video-upload/${GRAPH_VERSION}/${start.video_id}`
    : start.upload_url;
  const bytes = await fs.readFile(file.path);
  const up = await fetch(uploadUrl, {
    method: "POST",
    headers: {
      Authorization: `OAuth ${creds.accessToken}`,
      offset: "0",
      file_size: String(bytes.length),
      "Content-Type": "application/octet-stream",
    },
    body: new Uint8Array(bytes),
  });
  const upJson = (await up.json().catch(() => null)) as ({ success?: boolean } & GraphErrorBody) | null;
  if (!up.ok || upJson?.error || upJson?.success === false) {
    throw new FacebookError(`Upload Reels thất bại: ${describeGraphError(upJson, up.status)}`);
  }

  const finish: Record<string, string> = {
    upload_phase: "finish",
    video_id: start.video_id,
    description: composeCaption(post),
    access_token: creds.accessToken,
    video_state: publishAt ? "SCHEDULED" : "PUBLISHED",
  };
  if (publishAt) finish.scheduled_publish_time = String(publishAt);
  const done = await graph<{ success?: boolean }>("POST", `${GRAPH_BASE}/${creds.pageId}/video_reels`, finish);
  if (done.success === false) throw new FacebookError("Facebook từ chối hoàn tất Reels.");
  return start.video_id;
}

// --- Page video (resumable) ----------------------------------------------------

async function publishPageVideo(post: Post, creds: Credentials, publishAt: number | null): Promise<string> {
  const file = await videoFile(post);
  const url = `${GRAPH_VIDEO_HOST}/${GRAPH_VERSION}/${creds.pageId}/videos`;

  const start = await graph<{ upload_session_id?: string; video_id?: string; start_offset?: string; end_offset?: string }>(
    "POST",
    url,
    { upload_phase: "start", file_size: String(file.size), access_token: creds.accessToken },
  );
  if (!start.upload_session_id || !start.video_id) {
    throw new FacebookError("Facebook không trả về upload_session_id.");
  }

  // Facebook decides the chunk boundaries: send [start_offset, end_offset) until they meet.
  const handle = await fs.open(file.path, "r");
  try {
    let from = Number(start.start_offset ?? 0);
    let to = Number(start.end_offset ?? file.size);
    while (from < to) {
      const length = to - from;
      const buffer = Buffer.alloc(length);
      await handle.read(buffer, 0, length, from);
      const form = new FormData();
      form.append("upload_phase", "transfer");
      form.append("upload_session_id", start.upload_session_id);
      form.append("start_offset", String(from));
      form.append("access_token", creds.accessToken);
      form.append("video_file_chunk", new Blob([new Uint8Array(buffer)]), "chunk");
      const next = await graph<{ start_offset?: string; end_offset?: string }>("POST", url, form);
      from = Number(next.start_offset);
      to = Number(next.end_offset);
    }
  } finally {
    await handle.close();
  }

  const finish: Record<string, string> = {
    upload_phase: "finish",
    upload_session_id: start.upload_session_id,
    description: composeCaption(post),
    access_token: creds.accessToken,
  };
  if (publishAt) {
    finish.published = "false";
    finish.scheduled_publish_time = String(publishAt);
  }
  await graph<{ success?: boolean }>("POST", url, finish);
  return start.video_id;
}

/**
 * Hands one video to Facebook. With a Scheduled Date it is scheduled on
 * Facebook's side; without one it goes live now. Returns the video id.
 */
export async function publishVideo(post: Post): Promise<string> {
  const creds = getCredentials();
  const publishAt = scheduledTimestamp(post);
  return post.kind === "short"
    ? publishReel(post, creds, publishAt)
    : publishPageVideo(post, creds, publishAt);
}

/** Connection check for the UI: token valid + which Page it posts to. */
export async function checkConnection(): Promise<string> {
  const { pageId, accessToken } = getCredentials();
  const json = await graph<{ name?: string }>("GET", `${GRAPH_BASE}/${pageId}`, {
    fields: "name",
    access_token: accessToken,
  });
  return json.name || pageId;
}
