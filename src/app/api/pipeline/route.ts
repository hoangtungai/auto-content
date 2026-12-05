import { NextResponse } from "next/server";

import { syncImports } from "@/lib/importer";
import { listInputs, listRuns, readStatus, startPipeline, stopPipeline } from "@/lib/pipeline";

export const dynamic = "force-dynamic";

const errorJson = (error: unknown, status = 500) =>
  NextResponse.json({ error: error instanceof Error ? error.message : "Lỗi không xác định" }, { status });

/** GET /api/pipeline[?run=<id>] — inputs, run list, and the selected (default: latest) run's status. */
export async function GET(request: Request) {
  try {
    const wanted = new URL(request.url).searchParams.get("run");
    const runs = await listRuns();
    const selected = wanted ? await readStatus(wanted) : runs[0] ?? null;
    // A finished run's metadata lands in the spreadsheet as soon as anyone looks.
    if (runs.some((r) => r.state === "done")) await syncImports();
    return NextResponse.json({
      inputs: await listInputs(),
      runs: runs.map((r) => ({ run_id: r.run_id, state: r.state, created_at: r.created_at, options: r.options })),
      status: selected,
    });
  } catch (error) {
    return errorJson(error);
  }
}

/**
 * POST /api/pipeline — start a run.
 * Body: { shorts?: number, shortMin?: number, shortMax?: number } or { resume: "<run id>" }
 */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const int = (v: unknown, def: number, lo: number, hi: number) => {
    const n = Math.round(Number(v));
    return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : def;
  };
  const shortMin = int(body.shortMin, 30, 10, 85);
  const shortMax = Math.max(shortMin + 5, int(body.shortMax, 60, 15, 90));
  try {
    const run = await startPipeline({
      shorts: int(body.shorts, 0, 0, 10),
      shortMin,
      shortMax,
      resume: typeof body.resume === "string" ? body.resume : undefined,
    });
    return NextResponse.json({ run, status: await readStatus(run) });
  } catch (error) {
    return errorJson(error, 400);
  }
}

/** DELETE /api/pipeline?run=<id> — stop a running pipeline. */
export async function DELETE(request: Request) {
  const run = new URL(request.url).searchParams.get("run");
  if (!run) return errorJson(new Error("Thiếu run."), 400);
  try {
    await stopPipeline(run);
    return NextResponse.json({ status: await readStatus(run) });
  } catch (error) {
    return errorJson(error, 400);
  }
}
