import { spawn } from "node:child_process";
import { NextResponse } from "next/server";

import { refreshDrafts } from "@/lib/importer";
import { isSafeRunId, ROOT_DIR } from "@/lib/paths";
import { pythonBin, readStatus } from "@/lib/pipeline";

export const dynamic = "force-dynamic";
export const maxDuration = 900;

const busy = new Set<string>();

/**
 * POST /api/metadata — { run } — ask Claude to rewrite title/description/tags/captions
 * for a finished run, then refresh the rows that are still drafts.
 */
export async function POST(request: Request) {
  const { run } = (await request.json().catch(() => ({}))) as { run?: string };
  if (!run || !isSafeRunId(run)) return NextResponse.json({ error: "Run không hợp lệ." }, { status: 400 });
  const status = await readStatus(run);
  if (!status || status.state !== "done") {
    return NextResponse.json({ error: "Lượt chạy chưa xong, chưa tạo lại metadata được." }, { status: 400 });
  }
  if (busy.has(run)) return NextResponse.json({ error: "Đang tạo lại metadata cho lượt này." }, { status: 409 });

  busy.add(run);
  try {
    const output = await new Promise<string>((resolve, reject) => {
      const child = spawn(pythonBin(), ["-m", "autoedit", "metadata", "--run", run], {
        cwd: ROOT_DIR,
        env: { ...process.env, PYTHONUNBUFFERED: "1" },
      });
      let log = "";
      child.stdout.on("data", (d) => (log += d));
      child.stderr.on("data", (d) => (log += d));
      child.on("close", (code) => (code === 0 ? resolve(log) : reject(new Error(log.slice(-1500)))));
    });
    await refreshDrafts(run);
    return NextResponse.json({ ok: true, log: output.slice(-800) });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Lỗi không xác định";
    return NextResponse.json({ error: message }, { status: 500 });
  } finally {
    busy.delete(run);
  }
}
