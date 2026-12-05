/**
 * Bridge to the Python pipeline (`python -m autoedit pipeline`).
 *
 * The pipeline runs as a detached process group so it survives a dev-server
 * reload and can be stopped as a whole (ffmpeg / HyperFrames children included).
 * Progress is not streamed: Python rewrites work/<run>/status.json and the UI polls it.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, openSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";

import { INPUT_DIR, isSafeRunId, ROOT_DIR, WORK_DIR } from "./paths";
import type { PipelineStatus } from "./types";

export const PARTS = ["intro", "main_body", "outro"] as const;
const VIDEO_EXT = new Set([".mov", ".mp4", ".m4v", ".mkv", ".webm"]);

export type InputFile = { part: string; name: string; size: number; duration: number | null };

/** Python with the pipeline's dependencies: AUTOEDIT_PYTHON, then .venv, then python3. */
export function pythonBin(): string {
  const fromEnv = process.env.AUTOEDIT_PYTHON?.trim();
  if (fromEnv) return fromEnv;
  const venv = path.join(ROOT_DIR, ".venv", "bin", "python");
  return existsSync(venv) ? venv : "python3";
}

function probeDuration(file: string): number | null {
  const r = spawnSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file], {
    encoding: "utf8",
    timeout: 15000,
  });
  const d = Number.parseFloat(r.stdout?.trim() ?? "");
  return Number.isFinite(d) ? d : null;
}

const durationCache = new Map<string, number | null>();

/** input/intro.*, input/main_body.*, input/outro.* — same rule as autoedit/pipeline.py. */
export async function listInputs(): Promise<InputFile[]> {
  let names: string[] = [];
  try {
    names = await fs.readdir(INPUT_DIR);
  } catch {
    return [];
  }
  const out: InputFile[] = [];
  for (const part of PARTS) {
    const name = names.sort().find((n) => {
      const ext = path.extname(n);
      return VIDEO_EXT.has(ext.toLowerCase()) && path.basename(n, ext).toLowerCase() === part;
    });
    if (!name) continue;
    const full = path.join(INPUT_DIR, name);
    const stat = await fs.stat(full);
    const key = `${full}:${stat.mtimeMs}`;
    if (!durationCache.has(key)) durationCache.set(key, probeDuration(full));
    out.push({ part, name, size: stat.size, duration: durationCache.get(key) ?? null });
  }
  return out;
}

function isAlive(pid?: number): boolean {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export async function readStatus(run: string): Promise<PipelineStatus | null> {
  if (!isSafeRunId(run)) return null;
  try {
    const status = JSON.parse(await fs.readFile(path.join(WORK_DIR, run, "status.json"), "utf8")) as PipelineStatus;
    // The process died without writing a final state (killed, machine slept, crash).
    if (status.state === "running" && !isAlive(status.pid)) {
      status.state = "error";
      status.error = status.error || "Tiến trình pipeline đã dừng đột ngột. Bấm \"Chạy tiếp\" để làm tiếp từ bước dang dở.";
    }
    return status;
  } catch {
    return null;
  }
}

export async function listRuns(): Promise<PipelineStatus[]> {
  let dirs: string[] = [];
  try {
    dirs = await fs.readdir(WORK_DIR);
  } catch {
    return [];
  }
  const runs = await Promise.all(dirs.filter(isSafeRunId).map(readStatus));
  return runs
    .filter((r): r is PipelineStatus => r !== null)
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
}

export async function activeRun(): Promise<PipelineStatus | null> {
  return (await listRuns()).find((r) => r.state === "running") ?? null;
}

function newRunId(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

export type StartOptions = { shorts: number; shortMin: number; shortMax: number; resume?: string };

export async function startPipeline(opts: StartOptions): Promise<string> {
  const running = await activeRun();
  if (running) throw new Error(`Đang có lượt chạy ${running.run_id}. Đợi xong hoặc bấm Dừng trước.`);
  if (!(await listInputs()).length) {
    throw new Error("Không tìm thấy video trong input/. Cần ít nhất một trong intro / main_body / outro.");
  }

  const run = opts.resume && isSafeRunId(opts.resume) ? opts.resume : newRunId();
  const args = ["-m", "autoedit", "pipeline", "--run", run];
  if (opts.resume) args.push("--resume");
  else if (opts.shorts > 0) {
    args.push("--shorts", String(opts.shorts), "--short-min", String(opts.shortMin), "--short-max", String(opts.shortMax));
  }

  await fs.mkdir(path.join(WORK_DIR, run), { recursive: true });
  const logFd = openSync(path.join(WORK_DIR, run, "process.log"), "a");
  const child = spawn(pythonBin(), args, {
    cwd: ROOT_DIR,
    env: { ...process.env, PYTHONUNBUFFERED: "1" },
    detached: true, // own process group → survives reloads, killable as a whole
    stdio: ["ignore", logFd, logFd],
  });
  child.unref();

  // Wait briefly for status.json so the UI has something to show (and surface instant crashes).
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 250));
    const status = await readStatus(run);
    if (status && (opts.resume ? status.state === "running" : true)) return run;
    if (child.exitCode !== null) break;
  }
  if (child.exitCode !== null && child.exitCode !== 0) {
    const log = await fs.readFile(path.join(WORK_DIR, run, "process.log"), "utf8").catch(() => "");
    throw new Error(`Pipeline không khởi động được:\n${log.slice(-1500)}`);
  }
  return run;
}

export async function stopPipeline(run: string): Promise<void> {
  const status = await readStatus(run);
  if (!status) throw new Error("Không tìm thấy lượt chạy.");
  if (status.pid && isAlive(status.pid)) {
    try {
      process.kill(-status.pid, "SIGTERM"); // whole group: python + ffmpeg + hyperframes
    } catch {
      process.kill(status.pid, "SIGTERM");
    }
  }
  status.state = "cancelled";
  status.error = "Đã dừng theo yêu cầu.";
  for (const s of status.steps) if (s.state === "running") s.state = "error";
  await fs.writeFile(path.join(WORK_DIR, run, "status.json"), JSON.stringify(status, null, 2));
}
