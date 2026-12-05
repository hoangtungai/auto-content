/**
 * Scheduled Date handling.
 *
 * Two representations exist and must not be mixed up:
 *  - in the sheet:  "YYYY-MM-DD HH:mm"  (text, so it round-trips without timezone drift)
 *  - in the app:    "YYYY-MM-DDTHH:mm"  (what <input type="datetime-local"> expects)
 *
 * Both are *local wall-clock* time — the time the user typed, in the machine's
 * timezone. Only parseScheduledDate() turns that into a real instant.
 */

/** Facebook rejects a scheduled_publish_time less than 10 minutes out. */
export const MIN_SCHEDULE_LEAD_MS = 10 * 60 * 1000;

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

/**
 * ExcelJS decodes Excel serial dates as if they were UTC, so the UTC getters
 * give back the wall-clock time the user typed into the sheet. Do not swap
 * these for the local getters.
 */
export function formatExcelDate(d: Date): string {
  return (
    `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}` +
    `T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`
  );
}

/** Accepts Date cells, "YYYY-MM-DD HH:mm" and "YYYY-MM-DDTHH:mm". */
export function normaliseDate(value: unknown): string {
  if (value === null || value === undefined || value === "") return "";
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? "" : formatExcelDate(value);
  }

  const raw = String(value).trim();
  if (!raw) return "";

  const m = raw.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}`;

  const dateOnly = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (dateOnly) return `${dateOnly[1]}-${dateOnly[2]}-${dateOnly[3]}T00:00`;

  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return "";
  return (
    `${parsed.getFullYear()}-${pad(parsed.getMonth() + 1)}-${pad(parsed.getDate())}` +
    `T${pad(parsed.getHours())}:${pad(parsed.getMinutes())}`
  );
}

/**
 * "YYYY-MM-DDTHH:mm" (local wall-clock) → Date, or null when absent/malformed.
 * Built from local components so the instant matches the user's timezone.
 */
export function parseScheduledDate(value: string): Date | null {
  const m = value.trim().match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})$/);
  if (!m) return null;

  const date = new Date(
    Number(m[1]),
    Number(m[2]) - 1,
    Number(m[3]),
    Number(m[4]),
    Number(m[5]),
  );
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Human-readable local time, for error messages. */
export function describeDate(d: Date): string {
  return (
    `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}`
  );
}
