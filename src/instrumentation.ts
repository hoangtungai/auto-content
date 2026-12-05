/**
 * Runs once when the Next.js server boots. Starts the in-process publishing
 * scheduler (TikTok / Instagram have no server-side scheduling, so the app has
 * to publish them itself when their time comes — no crontab needed).
 *
 * The `NEXT_RUNTIME === "nodejs"` check must wrap the import directly: that is
 * what lets Next drop the Node-only code from the edge bundle.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.AUTOCONTENT_DISABLE_SCHEDULER !== "1") {
    const { startScheduler } = await import("./lib/publisher");
    startScheduler();
  }
}
