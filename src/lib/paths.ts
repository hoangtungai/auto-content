import path from "node:path";

/**
 * Everything lives on disk next to the app. No database: posts are rows in
 * data/content.xlsx, edited videos sit in output/<run>/, pipeline state in
 * work/<run>/status.json.
 */
export const ROOT_DIR = process.cwd();
export const DATA_DIR = path.join(ROOT_DIR, "data");
export const INPUT_DIR = path.join(ROOT_DIR, "input");
export const OUTPUT_DIR = path.join(ROOT_DIR, "output");
export const WORK_DIR = path.join(ROOT_DIR, "work");
export const EXCEL_PATH = path.join(DATA_DIR, "content.xlsx");

export const SHEET_NAME = "Posts";

/** Column order in the sheet — the header row is written from this. Read back by header name. */
export const COLUMNS = [
  { key: "id", header: "ID", width: 6 },
  { key: "run", header: "Run", width: 16 },
  { key: "item", header: "Item", width: 10 },
  { key: "kind", header: "Kind", width: 7 },
  { key: "platform", header: "Platform", width: 11 },
  { key: "title", header: "Title", width: 40 },
  { key: "description", header: "Description", width: 70 },
  { key: "tags", header: "Tags", width: 50 },
  { key: "video", header: "Video", width: 28 },
  { key: "scheduledDate", header: "Scheduled Date", width: 18 },
  { key: "status", header: "Status", width: 11 },
  { key: "postId", header: "Post ID", width: 24 },
  { key: "note", header: "Note", width: 50 },
] as const;

export const ALLOWED_VIDEO_EXT = new Set([".mp4", ".mov", ".webm"]);

const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * Resolve a video reference ("<run>/<file>.mp4", relative to output/) to an
 * absolute path. The value comes from the spreadsheet, so it is untrusted:
 * at most one directory level, plain names only, video extensions only.
 */
export function resolveVideoPath(name: string): string | null {
  const parts = name.trim().split("/");
  if (parts.length < 1 || parts.length > 2) return null;
  if (!parts.every((p) => SAFE_SEGMENT.test(p) && p !== "." && p !== "..")) return null;
  const file = parts[parts.length - 1];
  if (!ALLOWED_VIDEO_EXT.has(path.extname(file).toLowerCase())) return null;

  const full = path.resolve(OUTPUT_DIR, ...parts);
  if (!full.startsWith(OUTPUT_DIR + path.sep)) return null;
  return full;
}

/** A pipeline run id doubles as a folder name — keep it boring. */
export function isSafeRunId(run: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(run);
}

/** Content-Type for a video. TikTok's upload endpoint only accepts these three values. */
export function videoMimeTypeFor(fileName: string): string {
  switch (path.extname(fileName).toLowerCase()) {
    case ".mov":
      return "video/quicktime";
    case ".webm":
      return "video/webm";
    default:
      return "video/mp4";
  }
}
