import fs from "node:fs/promises";
import ExcelJS from "exceljs";

import { formatExcelDate, normaliseDate } from "./datetime";
import { COLUMNS, DATA_DIR, EXCEL_PATH, SHEET_NAME } from "./paths";
import { isPlatform, isStatus, type Post } from "./types";

/**
 * Writes are serialised through this promise chain. A cell edit, a scheduler
 * tick and a metadata import can land at once and saving is read-modify-write,
 * so concurrent saves would lose rows.
 *
 * Everything the queue runs must use the *Unlocked helpers below — re-entering
 * enqueue() from inside a queued job would deadlock.
 */
const g = globalThis as unknown as { __excelQueue?: Promise<unknown> };

function enqueue<T>(job: () => Promise<T>): Promise<T> {
  const run = (g.__excelQueue ?? Promise.resolve()).then(job, job);
  g.__excelQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

function cellText(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (value instanceof Date) return formatExcelDate(value);
  if (typeof value === "object") {
    if ("richText" in value && Array.isArray(value.richText)) {
      return value.richText.map((part) => part.text).join("").trim();
    }
    if ("text" in value && typeof value.text === "string") return value.text.trim();
    if ("result" in value) return cellText(value.result as ExcelJS.CellValue);
  }
  return String(value).trim();
}

async function fileExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

// --- unlocked primitives -----------------------------------------------------

async function persistUnlocked(posts: Post[]): Promise<Post[]> {
  await fs.mkdir(DATA_DIR, { recursive: true });

  const workbook = new ExcelJS.Workbook();
  workbook.creator = "auto-content";
  workbook.created = new Date();

  const sheet = workbook.addWorksheet(SHEET_NAME, { views: [{ state: "frozen", ySplit: 1 }] });
  sheet.columns = COLUMNS.map((c) => ({ header: c.header, key: c.key, width: c.width }));

  const header = sheet.getRow(1);
  header.font = { bold: true };
  header.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE8EDF5" } };

  for (const post of posts) {
    sheet.addRow({
      ...post,
      // Text, not a Date cell, so it round-trips without timezone drift.
      scheduledDate: post.scheduledDate ? post.scheduledDate.replace("T", " ") : "",
    });
  }
  sheet.getColumn("description").alignment = { wrapText: true, vertical: "top" };

  // Temp file + rename so a crash cannot truncate the real workbook.
  const tmpPath = `${EXCEL_PATH}.tmp`;
  await workbook.xlsx.writeFile(tmpPath);
  await fs.rename(tmpPath, EXCEL_PATH);
  return posts;
}

async function readUnlocked(): Promise<Post[]> {
  if (!(await fileExists(EXCEL_PATH))) return [];

  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(EXCEL_PATH);
  const sheet = workbook.getWorksheet(SHEET_NAME) ?? workbook.worksheets[0];
  if (!sheet) return [];

  // Map headers by name so a sheet re-ordered by hand in Excel still reads correctly.
  const indexByHeader = new Map<string, number>();
  sheet.getRow(1).eachCell((cell, colNumber) => {
    indexByHeader.set(cellText(cell.value).toLowerCase(), colNumber);
  });
  const col = (header: string) => indexByHeader.get(header.toLowerCase());

  const posts: Post[] = [];
  sheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return;
    const get = (header: string) => {
      const c = col(header);
      return c ? cellText(row.getCell(c).value) : "";
    };

    const platform = get("Platform").toLowerCase();
    const video = get("Video");
    if (!isPlatform(platform) || !video) return; // blank or foreign row

    const status = get("Status").toLowerCase();
    const id = Number.parseInt(get("ID"), 10);
    posts.push({
      id: Number.isFinite(id) ? id : posts.length + 1,
      run: get("Run"),
      item: get("Item"),
      kind: get("Kind") === "short" ? "short" : "long",
      platform,
      title: get("Title"),
      description: get("Description"),
      tags: get("Tags"),
      video,
      scheduledDate: normaliseDate(get("Scheduled Date")),
      status: isStatus(status) ? status : "draft",
      postId: get("Post ID"),
      note: get("Note"),
    });
  });
  return posts;
}

// --- public API --------------------------------------------------------------

export async function readPosts(): Promise<Post[]> {
  return readUnlocked();
}

/** Read-modify-write under the write lock. */
export async function updatePosts(
  mutate: (posts: Post[]) => Post[] | Promise<Post[]>,
): Promise<Post[]> {
  return enqueue(async () => persistUnlocked(await mutate(await readUnlocked())));
}

export function nextId(posts: Post[]): number {
  return posts.reduce((max, p) => Math.max(max, p.id), 0) + 1;
}

/** Fields the UI may edit. Everything else is owned by the importer / scheduler. */
export const EDITABLE = ["title", "description", "tags", "scheduledDate"] as const;
export type EditableField = (typeof EDITABLE)[number];

export function sanitisePatch(input: Record<string, unknown>): Partial<Pick<Post, EditableField>> {
  const out: Partial<Pick<Post, EditableField>> = {};
  if (typeof input.title === "string") out.title = input.title;
  if (typeof input.description === "string") out.description = input.description;
  if (typeof input.tags === "string") out.tags = input.tags;
  if (input.scheduledDate !== undefined) out.scheduledDate = normaliseDate(input.scheduledDate);
  return out;
}
