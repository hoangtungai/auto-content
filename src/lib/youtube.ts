/**
 * YouTube Data API v3 — videos.insert over the resumable upload protocol.
 *
 * Scheduling model: YouTube is like Facebook, NOT like TikTok. The video is
 * uploaded as `privacyStatus: "private"` with `status.publishAt` set to the
 * row's Scheduled Date, and YouTube flips it to public by itself at that
 * moment. Nothing here has to be running when the time arrives, so there is no
 * cron for YouTube — unlike TikTok, which has no scheduling field at all.
 *
 * `done` therefore means "uploaded and handed to YouTube", the same sense as
 * Facebook's `done`, not TikTok's "already live".
 */
import fs from "node:fs/promises";

import { describeDate, parseScheduledDate } from "./datetime";
import { resolveVideoPath, videoMimeTypeFor } from "./paths";
import { getAccessToken, isConfigured as isAuthConfigured } from "./youtube-auth";
import type { Post } from "./types";

/** Override to point at a mock server during testing. */
const UPLOAD_HOST =
  process.env.YOUTUBE_UPLOAD_BASE_URL?.trim().replace(/\/$/, "") ||
  "https://www.googleapis.com";

const UPLOAD_URL = `${UPLOAD_HOST}/upload/youtube/v3/videos`;

/** 22 = People & Blogs. Valid ids differ per region; see videoCategories.list. */
const CATEGORY_ID = process.env.YOUTUBE_CATEGORY_ID?.trim() || "22";

/**
 * YouTube requires every upload to declare whether it is child-directed.
 * Getting this wrong has legal weight (COPPA), so it is an explicit setting
 * rather than something inferred from the row.
 */
const MADE_FOR_KIDS =
  process.env.YOUTUBE_MADE_FOR_KIDS?.trim().toLowerCase() === "true";

/** YouTube's own limits on the metadata fields. */
const MAX_TITLE = 100;
const MAX_DESCRIPTION = 5000;

/**
 * How far ahead the Scheduled Date must be.
 *
 * publishAt is validated when the upload *finishes*, not when it starts, and a
 * large file can take several minutes to transfer. A timestamp that expires
 * mid-upload would be rejected after all those bytes had already been sent, so
 * the check happens up front instead.
 */
const MIN_LEAD_MS = 5 * 60 * 1000;

/**
 * Chunk size for the resumable PUTs. Every chunk except the last must be a
 * multiple of 256KB — 8MB is 32 × 256KB.
 */
const CHUNK_BYTES = 8 * 1024 * 1024;
/** YouTube's documented maximum file size. */
const MAX_VIDEO_BYTES = 128 * 1024 * 1024 * 1024;

/** Video language (BCP-47, e.g. "vi") sent as defaultLanguage + defaultAudioLanguage. */
const LANGUAGE = process.env.YOUTUBE_LANGUAGE?.trim() || "";

export class YouTubeError extends Error {}

/**
 * Tags column → snippet.tags. YouTube caps the total at 500 characters, counting
 * the commas and 2 extra characters for every tag that contains a space.
 */
export function composeTags(post: Post): string[] {
  const tags: string[] = [];
  let used = 0;
  for (const raw of post.tags.split(",")) {
    const tag = raw.replace(/[<>"#]/g, "").trim();
    if (!tag || tags.includes(tag)) continue;
    const cost = tag.length + (tag.includes(" ") ? 2 : 0) + (tags.length ? 1 : 0);
    if (used + cost > 500) break;
    tags.push(tag);
    used += cost;
  }
  return tags;
}

/** Optional recording location from YOUTUBE_LOCATION_* in .env. */
function recordingLocation(): Record<string, unknown> | null {
  const lat = Number(process.env.YOUTUBE_LOCATION_LAT);
  const lng = Number(process.env.YOUTUBE_LOCATION_LNG);
  const desc = process.env.YOUTUBE_LOCATION_DESCRIPTION?.trim();
  if (!process.env.YOUTUBE_LOCATION_LAT || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  return { location: { latitude: lat, longitude: lng }, ...(desc ? { locationDescription: desc } : {}) };
}

export function isConfigured(): boolean {
  return isAuthConfigured();
}

/**
 * YouTube has a real title field, so Title maps to it and Description to the
 * description — no concatenation like TikTok's single-text-field composeCaption().
 * Angle brackets are stripped: YouTube rejects them in both fields.
 */
export function composeSnippet(post: Post): { title: string; description: string } {
  const clean = (value: string) => value.replace(/[<>]/g, "").trim();

  const title = clean(post.title) || clean(post.description).split("\n")[0] || `Video #${post.id}`;
  return {
    title: title.slice(0, MAX_TITLE),
    description: clean(post.description).slice(0, MAX_DESCRIPTION),
  };
}

/**
 * Actionable guidance for the Google API error reasons whose own message does
 * not say what to do. The raw reason is still shown, so anything not listed
 * here stays debuggable.
 */
const ERROR_HINTS: Record<string, string> = {
  accessNotConfigured:
    "Project Google Cloud chưa bật YouTube Data API v3. Vào console.cloud.google.com → " +
    "APIs & Services → Library → bật \"YouTube Data API v3\" cho đúng project chứa OAuth client.",
  youtubeSignupRequired:
    "Tài khoản Google đã cấp quyền chưa có kênh YouTube nào. Tạo kênh rồi kết nối lại.",
  quotaExceeded:
    "Hết quota YouTube API cho hôm nay (mặc định 10.000 đơn vị/ngày). Quota reset lúc " +
    "0h theo giờ Thái Bình Dương, hoặc xin tăng quota trong Google Cloud Console.",
  uploadLimitExceeded:
    "Kênh đã đạt giới hạn số video tải lên trong ngày. Chờ 24 giờ rồi thử lại.",
  invalidPublishAt:
    "Scheduled Date không hợp lệ với YouTube — phải là một thời điểm trong tương lai.",
  invalidCategoryId:
    "YOUTUBE_CATEGORY_ID không hợp lệ ở quốc gia của kênh. Thử 22 (People & Blogs).",
  invalidTitle: "Tiêu đề không hợp lệ (rỗng, quá 100 ký tự, hoặc chứa < >).",
  invalidDescription: "Mô tả không hợp lệ (quá 5000 ký tự, hoặc chứa < >).",
  forbidden:
    "Token không đủ quyền để tải video lên kênh này. Mở /api/youtube/auth và chọn đúng " +
    "tài khoản có kênh cần đăng.",
  authError:
    "Access token không hợp lệ hoặc đã hết hạn. Mở /api/youtube/auth để cấp quyền lại.",
  failedPrecondition:
    "Yêu cầu thiếu thông tin bắt buộc — thường là chưa khai báo nội dung dành cho trẻ em " +
    "(YOUTUBE_MADE_FOR_KIDS).",
};

type GoogleErrorBody = {
  error?: {
    code?: number;
    message?: string;
    errors?: { reason?: string; message?: string }[];
    status?: string;
  };
};

/** Turns a Google API error body into a readable message. */
async function readApiError(response: Response): Promise<string> {
  let body: GoogleErrorBody | null = null;
  try {
    body = (await response.json()) as GoogleErrorBody;
  } catch {
    // Non-JSON body — fall through to the status line.
  }

  const err = body?.error;
  const reason = err?.errors?.[0]?.reason || err?.status;
  if (reason && ERROR_HINTS[reason]) return `${ERROR_HINTS[reason]} (${reason})`;

  const message = err?.errors?.[0]?.message || err?.message;
  if (message) return reason ? `${message} (${reason})` : message;
  return `HTTP ${response.status}`;
}

/**
 * Validates the Scheduled Date and returns it as the RFC 3339 string publishAt
 * expects. Required: a YouTube row with no date would upload as private and sit
 * there forever, which is worse than a clear error.
 */
function publishAtFor(post: Post): string | null {
  // No date = make it public right away (no publishAt).
  if (!post.scheduledDate.trim()) return null;
  const when = parseScheduledDate(post.scheduledDate);
  if (!when) {
    throw new YouTubeError("Scheduled Date không đúng định dạng YYYY-MM-DD HH:mm.");
  }

  const leadMs = when.getTime() - Date.now();
  if (leadMs < MIN_LEAD_MS) {
    const minutes = Math.floor(leadMs / 60000);
    const late =
      minutes < 0 ? `đã qua ${Math.abs(minutes)} phút` : `chỉ còn ${minutes} phút`;
    throw new YouTubeError(
      `Scheduled Date (${describeDate(when)}) ${late}. ` +
        "Video cần thời gian upload, hãy đặt lịch cách hiện tại ít nhất 5 phút (hoặc để trống để công khai ngay).",
    );
  }

  // toISOString() gives the UTC form of the local wall-clock time the user typed.
  return when.toISOString();
}

/**
 * Opens a resumable session and returns the session URI to PUT the bytes to.
 * The metadata (including publishAt) travels here, in the JSON body.
 */
async function startSession(
  accessToken: string,
  metadata: unknown,
  size: number,
  contentType: string,
): Promise<string> {
  const response = await fetch(
    `${UPLOAD_URL}?uploadType=resumable&part=${Object.keys(metadata as object).join(",")}`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json; charset=UTF-8",
        "X-Upload-Content-Length": String(size),
        "X-Upload-Content-Type": contentType,
      },
      body: JSON.stringify(metadata),
    },
  );

  if (!response.ok) throw new YouTubeError(await readApiError(response));

  const location = response.headers.get("location");
  if (!location) {
    throw new YouTubeError("YouTube không trả về session URI (header Location).");
  }
  return location;
}

/**
 * Sends the file to the session URI, one chunk at a time, and returns the new
 * video id from the final response.
 *
 * Chunks are read through a file handle rather than loaded up front — YouTube
 * accepts files up to 128GB and we must not hold that in memory.
 */
async function uploadChunks(
  sessionUri: string,
  accessToken: string,
  filePath: string,
  size: number,
  contentType: string,
): Promise<string> {
  const handle = await fs.open(filePath, "r");

  try {
    let start = 0;
    while (start < size) {
      const length = Math.min(CHUNK_BYTES, size - start);
      const end = start + length - 1;

      const buffer = Buffer.alloc(length);
      await handle.read(buffer, 0, length, start);

      const response = await fetch(sessionUri, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": contentType,
          "Content-Length": String(length),
          "Content-Range": `bytes ${start}-${end}/${size}`,
        },
        body: new Uint8Array(buffer),
        // 308 "Resume Incomplete" is the normal per-chunk answer. It is also an
        // HTTP redirect status, so following redirects would turn every chunk
        // into a wrong-shaped retry.
        redirect: "manual",
      });

      if (response.status === 308) {
        // The Range header is authoritative about how much actually landed —
        // trusting our own cursor would silently skip bytes after a short write.
        const range = response.headers.get("range");
        const received = range?.match(/bytes=0-(\d+)/);
        start = received ? Number(received[1]) + 1 : end + 1;
        continue;
      }

      if (!response.ok) throw new YouTubeError(await readApiError(response));

      // 200/201 with the video resource: the upload is complete.
      const json = (await response.json().catch(() => null)) as { id?: string } | null;
      if (!json?.id) throw new YouTubeError("YouTube không trả về video id.");
      return json.id;
    }
  } finally {
    await handle.close();
  }

  // Reachable only if the server 308'd on the final chunk without ever
  // returning the resource — treat it as a failure rather than marking the row
  // done for a video we cannot name.
  throw new YouTubeError(
    "Upload kết thúc nhưng YouTube chưa xác nhận video. Kiểm tra YouTube Studio trước khi đăng lại.",
  );
}

/**
 * Uploads one row's video to YouTube as a private video scheduled to become
 * public at its Scheduled Date. Returns the video id.
 */
export async function publishVideo(post: Post): Promise<string> {
  const videoName = post.video.trim();
  if (!videoName) {
    throw new YouTubeError(
      "Thiếu Video. Chạy pipeline để tạo video trước.",
    );
  }

  const filePath = resolveVideoPath(videoName);
  if (!filePath) {
    throw new YouTubeError(
      `Tên video không hợp lệ: "${videoName}". Chỉ dùng file .mp4, .mov hoặc .webm nằm trong output/.`,
    );
  }

  let size: number;
  try {
    size = (await fs.stat(filePath)).size;
  } catch {
    throw new YouTubeError(`Không tìm thấy video "${videoName}" trong output/.`);
  }
  if (size === 0) {
    throw new YouTubeError(`Video "${videoName}" rỗng (0 byte).`);
  }
  if (size > MAX_VIDEO_BYTES) {
    throw new YouTubeError(`Video "${videoName}" vượt quá giới hạn 128GB của YouTube.`);
  }

  const publishAt = publishAtFor(post);
  const { title, description } = composeSnippet(post);
  const accessToken = await getAccessToken();
  const contentType = videoMimeTypeFor(videoName);

  const metadata: Record<string, unknown> = {
    snippet: {
      title,
      description,
      tags: composeTags(post),
      categoryId: CATEGORY_ID,
      ...(LANGUAGE ? { defaultLanguage: LANGUAGE, defaultAudioLanguage: LANGUAGE } : {}),
    },
    status: publishAt
      ? {
          // publishAt is only accepted alongside privacyStatus "private"; YouTube
          // makes the video public itself when the time comes.
          privacyStatus: "private",
          publishAt,
          selfDeclaredMadeForKids: MADE_FOR_KIDS,
        }
      : { privacyStatus: "public", selfDeclaredMadeForKids: MADE_FOR_KIDS },
  };
  const location = recordingLocation();
  if (location) metadata.recordingDetails = location;

  const sessionUri = await startSession(accessToken, metadata, size, contentType);
  return uploadChunks(sessionUri, accessToken, filePath, size, contentType);
}
