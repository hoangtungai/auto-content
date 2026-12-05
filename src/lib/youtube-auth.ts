/**
 * Google OAuth 2.0 — obtaining and keeping a *user* access token for YouTube.
 *
 * Same role as tiktok-auth.ts: the client id/secret alone cannot upload, the
 * Data API acts on behalf of a channel owner. Tokens are cached in
 * data/youtube-token.json (gitignored, 0600) and refreshed automatically.
 *
 * ONE IMPORTANT DIFFERENCE FROM TIKTOK: Google returns a refresh_token only on
 * the very first consent, and *never* on a refresh response. TikTok hands back
 * a (possibly new) refresh token every time and we must overwrite it; here the
 * opposite is true — overwriting with the missing value would destroy the only
 * copy we will ever get. See mergeToken().
 *
 * Lifetimes: access_token 1h, refresh_token until revoked (but a client left in
 * "Testing" publishing status expires them after 7 days).
 */
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

import { DATA_DIR } from "./paths";

export const TOKEN_PATH = path.join(DATA_DIR, "youtube-token.json");

const AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";

/** Override to point at a mock server during testing. */
const OAUTH_HOST =
  process.env.YOUTUBE_OAUTH_BASE_URL?.trim().replace(/\/$/, "") ||
  "https://oauth2.googleapis.com";

const TOKEN_URL = `${OAUTH_HOST}/token`;

/**
 * youtube.upload is all videos.insert needs. Deliberately not asking for the
 * broader youtube / youtube.readonly scopes — they widen the consent screen and
 * this app never reads the channel.
 */
const SCOPES = "https://www.googleapis.com/auth/youtube.upload";

/** Refresh this long before actual expiry, so a slow upload cannot straddle it. */
const REFRESH_MARGIN_MS = 5 * 60 * 1000;

export class YouTubeAuthError extends Error {}

type StoredToken = {
  accessToken: string;
  refreshToken: string;
  /** Epoch ms. */
  expiresAt: number;
  scope?: string;
};

type Credentials = { clientId: string; clientSecret: string; redirectUri: string };

export function getCredentials(): Credentials {
  const clientId = process.env.YOUTUBE_CLIENT_ID?.trim();
  const clientSecret = process.env.YOUTUBE_CLIENT_SECRET?.trim();
  const redirectUri =
    process.env.YOUTUBE_REDIRECT_URI?.trim() ||
    "http://localhost:3000/api/youtube/callback";

  const missing: string[] = [];
  if (!clientId) missing.push("YOUTUBE_CLIENT_ID");
  if (!clientSecret) missing.push("YOUTUBE_CLIENT_SECRET");
  if (missing.length) {
    throw new YouTubeAuthError(
      `Thiếu biến môi trường: ${missing.join(", ")}. Hãy điền vào file .env rồi khởi động lại server.`,
    );
  }

  return { clientId: clientId!, clientSecret: clientSecret!, redirectUri };
}

export function isConfigured(): boolean {
  try {
    getCredentials();
    return true;
  } catch {
    return false;
  }
}

/** A token pasted straight into .env, bypassing the OAuth flow (mock testing). */
function envToken(): string | null {
  return process.env.YOUTUBE_ACCESS_TOKEN?.trim() || null;
}

// --- token store -------------------------------------------------------------

async function readStoredToken(): Promise<StoredToken | null> {
  try {
    const raw = await fs.readFile(TOKEN_PATH, "utf8");
    const parsed = JSON.parse(raw) as Partial<StoredToken>;
    if (!parsed.accessToken || !parsed.refreshToken) return null;
    return {
      accessToken: parsed.accessToken,
      refreshToken: parsed.refreshToken,
      expiresAt: Number(parsed.expiresAt) || 0,
      scope: parsed.scope,
    };
  } catch {
    return null;
  }
}

async function writeStoredToken(token: StoredToken): Promise<void> {
  await fs.mkdir(DATA_DIR, { recursive: true });
  // 0600: this file is equivalent to a password for the channel.
  await fs.writeFile(TOKEN_PATH, JSON.stringify(token, null, 2), { mode: 0o600 });
}

/** Whether a usable token exists — drives the "connect YouTube" banner. */
export async function isConnected(): Promise<boolean> {
  if (envToken()) return true;
  return (await readStoredToken()) !== null;
}

export async function disconnect(): Promise<void> {
  await fs.rm(TOKEN_PATH, { force: true });
}

// --- authorisation flow ------------------------------------------------------

export function randomState(): string {
  return crypto.randomBytes(16).toString("hex");
}

/**
 * access_type=offline + prompt=consent is what produces a refresh_token.
 * Without prompt=consent Google silently omits it on every consent after the
 * first, and the connection then dies an hour later with no way to renew.
 */
export function authorizeUrl(state: string): string {
  const { clientId, redirectUri } = getCredentials();
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: SCOPES,
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    state,
  });
  return `${AUTHORIZE_URL}?${params.toString()}`;
}

type TokenResponse = {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  error?: string;
  error_description?: string;
};

async function requestToken(body: URLSearchParams): Promise<TokenResponse> {
  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "Cache-Control": "no-cache",
    },
    body,
  });

  let json: TokenResponse;
  try {
    json = (await response.json()) as TokenResponse;
  } catch {
    throw new YouTubeAuthError(
      `Google trả về phản hồi không hợp lệ (HTTP ${response.status}).`,
    );
  }

  if (json.error || !json.access_token) {
    const detail = json.error_description || json.error || `HTTP ${response.status}`;
    throw new YouTubeAuthError(`Lấy token Google thất bại: ${detail}`);
  }
  return json;
}

/**
 * Builds the record to persist. `previous` supplies the refresh token whenever
 * the response omits it — which is every refresh response Google sends.
 */
function mergeToken(json: TokenResponse, previous?: StoredToken | null): StoredToken {
  const refreshToken = json.refresh_token?.trim() || previous?.refreshToken;
  if (!refreshToken) {
    throw new YouTubeAuthError(
      "Google không trả về refresh_token. Vào https://myaccount.google.com/permissions, " +
        "gỡ quyền của app rồi bấm kết nối lại để Google hỏi lại từ đầu.",
    );
  }
  return {
    accessToken: json.access_token!,
    refreshToken,
    expiresAt: Date.now() + (json.expires_in ?? 3600) * 1000,
    scope: json.scope,
  };
}

/** Exchanges the ?code from the callback for tokens and stores them. */
export async function exchangeCode(code: string): Promise<StoredToken> {
  const { clientId, clientSecret, redirectUri } = getCredentials();
  const json = await requestToken(
    new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      code,
      grant_type: "authorization_code",
      redirect_uri: redirectUri,
    }),
  );

  const token = mergeToken(json, await readStoredToken());
  await writeStoredToken(token);
  return token;
}

async function refreshStoredToken(current: StoredToken): Promise<StoredToken> {
  const { clientId, clientSecret } = getCredentials();
  const json = await requestToken(
    new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: "refresh_token",
      refresh_token: current.refreshToken,
    }),
  );

  // Google omits refresh_token here — mergeToken() carries the old one forward.
  const token = mergeToken(json, current);
  await writeStoredToken(token);
  return token;
}

/**
 * A valid access token, refreshing first if it is expired or nearly so.
 * Throws YouTubeAuthError with an actionable message when not connected.
 */
export async function getAccessToken(): Promise<string> {
  const fromEnv = envToken();
  if (fromEnv) return fromEnv;

  const stored = await readStoredToken();
  if (!stored) {
    throw new YouTubeAuthError(
      "Chưa kết nối kênh YouTube. Mở /api/youtube/auth để cấp quyền cho ứng dụng.",
    );
  }

  if (stored.expiresAt - Date.now() > REFRESH_MARGIN_MS) return stored.accessToken;

  try {
    return (await refreshStoredToken(stored)).accessToken;
  } catch (error) {
    const detail = error instanceof Error ? error.message : "Lỗi không xác định";
    throw new YouTubeAuthError(
      `${detail} — refresh token có thể đã bị thu hồi (OAuth client để ở chế độ "Testing" ` +
        "thì token hết hạn sau 7 ngày). Mở /api/youtube/auth để cấp quyền lại.",
    );
  }
}
