import { NextResponse } from "next/server";

import { readPosts, sanitisePatch, updatePosts } from "@/lib/excel";
import { readMetadata, syncImports } from "@/lib/importer";
import { schedulerInfo } from "@/lib/publisher";

export const dynamic = "force-dynamic";

/** GET /api/posts — every row plus per-run video info (duration, label) for the cards. */
export async function GET() {
  try {
    await syncImports();
    const posts = await readPosts();
    const runs = [...new Set(posts.map((p) => p.run))];
    const videos: Record<string, { label: string; duration: number; kind: string }> = {};
    for (const run of runs) {
      const meta = await readMetadata(run);
      for (const item of meta?.items ?? []) {
        videos[`${run}|${item.key}`] = { label: item.label, duration: item.duration, kind: item.kind };
      }
    }
    return NextResponse.json({ posts, videos, scheduler: schedulerInfo() });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Lỗi không xác định";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

/**
 * PATCH /api/posts — edit text / schedule of rows that have not been handed over yet.
 * Body: { updates: [{ id, title?, description?, tags?, scheduledDate? }] }
 */
export async function PATCH(request: Request) {
  const body = (await request.json().catch(() => ({}))) as { updates?: Record<string, unknown>[] };
  const updates = new Map<number, ReturnType<typeof sanitisePatch>>();
  for (const u of body.updates ?? []) {
    const id = Number(u.id);
    if (Number.isFinite(id)) updates.set(id, sanitisePatch(u));
  }
  try {
    const posts = await updatePosts((all) =>
      all.map((p) => {
        const u = updates.get(p.id);
        // Rows already uploading or handed over are frozen: editing them here would not change the platform.
        if (!u || p.status === "inprogress" || p.status === "done") return p;
        return { ...p, ...u };
      }),
    );
    return NextResponse.json({ posts });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Lỗi không xác định";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
