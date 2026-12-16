import type { SupabaseClient } from "@supabase/supabase-js";
import type { PushDeliveryClaim, PushSendResult, PushTransport } from "@/domain/push/pushTypes";
import { getPushConfiguration, type PushEnv } from "./pushConfig.server";
import { preparePushTransport } from "./pushProviders.server";

const one = <T,>(data: unknown): T | null => (Array.isArray(data) ? data[0] : data) as T | null;

/** Aggregate receipts describe provider acceptance, never device delivery. No recipient identifiers leave this function. */
export async function dispatchPushNotifications(admin: SupabaseClient, options: { env?: PushEnv; limit?: number; fetch?: typeof fetch } = {}) {
  const result = { claimed: 0, accepted: 0, retry: 0, invalid: 0, permanent: 0, unknown: 0, skipped: 0 };
  const env = options.env ?? process.env;
  const config = getPushConfiguration(env);
  if (!config.enabled || (!config.nativeConfigured && !config.webConfigured)) return result;
  // Claim only transports with usable credentials. A missing APNs key must not spend retries
  // simply because Web Push is configured on the same Worker (or vice versa).
  const prepared = new Map<PushTransport, NonNullable<Awaited<ReturnType<typeof preparePushTransport>>>>();
  for (const transport of ["apns", "webpush"] as const) {
    if (transport === "apns" ? !config.nativeConfigured : !config.webConfigured) continue;
    let sender: Awaited<ReturnType<typeof preparePushTransport>> = null;
    try { sender = await preparePushTransport(transport, env, options.fetch); } catch { /* No claim before credential readiness. */ }
    if (sender) prepared.set(transport, sender);
  }
  if (prepared.size === 0) return result;
  const limit = Number.isInteger(options.limit) ? Math.max(1, Math.min(50, options.limit!)) : 25;
  const { data, error } = await admin.rpc("bty_claim_push_deliveries", { p_limit: limit, p_transports: [...prepared.keys()] });
  if (error || !Array.isArray(data)) return result;
  result.claimed = data.length;
  for (const claimed of data as PushDeliveryClaim[]) {
    const finish = async (outcome: PushSendResult) => {
      const { data: finished, error: finishError } = await admin.rpc("bty_finish_push_delivery", {
        p_delivery_id: claimed.delivery_id, p_claim_token: claimed.claim_token, p_outcome: outcome.outcome,
        p_retry_after_seconds: outcome.outcome === "retry" ? outcome.retryAfterSeconds : 0,
      });
      // Never call the provider again if the durable receipt could not be confirmed.
      if (finishError || one<{ result?: string }>(finished)?.result !== outcome.outcome) { result.unknown += 1; return; }
      if (outcome.outcome === "invalid_subscription") result.invalid += 1;
      else result[outcome.outcome] += 1;
    };
    const sender = prepared.get(claimed.transport);
    if (!sender) { await finish({ outcome: "retry", retryAfterSeconds: 300 }); continue; }
    const { data: started, error: startError } = await admin.rpc("bty_begin_push_send", { p_delivery_id: claimed.delivery_id, p_claim_token: claimed.claim_token });
    const current = one<PushDeliveryClaim & { result: string }>(started);
    if (startError || current?.result !== "sending") { result.skipped += 1; continue; }
    // The current binding and event were revalidated in the transaction immediately above.
    let outcome: PushSendResult;
    if (current.transport !== claimed.transport) outcome = { outcome: "permanent" };
    else {
      try { outcome = await sender.send(current); }
      catch { outcome = { outcome: "unknown" }; }
    }
    await finish(outcome);
  }
  return result;
}
