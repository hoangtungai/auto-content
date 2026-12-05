"""Shorts: chọn đoạn hay từ nội dung gốc rồi dựng nguồn 9:16 từ file gốc (4K) để edit theo phong cách video dài.

1. select_shorts(): Claude đọc transcript (đã cắt) của từng phần, chọn N đoạn trọn ý dài short_min-short_max giây,
   có câu mở giữ chân người xem. Không có Claude thì chọn đều theo câu.
2. build_short_source(): đổi thời gian bản cắt -> thời gian file gốc (cut_map.json), cắt các đoạn từ file gốc,
   crop dọc 9:16 theo vị trí người (đo từ matte.mp4), ghép lại -> work/<run>/shorts/src/short_XX.mp4.
   File này đi tiếp qua cut -> plan -> compose -> render ở chế độ AUTOEDIT_FORMAT=vertical.
"""
from __future__ import annotations

import json
import re
import shutil
import subprocess
from pathlib import Path

import numpy as np

from .common import FPS, claude_cmd, duration, load_json, log, run

OUT_W, OUT_H = 1080, 1920
LEAD, TAIL = 0.12, 0.30     # chừa đệm khi cắt từ file gốc (bước cut của short sẽ tự gọt lại khoảng lặng)

PROMPT = """Bạn là biên tập viên video ngắn (YouTube Shorts / TikTok / Reels) tiếng Việt.
Dưới đây là transcript các phần của một video dài, chia thành câu. Mỗi dòng: mã_câu<TAB>giây_bắt_đầu<TAB>giây_kết_thúc<TAB>nội dung.

Chọn ĐÚNG {n} đoạn để làm short. Yêu cầu mỗi đoạn:
- Gồm các câu LIÊN TIẾP trong CÙNG một phần, dài {lo}-{hi} giây (tính từ giây bắt đầu câu đầu tới giây kết thúc câu cuối).
- Trọn một ý, xem độc lập vẫn hiểu; câu đầu là hook mạnh (vấn đề, con số, lời hứa, câu hỏi), câu cuối khép ý.
- Ưu tiên phần thân bài có giá trị thực tế; các đoạn không trùng nhau, nội dung khác nhau.
- title: tiêu đề ngắn (≤ 60 ký tự) mô tả đúng nội dung đoạn.

Trả về DUY NHẤT JSON: {{"shorts": [{{"part": "...", "from": "mã câu đầu", "to": "mã câu cuối", "title": "...", "why": "lý do ngắn"}}]}}

Transcript:
{transcript}
"""


def part_sentences(work: Path, part: str) -> list[dict]:
    from .cut import sentences
    words = load_json(work / part / "transcript.json")["words"]
    out = []
    for k, s in enumerate(sentences(words)):
        out.append({"id": f"{part[0]}{k}", "part": part, "start": words[s[0]]["start"], "end": words[s[-1]]["end"],
                    "text": " ".join(words[i]["text"] for i in s)})
    return out


def _span(sents: list[dict], i: int, j: int) -> float:
    return sents[j]["end"] - sents[i]["start"]


def fit_range(sents: list[dict], i: int, j: int, lo: float, hi: float) -> tuple[int, int]:
    """Nới/thu đoạn câu i..j cho vừa lo..hi giây."""
    while _span(sents, i, j) < lo and (j + 1 < len(sents) or i > 0):
        if j + 1 < len(sents):
            j += 1
        else:
            i -= 1
    while _span(sents, i, j) > hi and j > i:
        j -= 1
    return i, j


def ask_claude(by_part: dict[str, list[dict]], n: int, lo: int, hi: int) -> list[dict] | None:
    if not shutil.which("claude"):
        return None
    lines = []
    for part, sents in by_part.items():
        lines.append(f"## PHẦN: {part}")
        lines += [f"{s['id']}\t{s['start']:.1f}\t{s['end']:.1f}\t{s['text']}" for s in sents]
    log("Claude đang chọn đoạn làm short ...")
    try:
        r = subprocess.run(claude_cmd(), input=PROMPT.format(n=n, lo=lo, hi=hi, transcript="\n".join(lines)),
                           text=True, capture_output=True, timeout=600, cwd="/tmp")
    except subprocess.TimeoutExpired:
        return None
    m = re.search(r"\{.*\}", r.stdout, re.S)
    if r.returncode != 0 or not m:
        log(f"Claude không trả JSON hợp lệ: {r.stderr[-300:]}")
        return None
    try:
        return json.loads(m.group(0))["shorts"]
    except (json.JSONDecodeError, KeyError):
        return None


def heuristic(by_part: dict[str, list[dict]], n: int, lo: int, hi: int) -> list[dict]:
    """Dự phòng: rải đều các đoạn trên phần dài nhất (thường là main_body)."""
    part = max(by_part, key=lambda p: by_part[p][-1]["end"] if by_part[p] else 0)
    sents = by_part[part]
    out, i = [], 0
    step = max(1, len(sents) // max(1, n))
    while len(out) < n and i < len(sents):
        a, b = fit_range(sents, i, i, lo, hi)
        out.append({"part": part, "from": sents[a]["id"], "to": sents[b]["id"],
                    "title": " ".join(sents[a]["text"].split()[:8]).strip(".,!?"), "why": "chọn đều"})
        i = max(b + 1, i + step)
    return out


def select_shorts(work: Path, parts: list[str], n: int, lo: int, hi: int) -> list[dict]:
    by_part = {p: part_sentences(work, p) for p in parts}
    by_part = {p: s for p, s in by_part.items() if s}
    picks = ask_claude(by_part, n, lo, hi) or heuristic(by_part, n, lo, hi)
    out, used = [], []
    for pk in picks:
        sents = by_part.get(pk.get("part"))
        if not sents:
            continue
        ids = [s["id"] for s in sents]
        if pk.get("from") not in ids or pk.get("to") not in ids:
            continue
        i, j = ids.index(pk["from"]), ids.index(pk["to"])
        if j < i:
            i, j = j, i
        i, j = fit_range(sents, i, j, lo, hi)
        a, b = sents[i]["start"], sents[j]["end"]
        if any(p == pk["part"] and a < ub and ua < b for p, ua, ub in used):
            continue  # trùng đoạn đã chọn
        used.append((pk["part"], a, b))
        out.append({"part": pk["part"], "start": round(a, 2), "end": round(b, 2), "dur": round(b - a, 1),
                    "title": str(pk.get("title", "")).strip()[:80] or f"Short {len(out) + 1}",
                    "why": str(pk.get("why", "")), "text": " ".join(s["text"] for s in sents[i:j + 1])})
        if len(out) >= n:
            break
    if not out:
        raise SystemExit("Không chọn được đoạn short nào (transcript quá ngắn so với thời lượng yêu cầu?).")
    return out


# ------------------------------------------------------------------ dựng nguồn 9:16
def to_source_ranges(cut_map: dict, a: float, b: float) -> list[tuple[float, float]]:
    """Khoảng [a, b] trên bản cắt -> các khoảng tương ứng trên file gốc."""
    out = []
    for s in cut_map["segments"]:
        ds, de = s["dst_start"], s["dst_start"] + (s["src_end"] - s["src_start"])
        x0, x1 = max(a, ds), min(b, de)
        if x1 - x0 > 0.03:
            out.append((s["src_start"] + (x0 - ds), s["src_start"] + (x1 - ds)))
    return out


def person_center_x(matte: Path, a: float, b: float) -> float:
    """Trọng tâm ngang của người (0..1) trong đoạn a..b của bản cắt, đo từ matte.mp4. Không có thì 0.5."""
    if not matte.exists():
        return 0.5
    w, h = 160, 90
    raw = subprocess.run(["ffmpeg", "-v", "error", "-ss", f"{a:.2f}", "-t", f"{max(0.5, b - a):.2f}", "-i", str(matte),
                          "-vf", f"fps=2,scale={w}:{h}", "-f", "rawvideo", "-pix_fmt", "gray", "-"],
                         capture_output=True).stdout
    if not raw:
        return 0.5
    m = np.frombuffer(raw[: len(raw) // (w * h) * w * h], np.uint8).reshape(-1, h, w)[:, : h // 2] > 128  # nửa trên = đầu/vai
    cols = m.sum(axis=(0, 1)).astype(float)
    if cols.sum() < 1:
        return 0.5
    return float((cols * np.arange(w)).sum() / cols.sum() / (w - 1))


def build_short_source(work: Path, inputs: dict[str, Path], pick: dict, out: Path) -> str:
    part = pick["part"]
    src = inputs[part]
    cut_map = load_json(work / part / "cut_map.json")
    a, b = max(0.0, pick["start"] - LEAD), pick["end"] + TAIL
    ranges = to_source_ranges(cut_map, a, b)
    if not ranges:
        raise SystemExit(f"Không map được đoạn {a:.1f}-{b:.1f}s về file gốc.")
    cx = person_center_x(work / part / "matte.mp4", pick["start"], pick["end"])
    # crop 9:16 theo chiều cao gốc, căn theo trọng tâm người
    crop = (f"crop=trunc(ih*9/16/2)*2:ih:max(0\\,min(iw-trunc(ih*9/16/2)*2\\,iw*{cx:.4f}-trunc(ih*9/16/2))):0,"
            f"scale={OUT_W}:{OUT_H}:flags=lanczos,fps={FPS},setsar=1")
    # tua nhanh tới gần đoạn cần (seek khi transcode vẫn chính xác từng khung), mốc trim tính lại theo điểm tua
    t0 = max(0.0, ranges[0][0] - 1.0)
    span = ranges[-1][1] - t0 + 1.0
    rel = [(x - t0, y - t0) for x, y in ranges]
    n = len(rel)
    f = [f"[0:v]{crop},split={n}" + "".join(f"[vs{i}]" for i in range(n)),
         f"[0:a]aresample=48000,asplit={n}" + "".join(f"[as{i}]" for i in range(n))]
    for i, (x, y) in enumerate(rel):
        f.append(f"[vs{i}]trim=start={x:.3f}:end={y:.3f},setpts=PTS-STARTPTS[v{i}]")
        f.append(f"[as{i}]atrim=start={x:.3f}:end={y:.3f},asetpts=PTS-STARTPTS,afade=t=in:d=0.02,"
                 f"afade=t=out:st={max(0, y - x - 0.02):.3f}:d=0.02[a{i}]")
    f.append("".join(f"[v{i}][a{i}]" for i in range(n)) + f"concat=n={n}:v=1:a=1[v][a]")
    script = out.with_suffix(".filter.txt")
    script.write_text(";\n".join(f), encoding="utf-8")
    run(["ffmpeg", "-y", "-v", "error", "-ss", f"{t0:.3f}", "-t", f"{span:.3f}", "-i", src,
         "-filter_complex_script", script, "-map", "[v]", "-map", "[a]",
         "-c:v", "libx264", "-preset", "medium", "-crf", "15", "-pix_fmt", "yuv420p",
         "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", out])
    return f"{duration(out):.1f}s từ {src.name}, {n} đoạn, tâm người x={cx:.2f}"
