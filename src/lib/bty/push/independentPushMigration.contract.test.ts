import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const sql=readFileSync(join(process.cwd(),"supabase/migrations/20261215230000_bty_independent_push.sql"),"utf8");
const code=sql.replace(/--[^\n]*/g,"");
function fn(name:string) {
  const start=code.indexOf(`create or replace function public.${name}(`);
  expect(start,`${name} must exist`).toBeGreaterThan(-1);
  const end=code.indexOf("end $$;",start);
  return code.slice(start,end+7);
}

// These inspect schema shape; independentPushPostgres.pg.test.ts and the isolated engine harness
// exercise behavior. A source assertion alone is not a delivery or PostgreSQL runtime proof.
describe("independent push migration contracts",()=>{
  it("creates an identifier-only durable outbox without changing existing content or task truth",()=>{
    const events=code.slice(code.indexOf("create table if not exists public.bty_push_events"),code.indexOf("create index if not exists bty_push_due_events"));
    for(const field of ["source_key","capture_id","announcement_id","recipient_id","thread_message_id","source_version","not_before","expires_at"])expect(events).toContain(field);
    for(const body of ["host_framing","response_text","preview_text","source_metadata","patient","text_content"])expect(events).not.toContain(body);
    expect(code).not.toMatch(/update public\.bty_action_captures\s+set\s+saved_at\s*=/i);
    expect(code).not.toMatch(/update public\.(?:training_progress|core_xp_ledger|bty_action_contracts)/i);
    expect(code).toMatch(/^\s*begin;/);expect(code).toMatch(/commit;\s*$/);
  });

  it("keeps all four new tables RLS-enabled and inaccessible to browser roles",()=>{
    for(const table of ["bty_push_preferences","bty_push_subscriptions","bty_push_events","bty_push_deliveries"]){
      expect(code).toContain(`create table if not exists public.${table}`);
      expect(code).toContain(`alter table public.${table} enable row level security;`);
    }
    expect(code).toMatch(/revoke all on public\.bty_push_preferences,[^;]+from public,anon,authenticated/);
    expect(code).not.toMatch(/create policy|grant[^;]+to\s+(?:anon|authenticated|public)\s*;/i);
  });

  it("uses installation bindings, explicit account-transfer compare-and-set, and stale logout protection",()=>{
    const register=fn("bty_register_push_subscription"),revoke=fn("bty_revoke_push_subscription");
    expect(register).toContain("p_expected_binding_id uuid default null");
    expect(register).toContain("s.binding_id is distinct from p_expected_binding_id");
    expect(register).toContain("'conflict'::text");
    expect(register.indexOf("'conflict'::text")).toBeLessThan(register.indexOf("update public.bty_push_subscriptions old"));
    expect(revoke).toContain("user_id=p_actor_user_id and installation_id=p_installation_id");
    expect(revoke).toContain("binding_id=p_binding_id or (revoked_at is not null and recoverable_binding_id=p_binding_id)");
    expect(register).toContain("pg_advisory_xact_lock");
  });

  it("rotates the binding on logout and invalid-provider revocation to fence late registrations",()=>{
    const revoke=fn("bty_revoke_push_subscription"),finish=fn("bty_finish_push_delivery");
    expect(revoke).toMatch(/set revoked_at=clock_timestamp\(\),binding_id=gen_random_uuid\(\)/);
    expect(finish).toMatch(/set revoked_at=clock_timestamp\(\),binding_id=gen_random_uuid\(\)/);
    expect(finish).toContain("where id=d.subscription_id and binding_id=d.binding_id");
  });

  it("limits provider-invalid recovery to one previous binding of the same revoked account",()=>{
    const register=fn("bty_register_push_subscription"),revoke=fn("bty_revoke_push_subscription"),finish=fn("bty_finish_push_delivery");
    expect(code).toContain("add column if not exists recoverable_binding_id uuid");
    expect(register).toContain("s.user_id=p_actor_user_id");
    expect(register).toContain("s.recoverable_binding_id=p_expected_binding_id");
    expect(register).toContain("revoked_at=null,recoverable_binding_id=null");
    expect(register).toContain("old.revoked_at is null or old.recoverable_binding_id is not null");
    expect(revoke).toContain("recoverable_binding_id=null");
    expect(finish).toContain("recoverable_binding_id=d.binding_id");
    expect(finish).toContain("where id=d.subscription_id and binding_id=d.binding_id and revoked_at is null");
  });

  it("schedules new saves24h later and enqueues changes inside source transactions",()=>{
    expect(fn("bty_saved_push_before")).toContain("clock_timestamp()+interval '24 hours'");
    expect(fn("bty_saved_push_after")).toContain("insert into public.bty_push_events");
    expect(fn("bty_track_push_recipient")).toContain("insert into public.bty_push_events");
    expect(fn("bty_track_push_reply")).toContain("insert into public.bty_push_events");
    expect(code).toContain("after insert or update on public.bty_action_captures");
    expect(code).toContain("after insert or update on public.bty_tracked_announcement_recipients");
    expect(code).toContain("after insert on public.bty_announcement_thread_messages");
    expect(code).not.toMatch(/insert into public\.bty_push_events[^;]*select[^;]*from public\.bty_action_captures/i);
  });

  it("makes the external-send boundary explicit and never automatically reclaims unknown outcomes",()=>{
    const claim=fn("bty_claim_push_deliveries"),begin=fn("bty_begin_push_send");
    expect(claim).toContain("set status='unknown'");
    expect(claim).toContain("where status='sending' and claim_until<clock_timestamp()");
    expect(claim).toContain("q.status='claimed' and q.claim_until<clock_timestamp()");
    expect(claim).toContain("for update of q skip locked");
    expect(claim).not.toMatch(/q\.status(?:\s+in\s*\([^)]*|'?\s*=\s*)[^;]*'unknown'/);
    expect(begin).toContain("d.claim_token is distinct from p_claim_token");
    expect(begin.indexOf("public.bty_push_subscription_allows")).toBeLessThan(begin.indexOf("set status='sending'"));
  });

  it("limits materialization and existing-job claims to ready transports without burning retries",()=>{
    const claim=fn("bty_claim_push_deliveries");
    expect(claim).toContain("p_transports text[] default array['apns','webpush']");
    expect(claim.match(/\.transport=any\(coalesce\(p_transports/g)).toHaveLength(2);
    expect(claim).toContain("q.retry_count<5");
    expect(claim).toContain("prior.status in ('accepted','sending','unknown')");
    expect(fn("bty_finish_push_delivery")).toContain("d.retry_count>=4");
  });

  it("revalidates source completion, current binding and preferences before sending",()=>{
    expect(code).toContain("e.user_id=s.user_id");
    expect(code).toContain("s.binding_id=p_binding_id and s.revoked_at is null and p.enabled");
    const source=fn("bty_push_event_is_live");
    expect(source).toContain("c.saved_reminder_version=e.source_version");
    expect(source).toContain("r.acknowledged_at is null");expect(source).toContain("r.response_submitted_at is null");
    expect(source).toContain("rd.reader_user_id=e.user_id");
    expect(source).toContain("a.status<>'active'");
  });

  it("keeps notification navigation account-scoped and never records task evidence",()=>{
    const read=fn("bty_get_push_notification"),mark=fn("bty_mark_push_notification_read");
    expect(read).toContain("id=p_event_id and user_id=p_actor_user_id");
    expect(mark).toContain("read_at=coalesce(read_at,clock_timestamp())");
    for(const forbidden of ["bty_record_announcement_evidence","acknowledged_at=","response_submitted_at="]){expect(read).not.toContain(forbidden);expect(mark).not.toContain(forbidden);}
  });

  it("pins definer search paths and grants service-only RPC execution",()=>{
    const functions=code.match(/security definer set search_path=pg_catalog/g)??[];
    expect(functions.length).toBeGreaterThanOrEqual(10);
    expect(code).not.toMatch(/security definer set search_path=pg_catalog,\s*public/);
    expect(code).toMatch(/revoke all on function[^;]+from public,anon,authenticated;/);
    expect(code).toMatch(/grant execute on function[^;]+to service_role;/);
  });
});
