import { NextResponse } from "next/server";

import { normaliseDate, parseScheduledDate } from "@/lib/datetime";
import { readPosts, updatePosts } from "@/lib/excel";
import { kick, schedulerInfo } from "@/lib/publisher";

export const dynamic = "force-dynamic";

/**
 * POST /api/publish — queue rows for publishing, or take them back.
 *
 * Body: { ids: number[], action?: "schedule" | "cancel", scheduledDate?: string }
 *   schedule — draft/error → todo (optionally setting the date first), then kick the scheduler
 *   cancel   — todo → draft (only rows the scheduler has not picked up yet)
 */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as {
    ids?: unknown[];
    action?: string;
    scheduledDate?: string;
  };
  const ids = new Set((body.ids ?? []).map(Number).filter(Number.isFinite));
  if (!ids.size) return NextResponse.json({ error: "Chưa chọn bài nào." }, { status: 400 });

  const action = body.action === "cancel" ? "cancel" : "schedule";
  const date = body.scheduledDate !== undefined ? normaliseDate(body.scheduledDate) : undefined;
  if (body.scheduledDate && !date) {
    return NextResponse.json({ error: "Ngày giờ không hợp lệ." }, { status: 400 });
  }
  if (date && (parseScheduledDate(date)?.getTime() ?? 0) < Date.now()) {
    return NextResponse.json({ error: "Ngày giờ đăng đã qua. Chọn thời điểm trong tương lai hoặc để trống để đăng ngay." }, { status: 400 });
  }

  try {
    let changed = 0;
    await updatePosts((posts) =>
      posts.map((p) => {
        if (!ids.has(p.id)) return p;
        if (action === "cancel") {
          if (p.status !== "todo") return p;
          changed++;
          return { ...p, status: "draft", note: "" };
        }
        if (p.status !== "draft" && p.status !== "error") return p;
        if (!p.description.trim() && !p.title.trim()) return p;
        changed++;
        return { ...p, status: "todo", scheduledDate: date ?? p.scheduledDate, note: "Đang chờ đăng" };
      }),
    );
    if (action === "schedule" && changed) kick();
    return NextResponse.json({ changed, posts: await readPosts(), scheduler: schedulerInfo() });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Lỗi không xác định";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
