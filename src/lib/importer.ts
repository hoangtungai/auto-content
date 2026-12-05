/**
 * Turns output/<run>/metadata.json (written by the pipeline's metadata step)
 * into rows of data/content.xlsx: one row per video per platform, status draft.
 *
 * A run is imported once. The marker file output/<run>/.imported stops a run
 * from coming back after the user deletes its rows in Excel.
 */
import fs from "node:fs/promises";
import path from "node:path";

import { nextId, updatePosts } from "./excel";
import { isSafeRunId, OUTPUT_DIR } from "./paths";
import type { Platform, Post } from "./types";

type PlatformMeta = { title?: string; description?: string; tags?: string[]; caption?: string };
type MetaItem = {
  key: string;
  kind: "long" | "short";
  label: string;
  video: string;
  duration: number;
  youtube: PlatformMeta;
  tiktok: PlatformMeta;
  facebook: PlatformMeta;
  instagram: PlatformMeta;
};
export type RunMetadata = { run_id: string; source: string; items: MetaItem[] };

export async function readMetadata(run: string): Promise<RunMetadata | null> {
  if (!isSafeRunId(run)) return null;
  try {
    return JSON.parse(await fs.readFile(path.join(OUTPUT_DIR, run, "metadata.json"), "utf8")) as RunMetadata;
  } catch {
    return null;
  }
}

function rowsFor(run: string, item: MetaItem): Omit<Post, "id">[] {
  const base = { run, item: item.key, kind: item.kind, video: item.video, scheduledDate: "", status: "draft" as const, postId: "", note: "" };
  const caption = (p: Platform) => (item[p] as PlatformMeta)?.caption ?? "";
  return [
    {
      ...base,
      platform: "youtube",
      title: item.youtube?.title ?? "",
      description: item.youtube?.description ?? "",
      tags: (item.youtube?.tags ?? []).join(", "),
    },
    ...(["tiktok", "facebook", "instagram"] as const).map((platform) => ({
      ...base,
      platform,
      title: "",
      description: caption(platform),
      tags: "",
    })),
  ];
}

/** Import every finished run that has metadata.json but no .imported marker yet. */
export async function syncImports(): Promise<number> {
  let runs: string[] = [];
  try {
    runs = (await fs.readdir(OUTPUT_DIR)).filter(isSafeRunId);
  } catch {
    return 0;
  }
  let imported = 0;
  for (const run of runs) {
    const marker = path.join(OUTPUT_DIR, run, ".imported");
    try {
      await fs.access(marker);
      continue;
    } catch {
      // not imported yet
    }
    const meta = await readMetadata(run);
    if (!meta?.items?.length) continue;
    await importRun(run, meta);
    await fs.writeFile(marker, new Date().toISOString());
    imported++;
  }
  return imported;
}

/**
 * Adds rows for a run. An item/platform pair that already exists keeps the
 * user's edits and status — only missing rows are added.
 */
export async function importRun(run: string, meta: RunMetadata): Promise<void> {
  await updatePosts((posts) => {
    const have = new Set(posts.map((p) => `${p.run}|${p.item}|${p.platform}`));
    let id = nextId(posts);
    const added: Post[] = [];
    for (const item of meta.items) {
      for (const row of rowsFor(run, item)) {
        if (have.has(`${run}|${row.item}|${row.platform}`)) continue;
        added.push({ id: id++, ...row });
      }
    }
    return [...posts, ...added];
  });
}

/** Overwrite the generated text of draft rows with a fresh metadata.json (after "Tạo lại metadata"). */
export async function refreshDrafts(run: string): Promise<void> {
  const meta = await readMetadata(run);
  if (!meta) return;
  const fresh = new Map<string, Omit<Post, "id">>();
  for (const item of meta.items) for (const row of rowsFor(run, item)) fresh.set(`${row.item}|${row.platform}`, row);
  await updatePosts((posts) =>
    posts.map((p) => {
      const f = p.run === run && p.status === "draft" ? fresh.get(`${p.item}|${p.platform}`) : undefined;
      return f ? { ...p, title: f.title, description: f.description, tags: f.tags } : p;
    }),
  );
  await importRun(run, meta);
}
