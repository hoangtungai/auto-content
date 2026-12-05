# CLAUDE.md

Hướng dẫn cho Claude Code khi làm việc trong repo này. Trao đổi với người dùng bằng tiếng Việt.

## Dự án

`auto-content` gộp hai dự án của **Hoang Tung AI**: `auto-edit-long` (pipeline Python edit video talking head) và
`auto-post` (Next.js đăng bài đa nền tảng). Một giao diện web hai tab:
① chạy pipeline edit intro + main_body + outro → video dài 16:9 + shorts 9:16 + metadata;
② xem video, sửa title/description/tags/caption, kết nối và lên lịch đăng YouTube / TikTok / Facebook / Instagram.

Không có database: bài đăng là các dòng của `data/content.xlsx`; trạng thái pipeline là `work/<run>/status.json`.

## Lệnh

```bash
npm run dev                                   # http://localhost:3000
npx tsc --noEmit                              # typecheck
.venv/bin/python -m autoedit pipeline --run <id> [--shorts N --short-min 30 --short-max 60] [--resume]
.venv/bin/python -m autoedit <cut|plan|compose|render> <video>   # từng bước một video (AUTOEDIT_WORK, AUTOEDIT_FORMAT)
.venv/bin/python -m autoedit metadata --run <id>
```

HyperFrames chạy bằng `node_modules/.bin/hyperframes`; cài npm với `npm_config_cache="$PWD/.npm-cache"`.

## Kiến trúc

- `autoedit/pipeline.py` điều phối: mỗi bước con là một tiến trình `python -m autoedit ...` riêng, nên
  `AUTOEDIT_FORMAT` (long | vertical) và `AUTOEDIT_WORK` (work/<run> hoặc work/<run>/shorts) đọc lúc import trong
  `common.py` là đủ — **đừng** đổi W/H lúc chạy trong cùng một tiến trình, các module đã `from .common import W, H`.
- Khung dọc: `cut.py` scale+crop; `layout.py` head text căn giữa trên đầu; `compose.py` vị trí logo/phụ đề riêng;
  `mg.py` vẽ mẫu trên khung 1920x1080 rồi thu nhỏ (STAGE_SCALE) — sửa mẫu MG thì vẫn dùng toạ độ 1920x1080.
- Shorts cắt từ **file gốc 4K** (không phải cut.mp4 1080p) qua `cut_map.json` để không bị mờ khi crop 9:16.
- `metadata.py` nhúng quy tắc skill long-metadata-seo / short-title-caption-tags-seo; code tự ép tags chữ thường
  ≤ 500 ký tự theo cách đếm YouTube, Instagram ≤ 5 hashtag, luôn có #HoangTungAI.
- Node gọi Python qua `src/lib/pipeline.ts` (process group detached → dừng được cả ffmpeg/hyperframes con).
  `importer.ts` nhập `output/<run>/metadata.json` vào Excel một lần (marker `output/<run>/.imported`).
- `src/lib/publisher.ts` là bộ lập lịch trong server (khởi động ở `src/instrumentation.ts`, mỗi 60 giây).

## Những chỗ dễ sai

- **Mô hình hẹn giờ khác nhau**: YouTube (`publishAt`, phải `privacyStatus: private`) và Facebook
  (`scheduled_publish_time`, ≥ 10 phút) giữ lịch phía nền tảng → upload ngay, `done` = đã giao. TikTok và Instagram
  **không có** API hẹn giờ → publisher chờ tới giờ mới đăng, server phải đang chạy.
- Facebook: short → Reels (`/video_reels`, tối đa 90 giây), video dài → video Page (resumable `/videos`).
- TikTok `inbox` (app sandbox): không gửi caption, video vào Hộp thư; giới hạn 5 lượt gửi / 24 giờ.
  Google không trả `refresh_token` khi refresh (giữ token cũ); TikTok trả token mới mỗi lần (phải ghi đè).
- Excel: mọi thao tác ghi qua `updatePosts()` (hàng đợi khoá). Đọc cột theo tên header. Ngày giờ lưu dạng chuỗi
  `YYYY-MM-DD HH:mm` giờ địa phương.
- `resolveVideoPath()` là ranh giới bảo mật: tên video đến từ Excel, chỉ cho `<run>/<file>` trong `output/`.
- `instrumentation.ts`: import Node-only phải nằm trong `if (process.env.NEXT_RUNTIME === "nodejs")`.
- Tailwind v4: class tự định nghĩa dùng `@utility`, không `@apply` class thường.

## Quy ước

- `input/`, `output/`, `work/`, `data/`, `.env` không commit.
- Logo chỉ dùng bản chính thức trong `media/logos/`; font phải đủ dấu tiếng Việt.
- Chuỗi hiển thị và lỗi viết tiếng Việt; tên biến, comment kỹ thuật tiếng Anh/Việt đều được.
