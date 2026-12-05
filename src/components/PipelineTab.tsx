"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

import type { PipelineStatus, PipelineStep } from "@/lib/types";

type InputFile = { part: string; name: string; size: number; duration: number | null };
type RunSummary = { run_id: string; state: PipelineStatus["state"]; created_at: string };
type Data = { inputs: InputFile[]; runs: RunSummary[]; status: PipelineStatus | null };

const PART_LABEL: Record<string, string> = { intro: "Intro", main_body: "Main body", outro: "Outro" };
const PRESETS = [
  [15, 30],
  [30, 60],
  [45, 90],
] as const;

const fmtSize = (b: number) => (b > 1e9 ? `${(b / 1e9).toFixed(2)} GB` : `${(b / 1e6).toFixed(0)} MB`);
const fmtDur = (s: number | null) => (s == null ? "—" : `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`);
const secondsBetween = (a?: string, b?: string) =>
  a ? Math.max(0, ((b ? new Date(b) : new Date()).getTime() - new Date(a).getTime()) / 1000) : 0;
const fmtElapsed = (s: number) => (s >= 3600 ? `${Math.floor(s / 3600)}h${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}` : s >= 60 ? `${Math.floor(s / 60)}m${String(Math.floor(s % 60)).padStart(2, "0")}s` : `${Math.floor(s)}s`);
const runLabel = (id: string) => {
  const m = id.match(/^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})/);
  return m ? `${m[3]}/${m[2]}/${m[1]} ${m[4]}:${m[5]}` : id;
};

const STATE_BADGE: Record<PipelineStatus["state"], [string, string]> = {
  running: ["Đang chạy", "bg-amber-100 text-amber-800"],
  done: ["Hoàn tất", "bg-brand-soft text-green-800"],
  error: ["Lỗi", "bg-red-100 text-red-700"],
  cancelled: ["Đã dừng", "bg-black/5 text-black/60"],
};

function StepIcon({ state }: { state: PipelineStep["state"] }) {
  if (state === "running")
    return <span className="block h-4 w-4 animate-spin rounded-full border-2 border-amber-500 border-t-transparent" />;
  if (state === "done") return <span className="grid h-4 w-4 shrink-0 place-items-center rounded-full bg-brand text-[10px] text-white">✓</span>;
  if (state === "error") return <span className="grid h-4 w-4 place-items-center rounded-full bg-red-500 text-[10px] text-white">!</span>;
  if (state === "skipped") return <span className="block h-4 w-4 rounded-full bg-black/10" />;
  return <span className="block h-4 w-4 rounded-full border-2 border-black/15" />;
}

export default function PipelineTab({ onOpenPublish }: { onOpenPublish: () => void }) {
  const [data, setData] = useState<Data | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [shortsOn, setShortsOn] = useState(true);
  const [count, setCount] = useState(3);
  const [minS, setMinS] = useState(30);
  const [maxS, setMaxS] = useState(60);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showLog, setShowLog] = useState(false);
  const [, setNow] = useState(0);

  const load = useCallback(async () => {
    const res = await fetch(`/api/pipeline${selected ? `?run=${selected}` : ""}`, { cache: "no-store" });
    const json = await res.json();
    if (!res.ok) return setError(json.error);
    setData(json);
  }, [selected]);

  const status = data?.status ?? null;
  const running = data?.runs.some((r) => r.state === "running") ?? false;

  useEffect(() => {
    void load();
    const t = setInterval(load, status?.state === "running" ? 2000 : 8000);
    return () => clearInterval(t);
  }, [load, status?.state]);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000); // ticking elapsed timers
    return () => clearInterval(t);
  }, []);

  async function start(resume?: string) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/pipeline", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(resume ? { resume } : { shorts: shortsOn ? count : 0, shortMin: minS, shortMax: maxS }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error);
      setSelected(json.run);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function stop() {
    if (!status || !confirm("Dừng lượt chạy này? Có thể bấm \"Chạy tiếp\" sau để làm tiếp.")) return;
    setBusy(true);
    await fetch(`/api/pipeline?run=${status.run_id}`, { method: "DELETE" });
    setBusy(false);
    await load();
  }

  const groups = useMemo(() => {
    const out: { name: string; steps: PipelineStep[] }[] = [];
    for (const s of status?.steps ?? []) {
      const g = out.find((x) => x.name === s.group);
      if (g) g.steps.push(s);
      else out.push({ name: s.group, steps: [s] });
    }
    return out;
  }, [status]);

  const total = status?.steps.length ?? 0;
  const doneCount = status?.steps.filter((s) => s.state === "done" || s.state === "skipped").length ?? 0;
  const pct = total ? Math.round((doneCount / total) * 100) : 0;
  const inputs = data?.inputs ?? [];

  return (
    <div className="grid gap-6 lg:grid-cols-[380px_1fr]">
      {/* ---------------------------------------------------------------- left: inputs + options */}
      <div className="space-y-6">
        <section className="card p-5">
          <h2 className="font-display text-base">Video đầu vào</h2>
          <p className="mt-1 text-xs text-black/50">
            Đặt file vào folder <code className="rounded bg-black/5 px-1">input/</code> với tên intro, main_body, outro.
          </p>
          <ul className="mt-4 space-y-2">
            {["intro", "main_body", "outro"].map((part, i) => {
              const f = inputs.find((x) => x.part === part);
              return (
                <li key={part} className="flex items-center gap-3 rounded-xl bg-black/[.03] px-3 py-2.5">
                  <span className="grid h-7 w-7 place-items-center rounded-lg bg-white text-xs font-bold text-black/50">{i + 1}</span>
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-semibold">{PART_LABEL[part]}</div>
                    <div className="truncate text-xs text-black/45">{f ? f.name : "Chưa có file"}</div>
                  </div>
                  {f ? (
                    <div className="text-right text-xs text-black/55">
                      <div className="font-semibold text-ink">{fmtDur(f.duration)}</div>
                      {fmtSize(f.size)}
                    </div>
                  ) : (
                    <span className="text-xs text-amber-700">bỏ qua</span>
                  )}
                </li>
              );
            })}
          </ul>
        </section>

        <section className="card p-5">
          <h2 className="font-display text-base">Tuỳ chọn</h2>
          <div className="mt-4 space-y-1 text-sm text-black/60">
            <div>✓ Cắt take hỏng, từ đệm, khoảng lặng</div>
            <div>✓ Claude đạo diễn: head text, logo, zoom, motion graphics</div>
            <div>✓ Tách nền studio, phụ đề, chuẩn âm -14 LUFS</div>
            <div>✓ Ghép intro + main body + outro → video dài 16:9</div>
          </div>

          <label className="mt-5 flex cursor-pointer items-center justify-between rounded-xl border border-black/10 px-3 py-2.5">
            <span>
              <span className="block text-sm font-semibold">Tạo thêm shorts 9:16</span>
              <span className="text-xs text-black/50">Cắt từ nội dung gốc, edit cùng phong cách video dài</span>
            </span>
            <input type="checkbox" checked={shortsOn} onChange={(e) => setShortsOn(e.target.checked)} className="h-5 w-5 accent-[#16a34a]" />
          </label>

          {shortsOn && (
            <div className="mt-4 space-y-4">
              <div>
                <span className="label">Số lượng short</span>
                <div className="flex gap-1.5">
                  {[1, 2, 3, 4, 5, 6].map((n) => (
                    <button
                      key={n}
                      onClick={() => setCount(n)}
                      className={`h-9 flex-1 rounded-lg text-sm font-semibold ${count === n ? "bg-ink text-white" : "bg-black/[.04] hover:bg-black/[.08]"}`}
                    >
                      {n}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <span className="label">Thời lượng mỗi short (giây)</span>
                <div className="mb-2 flex gap-1.5">
                  {PRESETS.map(([a, b]) => (
                    <button
                      key={a}
                      onClick={() => {
                        setMinS(a);
                        setMaxS(b);
                      }}
                      className={`flex-1 rounded-lg px-2 py-1.5 text-xs font-semibold ${minS === a && maxS === b ? "bg-brand text-white" : "bg-black/[.04] hover:bg-black/[.08]"}`}
                    >
                      {a}–{b}s
                    </button>
                  ))}
                </div>
                <div className="flex items-center gap-2">
                  <input type="number" min={10} max={85} value={minS} onChange={(e) => setMinS(Number(e.target.value))} className="field" />
                  <span className="text-black/40">→</span>
                  <input type="number" min={15} max={90} value={maxS} onChange={(e) => setMaxS(Number(e.target.value))} className="field" />
                </div>
                <p className="mt-1.5 text-xs text-black/45">Tối đa 90 giây (giới hạn Facebook Reels).</p>
              </div>
            </div>
          )}

          <button
            onClick={() => start()}
            disabled={busy || running || !inputs.length}
            className="btn-brand mt-6 w-full py-3 text-base"
          >
            {running ? "Đang có lượt chạy…" : "▶  Chạy edit tự động"}
          </button>
          {error && <p className="mt-3 whitespace-pre-wrap rounded-lg bg-red-50 p-3 text-xs text-red-700">{error}</p>}
          <p className="mt-3 text-xs leading-relaxed text-black/45">
            Video 4K mất khá lâu (tách nền + render). Có thể đóng trình duyệt — pipeline vẫn chạy nền, mở lại để xem tiến độ.
          </p>
        </section>
      </div>

      {/* ---------------------------------------------------------------- right: progress */}
      <section className="card min-h-[520px] p-5">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="font-display text-base">Tiến trình</h2>
          {status && (
            <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${STATE_BADGE[status.state][1]}`}>
              {STATE_BADGE[status.state][0]}
            </span>
          )}
          <div className="ml-auto flex items-center gap-2">
            {!!data?.runs.length && (
              <select
                value={status?.run_id ?? ""}
                onChange={(e) => setSelected(e.target.value)}
                className="field w-auto py-1.5"
              >
                {data.runs.map((r) => (
                  <option key={r.run_id} value={r.run_id}>
                    {runLabel(r.run_id)} · {STATE_BADGE[r.state][0]}
                  </option>
                ))}
              </select>
            )}
            {status?.state === "running" && (
              <button onClick={stop} disabled={busy} className="btn-danger py-1.5">
                ■ Dừng
              </button>
            )}
            {(status?.state === "error" || status?.state === "cancelled") && (
              <button onClick={() => start(status.run_id)} disabled={busy || running} className="btn-primary py-1.5">
                ↻ Chạy tiếp
              </button>
            )}
            {status?.state === "done" && (
              <button onClick={onOpenPublish} className="btn-brand py-1.5">
                Xem video & đăng →
              </button>
            )}
          </div>
        </div>

        {!status ? (
          <div className="grid h-[420px] place-items-center text-center text-sm text-black/40">
            <div>
              <div className="mb-2 text-4xl">🎬</div>
              Chưa có lượt chạy nào. Bấm “Chạy edit tự động” để bắt đầu.
            </div>
          </div>
        ) : (
          <>
            <div className="mt-5">
              <div className="mb-1.5 flex justify-between text-xs text-black/50">
                <span>
                  {doneCount}/{total} bước · bắt đầu {new Date(status.created_at).toLocaleTimeString("vi-VN")}
                  {status.options?.shorts ? ` · ${status.options.shorts} short ${status.options.short_min}-${status.options.short_max}s` : ""}
                </span>
                <span className="font-semibold text-ink">
                  {pct}% · {fmtElapsed(secondsBetween(status.created_at, status.state === "running" ? undefined : status.finished_at ?? status.updated_at))}
                </span>
              </div>
              <div className="h-2.5 overflow-hidden rounded-full bg-black/[.06]">
                <div
                  className={`h-full rounded-full transition-all duration-700 ${status.state === "error" ? "bg-red-400" : "bg-brand"}`}
                  style={{ width: `${pct}%` }}
                />
              </div>
            </div>

            {status.error && status.state !== "done" && (
              <div className="mt-4 whitespace-pre-wrap rounded-xl bg-red-50 p-3 text-xs text-red-800">{status.error}</div>
            )}

            <div className="mt-5 grid gap-3 xl:grid-cols-2">
              {groups.map((g) => {
                const gDone = g.steps.every((s) => s.state === "done" || s.state === "skipped");
                const gRun = g.steps.some((s) => s.state === "running");
                return (
                  <div
                    key={g.name}
                    className={`rounded-xl border p-3 ${gRun ? "border-amber-300 bg-amber-50/40" : gDone ? "border-green-200 bg-green-50/30" : "border-black/5"}`}
                  >
                    <div className="mb-2 truncate text-sm font-bold">{g.name}</div>
                    <ul className="space-y-1.5">
                      {g.steps.map((s) => (
                        <li key={s.id} className="flex gap-2.5">
                          <span className="mt-0.5">
                            <StepIcon state={s.state} />
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="flex justify-between gap-2 text-sm">
                              <span className={s.state === "pending" ? "text-black/40" : ""}>{s.label}</span>
                              {s.started_at && (
                                <span className="shrink-0 text-xs tabular-nums text-black/40">
                                  {fmtElapsed(secondsBetween(s.started_at, s.ended_at))}
                                </span>
                              )}
                            </div>
                            {s.detail && <div className="text-xs text-black/50">{s.detail}</div>}
                            {s.error && <div className="line-clamp-3 text-xs text-red-600">{s.error}</div>}
                          </div>
                        </li>
                      ))}
                    </ul>
                  </div>
                );
              })}
            </div>

            <div className="mt-5">
              <button onClick={() => setShowLog((v) => !v)} className="text-xs font-semibold text-black/50 hover:text-ink">
                {showLog ? "▾ Ẩn log" : "▸ Xem log chi tiết"}
              </button>
              {showLog && (
                <pre className="mt-2 max-h-72 overflow-auto rounded-xl bg-ink p-3 text-[11px] leading-relaxed text-green-200">
                  {(status.log ?? []).join("\n") || "(chưa có log)"}
                </pre>
              )}
            </div>
          </>
        )}
      </section>
    </div>
  );
}
