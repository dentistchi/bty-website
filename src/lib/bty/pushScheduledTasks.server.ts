import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { syncMicrosoftDirectoryAuthority } from "@/lib/bty/microsoft/directoryAuthority.server";
import { dispatchPushNotifications } from "@/lib/bty/push/pushDispatcher.server";

type Context = { waitUntil(promise: Promise<unknown>): void };

/** The frequent delivery tick must never turn the hourly directory sync into a minute job. */
export function runScheduledTasks(cron: string, env: Record<string, string | undefined>, ctx: Context): void {
  if (cron !== "0 * * * *" && cron !== "* * * * *") return;
  if (cron === "* * * * *" && env.BTY_PUSH_ENABLED !== "true") return;
  const admin = getSupabaseAdmin();
  if (!admin) {
    console.error("[scheduled-tasks] admin unavailable");
    return;
  }
  if (cron === "0 * * * *") {
    ctx.waitUntil(syncMicrosoftDirectoryAuthority(admin).then(result => {
      console.error("[microsoft-authority-sync] scheduled run", {
        ok: result.ok, total: result.total, activeMembers: result.activeMembers,
        managers: result.managers, indeterminate: result.indeterminate,
      });
    }).catch(() => { console.error("[microsoft-authority-sync] scheduled run failed"); }));
    return;
  }
  ctx.waitUntil(dispatchPushNotifications(admin, { env }).then(result => {
    console.info("[bty-push] scheduled run", result);
  }).catch(() => { console.error("[bty-push] scheduled run failed"); }));
}
