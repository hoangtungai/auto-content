/**
 * draft       — metadata generated, waiting for the user to review and schedule
 * todo        — queued: the scheduler will hand it to the platform (YouTube/Facebook
 *               right away with a server-side schedule; TikTok/Instagram when due)
 * inprogress  — upload running (a crash leaves it here on purpose, to avoid double posts)
 * done        — handed over (scheduled on YouTube/Facebook) or already live (TikTok/Instagram)
 * error       — failed; Note holds the reason. Re-queue manually.
 */
export const STATUSES = ["draft", "todo", "inprogress", "done", "error"] as const;
export type Status = (typeof STATUSES)[number];

export const PLATFORMS = ["youtube", "tiktok", "facebook", "instagram"] as const;
export type Platform = (typeof PLATFORMS)[number];

/** One row of data/content.xlsx = one video on one platform. */
export type Post = {
  id: number;
  /** Pipeline run id — folder name under output/ and work/. */
  run: string;
  /** "long" or "short_01", "short_02", ... */
  item: string;
  kind: "long" | "short";
  platform: Platform;
  /** YouTube title. Empty for caption-only platforms. */
  title: string;
  /** YouTube description, or the caption for TikTok / Facebook / Instagram. */
  description: string;
  /** YouTube tags, comma separated, lowercase. */
  tags: string;
  /** Video path relative to output/, e.g. "20261204-0930/long.mp4". */
  video: string;
  /** Local wall-clock "YYYY-MM-DDTHH:mm", or "" = publish as soon as possible. */
  scheduledDate: string;
  status: Status;
  postId: string;
  note: string;
};

export function isStatus(value: unknown): value is Status {
  return typeof value === "string" && (STATUSES as readonly string[]).includes(value);
}

export function isPlatform(value: unknown): value is Platform {
  return typeof value === "string" && (PLATFORMS as readonly string[]).includes(value);
}

/** Pipeline status.json, written by `python -m autoedit pipeline`. */
export type StepState = "pending" | "running" | "done" | "error" | "skipped";
export type PipelineStep = {
  id: string;
  label: string;
  group: string;
  state: StepState;
  started_at?: string;
  ended_at?: string;
  detail?: string;
  error?: string;
};
export type PipelineStatus = {
  run_id: string;
  created_at: string;
  updated_at?: string;
  finished_at?: string;
  state: "running" | "done" | "error" | "cancelled";
  pid?: number;
  current?: string | null;
  error?: string | null;
  inputs: Record<string, string>;
  options: { shorts: number; short_min: number; short_max: number };
  steps: PipelineStep[];
  log: string[];
  outputs: { long?: string; shorts?: string[] };
};
