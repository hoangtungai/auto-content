/**
 * TikTok OAuth (Login Kit v2) — obtaining and keeping a *user* access token.
 *
 * The client key/secret alone cannot post: the Content Posting API acts on
 * behalf of a creator, so it needs a user access token granted through the
 * authorisation flow. Tokens are cached in data/tiktok-token.json (gitignored)
 * and refreshed automatically.
 *
 * Lifetimes per TikTok docs: access_token 24h, refresh_token 365 days.
 */
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

import { DATA_DIR } from "./paths";

export const TOKEN_PATH = path.join(DATA_DIR, "tiktok-token.json");

const AUTHORIZE_URL = "https://www.tiktok.com/v2/auth/authorize/";

/** Override to point at a mock server during testing. */
const API_HOST =
  process.env.TIKTOK_API_BASE_URL?.trim().replace(/\/$/, "") ||
  "https://open.tiktokapis.com";

const TOKEN_URL = `${API_HOST}/v2/oauth/token/`;

/**
 * video.publish drives Direct Post, video.upload drives the inbox/draft flow.
 * Both are requested so TIKTOK_POST_MODE can be flipped without re-authorising.
 * user.info.basic is what creator_info/query needs.
 */
const SCOPES = "user.info.basic,video.publish,video.upload";

/** Refresh this long before actual expiry, so a slow upload cannot straddle it. */
const REFRESH_MARGIN_MS = 5 * 60 * 1000;

export class TikTokAuthError extends Error {}

type StoredToken = {
  accessToken: string;
  refreshToken: string;
  /** Epoch ms. */
  expiresAt: number;
  openId?: string;
  scope?: string;
};

type Credentials = { clientKey: string; clientSecret: string; redirectUri: string };

export function getCredentials(): Credentials {
  const clientKey = process.env.TIKTOK_CLIENT_KEY?.trim();
  const clientSecret = process.env.TIKTOK_CLIENT_SECRET?.trim();
  const redirectUri =
    process.env.TIKTOK_REDIRECT_URI?.trim() ||
    "http://localhost:3000/api/tiktok/callback";

  const missing: string[] = [];
  if (!clientKey) missing.push("TIKTOK_CLIENT_KEY");
  if (!clientSecret) missing.push("TIKTOK_CLIENT_SECRET");
  if (missing.length) {
    throw new TikTokAuthError(
      `Thiếu biến môi trường: ${missing.join(", ")}. Hãy điền vào file .env rồi khởi động lại server.`,
    );
  }

  return { clientKey: clientKey!, clientSecret: clientSecret!, redirectUri };
}

export function isConfigured(): boolean {
  try {
    getCredentials();
    return true;
  } catch {
    return false;
  }
}

/**
 * A token pasted straight into .env, bypassing the OAuth flow entirely. Useful
 * when the redirect URI cannot be registered (TikTok only accepts HTTPS for Web
 * apps, or localhost under a Desktop registration).
 */
function envToken(): string | null {
  return process.env.TIKTOK_ACCESS_TOKEN?.trim() || null;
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
      openId: parsed.openId,
      scope: parsed.scope,
    };
  } catch {
    return null;
  }
}

async function writeStoredToken(token: StoredToken): Promise<void> {
  await fs.mkdir(DATA_DIR, { recursive: true });
  // 0600: this file is equivalent to a password for the creator's account.
  await fs.writeFile(TOKEN_PATH, JSON.stringify(token, null, 2), { mode: 0o600 });
}

/** Whether a usable token exists — drives the "connect TikTok" banner. */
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

/** PKCE is required when the redirect URI is registered under "Desktop". */
export function usePkce(): boolean {
  return process.env.TIKTOK_USE_PKCE?.trim().toLowerCase() === "true";
}

export function makeCodeVerifier(): string {
  return crypto.randomBytes(48).toString("hex");
}

function codeChallenge(verifier: string): string {
  // TikTok specifies a hex-encoded SHA256 digest, not the base64url form used
  // by RFC 7636. Do not "fix" this to base64url — TikTok rejects it.
  return crypto.createHash("sha256").update(verifier).digest("hex");
}

export function authorizeUrl(state: string, verifier?: string): string {
  const { clientKey, redirectUri } = getCredentials();
  const params = new URLSearchParams({
    client_key: clientKey,
    response_type: "code",
    scope: SCOPES,
    redirect_uri: redirectUri,
    state,
  });
  if (verifier) {
    params.set("code_challenge", codeChallenge(verifier));
    params.set("code_challenge_method", "S256");
  }
  return `${AUTHORIZE_URL}?${params.toString()}`;
}

type TokenResponse = {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  open_id?: string;
  scope?: string;
  error?: string;
  error_description?: string;
};

async function requestToken(body: URLSearchParams): Promise<StoredToken> {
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
    throw new TikTokAuthError(`TikTok trả về phản hồi không hợp lệ (HTTP ${response.status}).`);
  }

  if (json.error || !json.access_token || !json.refresh_token) {
    const detail = json.error_description || json.error || `HTTP ${response.status}`;
    throw new TikTokAuthError(`Lấy token TikTok thất bại: ${detail}`);
  }

  return {
    accessToken: json.access_token,
    refreshToken: json.refresh_token,
    expiresAt: Date.now() + (json.expires_in ?? 86400) * 1000,
    openId: json.open_id,
    scope: json.scope,
  };
}

/** Exchanges the ?code from the callback for tokens and stores them. */
export async function exchangeCode(code: string, verifier?: string): Promise<StoredToken> {
  const { clientKey, clientSecret, redirectUri } = getCredentials();
  const body = new URLSearchParams({
    client_key: clientKey,
    client_secret: clientSecret,
    code,
    grant_type: "authorization_code",
    redirect_uri: redirectUri,
  });
  if (verifier) body.set("code_verifier", verifier);

  const token = await requestToken(body);
  await writeStoredToken(token);
  return token;
}

async function refreshStoredToken(current: StoredToken): Promise<StoredToken> {
  const { clientKey, clientSecret } = getCredentials();
  const token = await requestToken(
    new URLSearchParams({
      client_key: clientKey,
      client_secret: clientSecret,
      grant_type: "refresh_token",
      refresh_token: current.refreshToken,
    }),
  );
  // TikTok may hand back a *different* refresh token; persisting the new one is
  // mandatory or the next refresh fails.
  await writeStoredToken(token);
  return token;
}

/**
 * A valid access token, refreshing first if it is expired or nearly so.
 * Throws TikTokAuthError with an actionable message when not connected.
 */
export async function getAccessToken(): Promise<string> {
  const fromEnv = envToken();
  if (fromEnv) return fromEnv;

  const stored = await readStoredToken();
  if (!stored) {
    throw new TikTokAuthError(
      "Chưa kết nối tài khoản TikTok. Mở /api/tiktok/auth để cấp quyền, hoặc điền TIKTOK_ACCESS_TOKEN vào .env.",
    );
  }

  if (stored.expiresAt - Date.now() > REFRESH_MARGIN_MS) return stored.accessToken;

  try {
    return (await refreshStoredToken(stored)).accessToken;
  } catch (error) {
    const detail = error instanceof Error ? error.message : "Lỗi không xác định";
    throw new TikTokAuthError(
      `${detail} — refresh token có thể đã hết hạn. Mở /api/tiktok/auth để cấp quyền lại.`,
    );
  }
}
