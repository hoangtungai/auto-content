"""Điều phối toàn bộ: intro + main_body + outro -> video dài, shorts 9:16, metadata đăng bài.

    python -m autoedit pipeline --run <id> [--shorts 3 --short-min 30 --short-max 60] [--resume]

Mỗi bước con chạy trong một tiến trình riêng (`python -m autoedit <bước> <video>`), nhờ vậy
khung hình (AUTOEDIT_FORMAT) và thư mục làm việc (AUTOEDIT_WORK) tách bạch cho từng video.

Trạng thái ghi liên tục vào work/<run>/status.json để giao diện web đọc:
  {"run_id", "state": running|done|error|cancelled, "steps": [{id, label, group, state, ...}], "log": [...]}
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

from .common import ROOT, duration, load_json, log, run, save_json

INPUT = ROOT / "input"
OUTPUT = ROOT / "output"
PARTS = ("intro", "main_body", "outro")
PART_LABEL = {"intro": "Intro", "main_body": "Main body", "outro": "Outro"}
VIDEO_EXT = (".mov", ".mp4", ".m4v", ".mkv", ".webm")
EDIT_STEPS = (("cut", "Nghe & cắt take hỏng"), ("plan", "Claude đạo diễn"),
              ("compose", "Tách nền & dựng hình"), ("render", "Render & tự kiểm tra"))
LOG_TAIL = 60


def now() -> str:
    return dt.datetime.now().isoformat(timespec="seconds")


def find_inputs() -> dict[str, Path]:
    """input/intro.*, input/main_body.*, input/outro.* (không phân biệt hoa thường)."""
    found: dict[str, Path] = {}
    if not INPUT.exists():
        return found
    for f in sorted(INPUT.iterdir()):
        if f.suffix.lower() in VIDEO_EXT and f.stem.lower() in PARTS and f.stem.lower() not in found:
            found[f.stem.lower()] = f
    return {p: found[p] for p in PARTS if p in found}


class Status:
    """status.json: nguồn sự thật cho giao diện. Ghi nguyên tử (tmp + rename)."""

    def __init__(self, path: Path, data: dict):
        self.path, self.data, self._last = path, data, 0.0

    def save(self, force: bool = True) -> None:
        if not force and time.time() - self._last < 1.0:
            return
        self.data["updated_at"] = now()
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps(self.data, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(self.path)
        self._last = time.time()

    def step(self, sid: str) -> dict:
        return next(s for s in self.data["steps"] if s["id"] == sid)

    def add_step(self, sid: str, label: str, group: str, before: str | None = None) -> None:
        if any(s["id"] == sid for s in self.data["steps"]):
            return
        st = {"id": sid, "label": label, "group": group, "state": "pending"}
        steps = self.data["steps"]
        idx = next((i for i, s in enumerate(steps) if s["id"] == before), len(steps)) if before else len(steps)
        steps.insert(idx, st)

    def set(self, sid: str, state: str, detail: str | None = None) -> None:
        st = self.step(sid)
        st["state"] = state
        if state == "running":
            st["started_at"] = now(); st.pop("ended_at", None); st.pop("error", None)
            self.data["current"] = sid
        elif state in ("done", "error", "skipped"):
            st["ended_at"] = now()
        if detail is not None:
            st["detail" if state != "error" else "error"] = detail
        self.save()

    def log(self, line: str) -> None:
        tail = self.data.setdefault("log", [])
        tail.append(line[:400])
        del tail[:-LOG_TAIL]
        self.save(force=False)


class StepFailed(Exception):
    pass


def sub(status: Status, logf, args: list[str], fmt: str = "long", work: Path | None = None) -> None:
    """Chạy `python -m autoedit ...` trong tiến trình con, đẩy log ra status.json."""
    env = dict(os.environ, AUTOEDIT_FORMAT=fmt, PYTHONUNBUFFERED="1")
    if work:
        env["AUTOEDIT_WORK"] = str(work)
    cmd = [sys.executable, "-m", "autoedit", *args]
    logf.write(f"\n$ {' '.join(cmd)}\n"); logf.flush()
    p = subprocess.Popen(cmd, cwd=ROOT, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=1)
    last = []
    for line in p.stdout:
        line = line.rstrip()
        logf.write(line + "\n"); logf.flush()
        if line:
            status.log(line)
            last = (last + [line])[-8:]
    if p.wait() != 0:
        raise StepFailed("\n".join(last[-4:]) or f"Bước lỗi (mã {p.returncode})")


def run_step(status: Status, sid: str, fn) -> None:
    st = status.step(sid)
    if st["state"] in ("done", "skipped"):
        return  # --resume: bước đã xong ở lượt trước
    status.set(sid, "running")
    try:
        detail = fn()
    except StepFailed as e:
        status.set(sid, "error", str(e)); raise
    except SystemExit as e:
        status.set(sid, "error", str(e)); raise StepFailed(str(e))
    except Exception as e:  # noqa: BLE001 - báo lỗi lên giao diện thay vì chết im lặng
        status.set(sid, "error", f"{type(e).__name__}: {e}"); raise StepFailed(str(e))
    status.set(sid, "done", detail if isinstance(detail, str) else None)


# ------------------------------------------------------------------ edit một video
def edit_video(status: Status, logf, video: Path, key: str, label: str, work: Path, out_dir: Path,
               fmt: str = "long") -> Path:
    """cut -> plan -> compose -> render cho một video. Trả về file đã edit."""
    for step, step_label in EDIT_STEPS:
        sid = f"{key}:{step}"
        status.add_step(sid, step_label, label)

    def cut():
        sub(status, logf, ["cut", str(video)], fmt, work)
        sub(status, logf, ["cut", "--apply", str(video)], fmt, work)
        cl = load_json(work / video.stem / "cut_list.json")
        return f"Bỏ {cl['removed_seconds']:.1f}s ({len(cl['cuts'])} đoạn)"

    def plan():
        sub(status, logf, ["plan", str(video)], fmt, work)
        p = load_json(work / video.stem / "edit_plan.json")
        n = {t: sum(1 for e in p["events"] if e["type"] == t) for t in ("headtext", "logo", "mg", "zoom")}
        src = "Claude" if p.get("source") == "claude" else "bộ luật dự phòng"
        return f"{src}: {n['headtext']} head text, {n['mg']} motion graphic, {n['logo']} logo, {n['zoom']} zoom"

    def compose():
        sub(status, logf, ["compose", str(video)], fmt, work)

    def render():
        sub(status, logf, ["render", str(video), "--out", str(out_dir)], fmt, work)
        rep = out_dir / f"{video.stem}_edited.report.md"
        txt = rep.read_text(encoding="utf-8") if rep.exists() else ""
        return "Đạt kiểm tra" if "Đạt: không còn lỗi" in txt else "Có cảnh báo — xem báo cáo"

    for step, fn in zip(("cut", "plan", "compose", "render"), (cut, plan, compose, render)):
        run_step(status, f"{key}:{step}", fn)
    return out_dir / f"{video.stem}_edited.mp4"


# ------------------------------------------------------------------ ghép video dài
def join_parts(parts: list[Path], out: Path) -> None:
    lst = out.with_suffix(".concat.txt")
    lst.write_text("".join(f"file '{p.as_posix()}'\n" for p in parts), encoding="utf-8")
    try:
        run(["ffmpeg", "-y", "-v", "error", "-f", "concat", "-safe", "0", "-i", lst, "-c", "copy",
             "-movflags", "+faststart", out])
    except SystemExit:
        # thông số các phần lệch nhau (hiếm) -> ghép lại có encode
        n = len(parts)
        inputs = [x for p in parts for x in ("-i", p)]
        flt = "".join(f"[{i}:v][{i}:a]" for i in range(n)) + f"concat=n={n}:v=1:a=1[v][a]"
        run(["ffmpeg", "-y", "-v", "error", *inputs, "-filter_complex", flt, "-map", "[v]", "-map", "[a]",
             "-c:v", "libx264", "-preset", "slow", "-crf", "17", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k",
             "-movflags", "+faststart", out])
    lst.unlink(missing_ok=True)


def long_transcript(work: Path, parts: list[str], finals: list[Path]) -> dict:
    """Transcript của video dài (thời gian theo video cuối) + mốc bắt đầu từng phần."""
    words, sections, t0 = [], [], 0.0
    for part, final in zip(parts, finals):
        tr = load_json(work / part / "transcript.json")["words"]
        sections.append({"part": part, "start": round(t0, 2)})
        words += [{"text": w["text"], "start": round(w["start"] + t0, 2), "end": round(w["end"] + t0, 2)} for w in tr]
        t0 += duration(final)
    return {"duration": round(t0, 2), "sections": sections, "words": words}


# ------------------------------------------------------------------ main
def main(argv: list[str] | None = None) -> None:
    ap = argparse.ArgumentParser(prog="autoedit pipeline")
    ap.add_argument("--run", required=True, help="mã lượt chạy (thư mục work/<run>, output/<run>)")
    ap.add_argument("--shorts", type=int, default=0, help="số short cần tạo (0 = không tạo)")
    ap.add_argument("--short-min", type=int, default=30)
    ap.add_argument("--short-max", type=int, default=60)
    ap.add_argument("--resume", action="store_true", help="bỏ qua các bước đã xong ở lượt trước")
    a = ap.parse_args(argv)

    work, out = ROOT / "work" / a.run, OUTPUT / a.run
    work.mkdir(parents=True, exist_ok=True); out.mkdir(parents=True, exist_ok=True)
    sp = work / "status.json"
    inputs = find_inputs()
    opts = {"shorts": max(0, a.shorts), "short_min": a.short_min, "short_max": max(a.short_min + 5, a.short_max)}

    if a.resume and sp.exists():
        data = load_json(sp)
        for s in data["steps"]:
            if s["state"] in ("running", "error"):
                s["state"] = "pending"
        data.update(state="running", error=None, pid=os.getpid(), resumed_at=now())
    else:
        data = {"run_id": a.run, "created_at": now(), "state": "running", "pid": os.getpid(),
                "inputs": {k: v.name for k, v in inputs.items()}, "options": opts, "steps": [], "log": [],
                "outputs": {}}
    status = Status(sp, data)
    opts = data["options"]
    if not inputs:
        data.update(state="error", error="Không tìm thấy video trong input/ (cần intro / main_body / outro).")
        status.save(); raise SystemExit(data["error"])

    # khung các bước biết trước (shorts thêm động sau khi chọn đoạn)
    for part in inputs:
        for step, label in EDIT_STEPS:
            status.add_step(f"{part}:{step}", label, PART_LABEL[part])
    status.add_step("join", "Ghép intro + main body + outro", "Video dài")
    if opts["shorts"]:
        status.add_step("shorts:select", f"Chọn {opts['shorts']} đoạn short ({opts['short_min']}-{opts['short_max']}s)", "Shorts")
    status.add_step("metadata", "Tạo title, description, tags, caption", "Đăng bài")
    status.save()

    logf = open(work / "pipeline.log", "a", encoding="utf-8")
    logf.write(f"\n===== {now()} pipeline {a.run} {'(resume)' if a.resume else ''}\n")
    try:
        parts_work = work / "parts"
        finals = []
        for part, video in inputs.items():
            finals.append(edit_video(status, logf, video, part, PART_LABEL[part], work, parts_work))

        long_out = out / "long.mp4"

        def join():
            join_parts(finals, long_out)
            lt = long_transcript(work, [v.stem for v in inputs.values()], finals)
            save_json(work / "long_transcript.json", lt)
            status.data["outputs"]["long"] = f"{a.run}/long.mp4"
            return f"{lt['duration'] / 60:.1f} phút"
        run_step(status, "join", join)
        status.data["outputs"]["long"] = f"{a.run}/long.mp4"

        stems = {v.stem: v for v in inputs.values()}   # thư mục work/<run>/<tên file gốc>
        if opts["shorts"]:
            from .shorts import build_short_source, select_shorts

            def select():
                picks = select_shorts(work, list(stems), opts["shorts"], opts["short_min"], opts["short_max"])
                save_json(work / "shorts.json", {"shorts": picks})
                return f"{len(picks)} đoạn: " + "; ".join(f"{p['title']} ({p['dur']:.0f}s)" for p in picks)
            run_step(status, "shorts:select", select)
            picks = load_json(work / "shorts.json")["shorts"]
            shorts_work = work / "shorts"
            src_dir = shorts_work / "src"
            src_dir.mkdir(parents=True, exist_ok=True)
            done_shorts = []
            for k, pk in enumerate(picks, 1):
                key, label = f"short_{k:02d}", f"Short {k}: {pk['title']}"
                status.add_step(f"{key}:build", "Cắt đoạn gốc 4K -> khung dọc 9:16", label, before="metadata")
                for step, step_label in EDIT_STEPS:
                    status.add_step(f"{key}:{step}", step_label, label, before="metadata")
                status.save()
                src = src_dir / f"{key}.mp4"
                run_step(status, f"{key}:build", lambda pk=pk, src=src: build_short_source(work, stems, pk, src))
                edited = edit_video(status, logf, src, key, label, shorts_work, shorts_work / "out", fmt="vertical")
                final = out / f"{key}.mp4"
                if not final.exists() or final.stat().st_mtime < edited.stat().st_mtime:
                    shutil.copy(edited, final)
                done_shorts.append(f"{a.run}/{key}.mp4")
                status.data["outputs"]["shorts"] = done_shorts
                status.save()

        def meta():
            from .metadata import make_metadata
            m = make_metadata(work, out, a.run)
            return f"{len(m['items'])} video, nguồn: {m['source']}"
        run_step(status, "metadata", meta)
        status.data.update(state="done", finished_at=now(), current=None)
        status.save()
        log(f"PIPELINE XONG -> {out}")
    except StepFailed as e:
        status.data.update(state="error", error=str(e), finished_at=now())
        status.save()
        raise SystemExit(f"Pipeline lỗi: {e}")
    finally:
        logf.close()


if __name__ == "__main__":
    main()
