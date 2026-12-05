/**
 * Instagram Graph API — publish a Reel from a local video file.
 *
 * Auth: reuses the Facebook *Page* access token from .env. Instagram professional
 * accounts are reached through the Facebook Page they are linked to, so the same
 * token works as long as it carries `instagram_basic` + `instagram_content_publish`.
 *
 * Scheduling model: like TikTok, NOT like Facebook/YouTube. The Content
 * Publishing API has no scheduling field — media_publish makes the Reel live
 * immediately. `done` therefore means "already on Instagram".
 *
 * Upload: the classic flow wants a public `video_url` that Instagram fetches
 * itself, which a localhost app cannot provide. The resumable flow
 * (`upload_type=resumable` + rupload.facebook.com) lets us push the bytes
 * directly instead:
 *   1. POST /{ig-user-id}/media  media_type=REELS upload_type=resumable → container id + uri
 *   2. POST <uri>  (headers offset/file_size, body = raw file)
 *   3. poll GET /{container-id}?fields=status_code until FINISHED
 *   4. POST /{ig-user-id}/media_publish creation_id=<container-id> → media id
 */
import fs from "node:fs/promises";
import path from "node:path";

import { getCredentials as getFacebookCredentials } from "./facebook";
import { resolveVideoPath } from "./paths";
import type { Post } from "./types";

const GRAPH_VERSION = process.env.FACEBOOK_GRAPH_VERSION?.trim() || "v21.0";
/** Override to point at a mock server during testing. */
const GRAPH_HOST =
  process.env.INSTAGRAM_GRAPH_BASE_URL?.trim().replace(/\/$/, "") ||
  process.env.FACEBOOK_GRAPH_BASE_URL?.trim().replace(/\/$/, "") ||
  "https://graph.facebook.com";
const GRAPH_BASE = `${GRAPH_HOST}/${GRAPH_VERSION}`;
const RUPLOAD_HOST =
  process.env.INSTAGRAM_RUPLOAD_BASE_URL?.trim().replace(/\/$/, "") ||
  "https://rupload.facebook.com";

/** Instagram's caption limit. */
const MAX_CAPTION = 2200;

/** Reels accept MP4 and MOV only — WebM is rejected after a full upload. */
const ALLOWED_EXT = new Set([".mp4", ".mov"]);

/**
 * The file is sent in one request, so it is held in memory. This is a memory
 * guard for the app, not Instagram's own limit — Instagram stays the authority
 * on that and its error reaches the user verbatim.
 */
const MAX_IN_MEMORY_BYTES = 1024 * 1024 * 1024;

/** How long to wait for Instagram to finish processing an uploaded Reel. */
const PROCESS_TIMEOUT_MS = 5 * 60 * 1000;
const POLL_INTERVAL_MS = 5000;

export class InstagramError extends Error {}

export function isConfigured(): boolean {
  try {
    getFacebookCredentials();
    return true;
  } catch {
    return false;
  }
}

/**
 * Caption = Description only, the same rule as Facebook's composeMessage():
 * Title is an internal label for telling rows apart in the sheet.
 */
export function composeCaption(post: Post): string {
  return post.description.trim();
}

/**
 * Graph API error codes whose own message does not say what to do. The raw
 * message is still shown, so anything not listed stays debuggable.
 */
const ERROR_HINTS: Record<number, string> = {
  10:
    "Token Facebook thiếu quyền instagram_content_publish. Tạo lại Page Access Token " +
    "với các quyền instagram_basic, instagram_content_publish, pages_read_engagement.",
  200:
    "Token Facebook thiếu quyền đăng lên Instagram (instagram_content_publish).",
  190: "Facebook Page Access Token không hợp lệ hoặc đã hết hạn. Lấy token mới rồi khởi động lại server.",
  9: "Instagram giới hạn số bài đăng qua API (100 bài / 24 giờ). Chờ rồi thử lại.",
  4: "Vượt giới hạn số lần gọi API của app. Chờ vài phút rồi thử lại.",
};

type GraphErrorBody = {
  error?: {
    message?: string;
    code?: number;
    error_subcode?: number;
    error_user_msg?: string;
    error_user_title?: string;
  };
  debug_info?: { message?: string };
};

function describeGraphError(body: GraphErrorBody | null, status: number): string {
  const err = body?.error;
  if (!err) return body?.debug_info?.message || `HTTP ${status}`;

  const raw = err.error_user_msg || err.message || `HTTP ${status}`;
  const code = err.code !== undefined ? ` (code ${err.code}${err.error_subcode ? `/${err.error_subcode}` : ""})` : "";
  const hint = err.code !== undefined ? ERROR_HINTS[err.code] : undefined;
  return hint ? `${hint} — ${raw}${code}` : `${raw}${code}`;
}

async function graph<T>(
  method: "GET" | "POST",
  pathname: string,
  params: Record<string, string>,
): Promise<T> {
  const query = new URLSearchParams(params);
  const url =
    method === "GET" ? `${GRAPH_BASE}/${pathname}?${query}` : `${GRAPH_BASE}/${pathname}`;

  const response = await fetch(url, {
    method,
    headers:
      method === "POST" ? { "Content-Type": "application/x-www-form-urlencoded" } : undefined,
    body: method === "POST" ? query : undefined,
  });

  const json = (await response.json().catch(() => null)) as (T & GraphErrorBody) | null;
  if (!response.ok || !json || json.error) {
    throw new InstagramError(describeGraphError(json, response.status));
  }
  return json;
}

let cachedUserId: string | null = null;

/**
 * The Instagram professional account linked to the Facebook Page. Set
 * INSTAGRAM_USER_ID to skip the lookup (or to pick a different account).
 */
export async function getInstagramUserId(): Promise<string> {
  const fromEnv = process.env.INSTAGRAM_USER_ID?.trim();
  if (fromEnv) return fromEnv;
  if (cachedUserId) return cachedUserId;

  const { pageId, accessToken } = getFacebookCredentials();
  const json = await graph<{ instagram_business_account?: { id?: string } }>(
    "GET",
    pageId,
    { fields: "instagram_business_account", access_token: accessToken },
  );

  const id = json.instagram_business_account?.id;
  if (!id) {
    throw new InstagramError(
      "Facebook Page chưa liên kết với tài khoản Instagram chuyên nghiệp (Business/Creator). " +
        "Vào Meta Business Suite → Cài đặt → Tài khoản Instagram để liên kết, hoặc điền " +
        "INSTAGRAM_USER_ID vào .env.",
    );
  }
  cachedUserId = id;
  return id;
}

/** Step 1 — create an empty Reel container that accepts a direct upload. */
async function createContainer(
  igUserId: string,
  accessToken: string,
  caption: string,
): Promise<{ id: string; uri: string }> {
  const json = await graph<{ id?: string; uri?: string }>("POST", `${igUserId}/media`, {
    media_type: "REELS",
    upload_type: "resumable",
    caption,
    share_to_feed: "true",
    access_token: accessToken,
  });
  if (!json.id) throw new InstagramError("Instagram không trả về container id.");
  return {
    id: json.id,
    uri: json.uri || `${RUPLOAD_HOST}/ig-api-upload/${GRAPH_VERSION}/${json.id}`,
  };
}

/** Step 2 — push the raw bytes to rupload.facebook.com. */
async function uploadBytes(uri: string, accessToken: string, bytes: Buffer): Promise<void> {
  // When testing against a mock, keep the path but swap the host.
  const target = process.env.INSTAGRAM_RUPLOAD_BASE_URL
    ? `${RUPLOAD_HOST}${new URL(uri).pathname}`
    : uri;

  const response = await fetch(target, {
    method: "POST",
    headers: {
      Authorization: `OAuth ${accessToken}`,
      offset: "0",
      file_size: String(bytes.length),
      "Content-Type": "application/octet-stream",
    },
    body: new Uint8Array(bytes),
  });

  const json = (await response.json().catch(() => null)) as
    | ({ success?: boolean; message?: string } & GraphErrorBody)
    | null;
  if (!response.ok || json?.error || json?.success === false) {
    throw new InstagramError(
      `Upload video lên Instagram thất bại: ${json?.message || describeGraphError(json, response.status)}`,
    );
  }
}

/**
 * Step 3 — wait until Instagram has transcoded the video. Unlike TikTok, a
 * container that is not FINISHED cannot be published at all, so running out of
 * time is an error: the row goes back to `todo`. That is safe — an unpublished
 * container never appears on the profile, so the retry cannot double-post.
 */
async function waitUntilReady(containerId: string, accessToken: string): Promise<void> {
  const deadline = Date.now() + PROCESS_TIMEOUT_MS;

  while (Date.now() < deadline) {
    const json = await graph<{ status_code?: string; status?: string }>("GET", containerId, {
      fields: "status_code,status",
      access_token: accessToken,
    });

    switch (json.status_code) {
      case "FINISHED":
        return;
      case "ERROR":
        throw new InstagramError(
          `Instagram không xử lý được video${json.status ? `: ${json.status}` : ""}. ` +
            "Kiểm tra định dạng (MP4/MOV, H.264, AAC), thời lượng 3 giây – 15 phút, tỉ lệ 9:16.",
        );
      case "EXPIRED":
        throw new InstagramError("Container Instagram đã hết hạn trước khi kịp đăng.");
      case "PUBLISHED":
        return;
      default:
        await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
    }
  }

  throw new InstagramError(
    "Instagram xử lý video quá lâu (hơn 5 phút). Bài được trả về todo để thử lại lần sau.",
  );
}

/** Step 4 — make the processed container live. */
async function publishContainer(
  igUserId: string,
  accessToken: string,
  containerId: string,
): Promise<string> {
  const json = await graph<{ id?: string }>("POST", `${igUserId}/media_publish`, {
    creation_id: containerId,
    access_token: accessToken,
  });
  if (!json.id) throw new InstagramError("Instagram không trả về media id.");
  return json.id;
}

/**
 * Publishes one row's video as an Instagram Reel, immediately. Returns the
 * Instagram media id.
 */
export async function publishReel(post: Post): Promise<string> {
  const { accessToken } = getFacebookCredentials();

  const videoName = post.video.trim();
  if (!videoName) {
    throw new InstagramError(
      "Thiếu Video. Chạy pipeline để tạo video trước.",
    );
  }
  const filePath = resolveVideoPath(videoName);
  if (!filePath) {
    throw new InstagramError(
      `Tên video không hợp lệ: "${videoName}". Chỉ dùng file video nằm trong output/.`,
    );
  }
  if (!ALLOWED_EXT.has(path.extname(filePath).toLowerCase())) {
    throw new InstagramError(`Instagram Reels chỉ nhận MP4 hoặc MOV, không nhận "${videoName}".`);
  }

  const caption = composeCaption(post);
  if (caption.length > MAX_CAPTION) {
    throw new InstagramError(
      `Description dài ${caption.length} ký tự, Instagram chỉ cho tối đa ${MAX_CAPTION}.`,
    );
  }

  let size: number;
  try {
    size = (await fs.stat(filePath)).size;
  } catch {
    throw new InstagramError(`Không tìm thấy video "${videoName}" trong output/.`);
  }
  if (size === 0) throw new InstagramError(`Video "${videoName}" rỗng (0 byte).`);
  if (size > MAX_IN_MEMORY_BYTES) {
    throw new InstagramError(`Video "${videoName}" lớn hơn 1GB, quá lớn để đăng Reels.`);
  }

  const igUserId = await getInstagramUserId();
  const bytes = await fs.readFile(filePath);

  const container = await createContainer(igUserId, accessToken, caption);
  await uploadBytes(container.uri, accessToken, bytes);
  await waitUntilReady(container.id, accessToken);
  return publishContainer(igUserId, accessToken, container.id);
}

/** Connection check for the UI: the linked Instagram account's username. */
export async function checkConnection(): Promise<string> {
  const { accessToken } = getFacebookCredentials();
  const id = await getInstagramUserId();
  const json = await graph<{ username?: string }>("GET", id, { fields: "username", access_token: accessToken });
  return json.username ? `@${json.username}` : id;
}
