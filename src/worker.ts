// @ts-ignore OpenNext generates this module immediately before Wrangler bundles the wrapper.
import app from "../.open-next/worker.js";
import { runScheduledTasks } from "@/lib/bty/pushScheduledTasks.server";

type ExecutionContext = { waitUntil(promise: Promise<unknown>): void };

export default {
  fetch: app.fetch,
  scheduled(event: { cron: string }, env: Record<string, string | undefined>, ctx: ExecutionContext) {
    runScheduledTasks(event.cron, env, ctx);
  },
};
