"""Tạo thông tin đăng bài cho video dài và từng short: YouTube (title, description, tags) +
caption TikTok, Facebook Reels, Instagram Reels — khớp nội dung thật của video đã edit.

Người viết là Claude Code headless (`claude -p`), theo quy tắc kênh Hoang Tung AI
(skill long-metadata-seo / short-title-caption-tags-seo). Sau đó code tự kiểm luật:
tags 100% chữ thường và ≤ 500 ký tự theo cách đếm của YouTube, title ≤ 100, description ≤ 5000,
Instagram ≤ 5 hashtag, luôn có #HoangTungAI ở description YouTube.

Ra output/<run>/metadata.json — giao diện web nhập file này vào data/content.xlsx.
"""
from __future__ import annotations

import json
import re
import shutil
import subprocess
from pathlib import Path

from .common import claude_cmd, duration, load_json, log, save_json

WEBSITE = "https://hoangtungai.com"
BRAND_TAG = "#HoangTungAI"
BRAND_KEYWORDS = ("học ai cho người mới, tự học ai, học ai từ con số 0, học ai cho người đi làm, ai cho non tech, "
                  "ai cho người mới, claude code, claude ai, ai automation, tự động hóa công việc, học ai, khóa học ai, "
                  "hoang tung ai, vibe coding, ai cho doanh nghiệp, tự động hoá quy trình, nhân sự ai, giải pháp ai, "
                  "tư vấn ai, ứng dụng ai, làm video ai")

COMMON_RULES = f"""Kênh: Hoang Tung AI (Hoàng Tùng AI) — chia sẻ cách dùng AI, Claude Code, Vibe Coding để tự động hoá công việc.
Giọng văn giản dị, thân thiện, chuyên môn dễ hiểu, không hype. CHỈ viết đúng những gì có trong transcript:
không bịa số liệu, kết quả, link, @mention; không hứa viral/CTR; không "miễn phí 100%", "nhanh nhất".
Kho từ khóa thương hiệu (chỉ chọn cái khớp nội dung thật): {BRAND_KEYWORDS}.
YouTube Tags: danh sách tag KHÔNG có dấu #, 100% chữ thường (kể cả tên công cụ), có biến thể có dấu/không dấu,
có "hoang tung ai"; cố gắng tổng 480-495 ký tự theo cách đếm YouTube
(sum(len(tag) + 2 nếu tag có dấu cách) + số dấu phẩy) và KHÔNG vượt 500. Tags không được nằm trong description."""

LONG_PROMPT = """Bạn chuẩn bị gói metadata đăng YouTube cho một video DÀI đã edit xong, kèm caption đăng lại bản dài lên
TikTok, Facebook và Instagram.
{rules}

YÊU CẦU YouTube:
- title: ≤ 100 ký tự, tự nhiên, tên công cụ/lợi ích chính đặt sớm, không viết HOA toàn bộ.
- description theo khuôn (giữ nguyên các tiêu đề mục có emoji):
  1-2 câu mở chứa từ khóa chính, nêu vấn đề và kết quả người xem nhận được.
  Đoạn mô tả 200-300 từ: bài toán → những gì sẽ xem/làm → kết quả/bài học và giới hạn.
  ⏱ MỤC LỤC VIDEO — mỗi dòng "MM:SS Tên chương", dòng đầu 00:00, ≥ 3 chương tăng dần, mỗi chương ≥ 10 giây,
     dùng ĐÚNG mốc thời gian lấy từ transcript bên dưới (đây là timeline thật của bản dựng).
  📩 LIÊN HỆ / ĐĂNG KÝ — "Website: {website}" và "Form đăng ký học hoặc tư vấn: [CẦN ĐIỀN: LINK FORM ĐĂNG KÝ]" + 1 CTA ngắn.
  2-4 hashtag, bắt buộc {brand}.
  📝 PROMPT ĐÃ DÙNG TRONG VIDEO — "[CẦN DÁN: PROMPT THỰC TẾ ĐÃ DÙNG]" (không tự sáng tác prompt).
  🔗 SOURCE / TÀI NGUYÊN TRONG VIDEO — mục CUỐI CÙNG, "[CẦN BỔ SUNG: SOURCE/REPOSITORY/LINK THAM KHẢO ĐÃ DÙNG]".
- tags: mảng chuỗi.
Caption các nền tảng khác (đăng bản dài, có dòng hashtag ở cuối caption):
- tiktok: 1-2 câu ngắn đời thường, mở bằng bài toán/công cụ/kết quả thật; 2-4 hashtag liên quan, không #fyp #viral.
- facebook: 1-3 câu, mở bằng vấn đề công việc hoặc kết quả có thật, có thể kết bằng 1 câu hỏi cụ thể; 0-3 hashtag; không link.
- instagram: 1-3 dòng ngắn, lợi ích ngay dòng đầu, CTA lưu lại/chia sẻ nếu hợp; 3-5 hashtag (tối đa 5).

Trả về DUY NHẤT JSON:
{{"youtube": {{"title": "...", "description": "...", "tags": ["..."]}}, "tiktok": {{"caption": "..."}},
  "facebook": {{"caption": "..."}}, "instagram": {{"caption": "..."}}}}

Video dài {dur}. Các phần: {sections}.
Transcript (MM:SS<TAB>câu):
{transcript}
"""

SHORT_PROMPT = """Bạn chuẩn bị metadata cho một video NGẮN 9:16 ({dur}) cắt từ video dài, đăng lên YouTube Shorts, TikTok,
Facebook Reels, Instagram Reels — một lời hứa nội dung nhất quán, diễn đạt riêng cho từng nền tảng.
{rules}

YÊU CẦU:
- youtube.title: ≤ 100 ký tự (nên ≤ 70), từ khóa/tác vụ chính đặt sớm, không giật gân rỗng. Không cần thêm #Shorts.
- youtube.description: 1-2 dòng đầu đủ hiểu từ khóa + giá trị thật, tối đa vài dòng thêm; dòng cuối là 2-4 hashtag có {brand}.
- youtube.tags: mảng chuỗi.
- tiktok.caption: 1-2 câu ngắn đời thường; CTA "lưu lại để thử" nếu clip hướng dẫn thao tác; dòng cuối 2-4 hashtag (không #fyp #viral).
- facebook.caption: 1-3 câu ngắn, mở bằng vấn đề công việc/kết quả thật, có thể kết bằng câu hỏi cụ thể; 0-3 hashtag; không link.
- instagram.caption: 1-3 dòng ngắn, mẹo/kết quả ở dòng đầu; CTA lưu/chia sẻ nếu hữu ích; 3-5 hashtag (TỐI ĐA 5).

Trả về DUY NHẤT JSON:
{{"youtube": {{"title": "...", "description": "...", "tags": ["..."]}}, "tiktok": {{"caption": "..."}},
  "facebook": {{"caption": "..."}}, "instagram": {{"caption": "..."}}}}

Tiêu đề làm việc của đoạn: {title}
Transcript:
{transcript}
"""


def mmss(t: float) -> str:
    t = int(t)
    return f"{t // 3600}:{t % 3600 // 60:02d}:{t % 60:02d}" if t >= 3600 else f"{t // 60:02d}:{t % 60:02d}"


def sentences_text(words: list[dict], with_time: bool = True) -> str:
    out, cur = [], []
    for w in words:
        cur.append(w)
        if w["text"][-1:] in ".?!" or len(cur) >= 40:
            out.append((cur[0]["start"], " ".join(x["text"] for x in cur))); cur = []
    if cur:
        out.append((cur[0]["start"], " ".join(x["text"] for x in cur)))
    return "\n".join(f"{mmss(t)}\t{s}" if with_time else s for t, s in out)


# ------------------------------------------------------------------ kiểm luật
def tag_chars(tags: list[str]) -> int:
    return sum(len(t) + (2 if " " in t else 0) for t in tags) + max(0, len(tags) - 1)


def clean_tags(tags) -> list[str]:
    if isinstance(tags, str):
        tags = tags.split(",")
    out, seen = [], set()
    for t in tags or []:
        t = re.sub(r"[#<>\"]", "", str(t)).strip().lower()
        t = re.sub(r"\s+", " ", t)
        if t and t not in seen:
            seen.add(t); out.append(t)
    if "hoang tung ai" not in seen:
        out.append("hoang tung ai")
    while out and tag_chars(out) > 500:
        out.pop(-2 if out[-1] == "hoang tung ai" and len(out) > 1 else -1)
    return out


def hashtags(text: str) -> list[str]:
    return re.findall(r"#[\wÀ-ỹ]+", text)


def limit_hashtags(text: str, n: int) -> str:
    tags = hashtags(text)
    for extra in tags[n:]:
        text = re.sub(rf"\s*{re.escape(extra)}\b", "", text, count=1)
    return text.strip()


def normalise(m: dict, fallback_title: str) -> dict:
    yt = m.get("youtube") or {}
    title = re.sub(r"[<>]", "", str(yt.get("title") or fallback_title)).strip()[:100]
    desc = re.sub(r"[<>]", "", str(yt.get("description") or "")).strip()
    if BRAND_TAG.lower() not in desc.lower():
        # hashtag thương hiệu đặt trước mục PROMPT nếu có, không thì ở cuối
        i = desc.find("📝")
        desc = (desc[:i].rstrip() + f"\n\n{BRAND_TAG}\n\n" + desc[i:]) if i >= 0 else (desc + f"\n\n{BRAND_TAG}")
    tags = clean_tags(yt.get("tags"))
    cap = lambda k: str((m.get(k) or {}).get("caption") or "").strip()
    return {
        "youtube": {"title": title, "description": desc[:5000], "tags": tags, "tag_chars": tag_chars(tags)},
        "tiktok": {"caption": cap("tiktok")[:2200]},
        "facebook": {"caption": cap("facebook")},
        "instagram": {"caption": limit_hashtags(cap("instagram"), 5)[:2200]},
    }


def fallback(title: str, text: str, long: bool) -> dict:
    first = text.split(".")[0][:200]
    desc = f"{first}.\n\nWebsite: {WEBSITE}\n\n{BRAND_TAG} #HocAI"
    return {"youtube": {"title": title, "description": desc, "tags": ["hoang tung ai", "học ai", "claude code"]},
            "tiktok": {"caption": f"{first}\n\n#HoangTungAI #HocAI"},
            "facebook": {"caption": f"{first}\n\n#HoangTungAI"},
            "instagram": {"caption": f"{first}\n\n#HoangTungAI #HocAI #AI"}}


def ask_claude(prompt: str) -> dict | None:
    if not shutil.which("claude"):
        return None
    try:
        r = subprocess.run(claude_cmd(), input=prompt, text=True, capture_output=True, timeout=600, cwd="/tmp")
    except subprocess.TimeoutExpired:
        log("Claude quá thời gian khi viết metadata."); return None
    m = re.search(r"\{.*\}", r.stdout, re.S)
    if r.returncode != 0 or not m:
        log(f"Claude không trả JSON hợp lệ: {r.stderr[-300:]}"); return None
    try:
        return json.loads(m.group(0))
    except json.JSONDecodeError:
        return None


def make_metadata(work: Path, out: Path, run_id: str) -> dict:
    items, sources = [], set()

    # video dài
    lt = load_json(work / "long_transcript.json")
    sections = ", ".join(f"{s['part']} từ {mmss(s['start'])}" for s in lt["sections"])
    text = sentences_text(lt["words"])
    log("Claude đang viết metadata video dài ...")
    raw = ask_claude(LONG_PROMPT.format(rules=COMMON_RULES, website=WEBSITE, brand=BRAND_TAG, dur=mmss(lt["duration"]),
                                        sections=sections, transcript=text))
    sources.add("claude" if raw else "dự phòng")
    plain = " ".join(w["text"] for w in lt["words"])
    items.append({"key": "long", "kind": "long", "label": "Video dài", "video": f"{run_id}/long.mp4",
                  "duration": lt["duration"], **normalise(raw or fallback("Video mới", plain, True), "Video mới")})

    # shorts
    sp = work / "shorts.json"
    picks = load_json(sp)["shorts"] if sp.exists() else []
    for k, pk in enumerate(picks, 1):
        key = f"short_{k:02d}"
        video = out / f"{key}.mp4"
        if not video.exists():
            continue
        tr_p = work / "shorts" / key / "transcript.json"
        words = load_json(tr_p)["words"] if tr_p.exists() else []
        body = sentences_text(words, with_time=False) if words else pk["text"]
        dur = duration(video)
        log(f"Claude đang viết metadata {key} ...")
        raw = ask_claude(SHORT_PROMPT.format(rules=COMMON_RULES, brand=BRAND_TAG, dur=f"{dur:.0f} giây",
                                             title=pk["title"], transcript=body))
        sources.add("claude" if raw else "dự phòng")
        items.append({"key": key, "kind": "short", "label": f"Short {k}", "video": f"{run_id}/{key}.mp4",
                      "duration": round(dur, 1), "source_part": pk["part"],
                      **normalise(raw or fallback(pk["title"], body, False), pk["title"])})

    data = {"run_id": run_id, "source": " + ".join(sorted(sources)), "items": items}
    save_json(out / "metadata.json", data)
    log(f"Metadata: {len(items)} video -> {out / 'metadata.json'}")
    return data
