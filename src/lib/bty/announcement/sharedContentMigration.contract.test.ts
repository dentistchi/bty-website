import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const sql = readFileSync(join(process.cwd(), "supabase/migrations/20261215220000_bty_track_shared_content.sql"), "utf8");
const code = sql.replace(/--[^\n]*/g, "");
const signature = "uuid, text, jsonb, text, text[], text, text, text[], text";
const v3 = code.slice(code.indexOf("create or replace function public.bty_track_announcement_v3"), code.indexOf("create or replace function public.bty_post_announcement_thread_message"));

// Source-level shape checks complement sharedContentPostgres.pg.test.ts; they are not a runtime SQL proof.
describe("shared announcement content migration", () => {
  it("adds only an optional announcement snapshot and has no historical backfill", () => {
    expect(code).toMatch(/add column if not exists shared_source_text text/);
    expect(code).not.toMatch(/update public\.bty_action_captures|source_metadata|preview_text/);
    expect(code).not.toMatch(/delete from|drop (?:table|column|function)/i);
    expect(code.match(/update public\.bty_tracked_announcements/g)).toHaveLength(1);
    expect(code).toMatch(/if v_run\.already_existed is false then\s+update public\.bty_tracked_announcements/);
    expect(code).toContain("a.id = v_run.announcement_id and a.owner_user_id = p_owner_user_id");
  });

  it("checks dependency and preserves the v2 authority and transaction lock", () => {
    expect(code.indexOf("to_regprocedure('public.bty_track_announcement_v2")).toBeLessThan(code.indexOf("add column"));
    expect(code).toMatch(/select \* into v_run from public\.bty_track_announcement_v2\(\s+p_owner_user_id, p_actor_oid, p_source, p_host_framing, p_recipient_oids,\s+p_tracking_mode, p_service_url, p_preverified_unlinked_oids\s+\)/);
    expect(code).not.toMatch(/create or replace function public\.bty_track_announcement_v[12]\(/);
    expect(code).toMatch(/^\s*begin;/);
    expect(code).toMatch(/commit;\s*$/);
  });

  it("refuses oversized content before creation rather than truncating it", () => {
    expect(code).toContain("char_length(v_shared) > 16000");
    expect(code.indexOf("raise exception 'source_too_long'")).toBeLessThan(code.indexOf("select * into v_run"));
    expect(code).toContain("shared_source_text is null or char_length(btrim(shared_source_text)) between 1 and 16000");
    expect(code).not.toMatch(/\bleft\(|substring\(|substr\(/i);
  });

  it("uses one search-path-pinned server-only function without defaults or grants to clients", () => {
    expect(code).toMatch(/security definer\s+set search_path = pg_catalog/);
    expect(code).toContain(`revoke all on function public.bty_track_announcement_v3(${signature})\n  from public, anon, authenticated;`);
    expect(code).toContain(`grant execute on function public.bty_track_announcement_v3(${signature})\n  to service_role;`);
    expect(v3).not.toMatch(/\bdefault\b/);
    expect(code).not.toMatch(/create policy|grant[^;]*to (?:anon|authenticated|public)/i);
    expect(code.match(/create or replace function/g)).toHaveLength(3);
  });

  it("permits reapplication without adding duplicate columns or constraints", () => {
    expect(code).toContain("add column if not exists");
    expect(code).toMatch(/if not exists \(\s+select 1 from pg_constraint/);
    expect(code).toContain("conrelid = 'public.bty_tracked_announcements'::regclass");
    expect(code).toContain("conname = 'bty_tracked_ann_shared_source_text_length'");
  });

  it("keeps closed conversations read-only with an announcement lock after membership", () => {
    const post = code.slice(code.indexOf("create or replace function public.bty_post_announcement_thread_message"), code.indexOf("create or replace function public.bty_record_announcement_evidence"));
    expect(post.indexOf("from public.bty_resolve_announcement_thread_role")).toBeLessThan(post.indexOf("select a.owner_user_id, a.status"));
    expect(post).toContain("for share of a;");
    expect(post).toMatch(/if v_status = 'closed' then\s+return query select 'closed'::text/);
    expect(post.indexOf("if v_status = 'closed'")).toBeLessThan(post.indexOf("insert into public.bty_announcement_thread_messages"));
    expect(post).toContain("if v_role = 'RECIPIENT' then");
    expect(post).toContain("set handled_at = null, handled_by_user_id = null");
    expect(post).toContain("when unique_violation then");
    expect(post).toContain("m.client_message_id = v_key");
    expect(post).not.toMatch(/create or replace function public.bty_mark_announcement_thread_read/);
  });

  it("keeps written replies on Today and preserves explicit acknowledgment dismissal", () => {
    const evidence = code.slice(code.indexOf("create or replace function public.bty_record_announcement_evidence"));
    expect(evidence).toContain("if p_action='acknowledge' then\n   insert into public.bty_today_dismissals");
    expect(evidence).not.toContain("if p_action in ('acknowledge','respond')");
    expect(evidence).toContain("where id=r.id and response_submitted_at is null");
    expect(evidence).toContain("where announcement_id=p_announcement_id and user_id=p_actor_user_id");
    expect(evidence).toContain("for share;");
    expect(evidence).toContain("for update;");
    expect(evidence).toContain("if a.owner_user_id is null or a.status <> 'active'");
    expect(evidence).toContain("elsif p_action='respond' and a.tracking_mode='response'");
  });
});
