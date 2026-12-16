import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Pool } from "pg";
import { readFileSync } from "node:fs";
import { join } from "node:path";
const URL = process.env.BTY_TRACKING_PG_TEST_URL ?? "";
const SHARED = "20261215220000_bty_track_shared_content.sql";
const MIGRATIONS = join(process.cwd(), "supabase/migrations");
const read = (f: string) => readFileSync(join(MIGRATIONS, f), "utf8");
const CANONICAL = "uuid, uuid, text, text, text, text, text[]";
const BOOTSTRAP = `
do $$ begin
  if not exists (select 1 from pg_roles where rolname='anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists (select 1 from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;
create schema if not exists auth;
create table if not exists auth.users (id uuid primary key default gen_random_uuid(), banned_until timestamptz, deleted_at timestamptz);
create table if not exists auth.identities (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  provider text not null,
  identity_data jsonb not null default '{}'::jsonb
);
create table if not exists public.bty_action_captures (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  preview_text text,
  source_url text,
  source_type text, external_key text, source_metadata jsonb, status text, saved_at timestamptz,
  unique(user_id,source_type,external_key)
);
`;

/** History, then the production shape 20260912 expects, then everything applied since. */
const ADOPT_PRODUCTION_SHAPE = `
drop function if exists public.bty_track_announcement(uuid, uuid, text, text, text, text[], text);
create or replace function public.bty_track_announcement(
  p_owner_user_id uuid, p_source_capture_id uuid, p_host_framing text, p_tenant_id text,
  p_conversation_id text, p_service_url text, p_recipient_oids text[]
) returns table (announcement_id uuid, resolved_count integer, already_existed boolean)
language plpgsql security definer set search_path = pg_catalog, public
as $fn$ begin return query select null::uuid, 0, false; end; $fn$;
revoke all on function public.bty_track_announcement(${CANONICAL}) from public, anon, authenticated;
grant execute on function public.bty_track_announcement(${CANONICAL}) to service_role;
`;

const APPLIED = [
  BOOTSTRAP,
  `create table public.bty_teams_tenant_routes(tenant_id text primary key,service_url text);
   create table public.bty_organizations(id uuid primary key,status text not null check(status in ('active','inactive')));
   create table public.bty_org_memberships(user_id uuid references auth.users(id),organization_id uuid references public.bty_organizations(id),status text not null check(status in ('active','inactive')),is_primary boolean not null,unique(user_id,organization_id));
   create unique index active_primary_membership on public.bty_org_memberships(user_id) where status='active' and is_primary;`,
  read("20260829000000_bty_microsoft_identity_resolver_v1.sql"),
  read("20260902000000_bty_tracked_announcements_v1.sql"),
  read("20260906000000_bty_announcement_recipient_handled_v1.sql"),
  read("20260907000000_bty_announcement_service_url_v1.sql"),
  read("20260911000000_bty_bind_recipients_on_canonical_entry_v1.sql"),
  ADOPT_PRODUCTION_SHAPE,
  read("20260912000000_bty_announcement_thread_v1.sql"),
  read("20260913000000_bty_today_dismissal_v1.sql"),
  read("20260914000000_bty_identity_integrity_reconciliation_v1.sql"),
];

const MIGRATION = "20260927051100_announcement_tracking_modes_v1.sql";
const ALIGNMENT = "20260928000000_bty_track_collaboration_authority_alignment_v1.sql";
const FIRST_LOGIN_INVITES = "20261110191609_bty_track_first_login_invites.sql";

// Opt-in only: this creates and drops an isolated database on a loopback PostgreSQL server.
// It executes the real v2 dependency chain, not a stubbed authority function.
let root: Pool; let db: Pool; let databaseCreated = false;
const name = `track_shared_${process.pid}`;
beforeAll(async () => {
  if (!URL) return;
  const url = new globalThis.URL(URL);
  if (!["localhost", "127.0.0.1"].includes(url.hostname)) throw new Error("Local PostgreSQL only");
  root = new Pool({ connectionString: URL });
  await root.query(`create database ${name}`); databaseCreated = true;
  url.pathname = `/${name}`;
  db = new Pool({ connectionString: url.toString(), max: 8 });
  for (const sql of [...APPLIED,
    read("20260915000000_bty_host_track_history_retention_v1.sql"), read(MIGRATION),
    read(ALIGNMENT), read(FIRST_LOGIN_INVITES), read(SHARED), read(SHARED)]) await db.query(sql);
}, 60000);
afterAll(async () => {
  try { await db?.end(); if (databaseCreated) await root.query(`drop database ${name}`); }
  finally { await root?.end(); }
}, 60000);
async function seed() {
  const owner=(await db.query("insert into auth.users default values returning id")).rows[0].id;
  const user=(await db.query("insert into auth.users default values returning id")).rows[0].id;
  const oid=(await db.query("select gen_random_uuid() as id")).rows[0].id;
  const org=(await db.query("insert into public.bty_organizations values(gen_random_uuid(),'active') returning id")).rows[0].id;
  for (const [id,object] of [[owner,owner],[user,oid]]) {
    await db.query("insert into auth.identities(user_id,provider,identity_data) values($1,'azure',$2)",
      [id,JSON.stringify({custom_claims:{tid:owner,oid:object}})]);
    await db.query("insert into public.bty_org_memberships values($1,$2,'active',true)",[id,org]);
  }
  return {owner,user,oid,message:crypto.randomUUID()};
}
type Seed = Awaited<ReturnType<typeof seed>>;
function source(s:Seed) {return JSON.stringify({provider:"teams",tenant_id:s.owner,conversation_id:"shared-fixture",message_id:s.message});}
async function create(s:Seed,text:string|null,actor=s.owner) {
  return (await db.query("select * from public.bty_track_announcement_v3($1,$2,$3,'Please reply',$4,'response',null,$5,$6)",
    [s.owner,actor,source(s),[s.oid],[],text])).rows[0];
}
async function recipient(announcement:string) {
  return (await db.query("select id from public.bty_tracked_announcement_recipients where announcement_id=$1",[announcement])).rows[0].id;
}
async function post(id:string,user:string,text:string,key:string) {
  return (await db.query("select * from public.bty_post_announcement_thread_message($1,$2,$3,$4)",[id,user,text,key])).rows[0];
}

describe.runIf(!!URL)("shared content and closed conversations: native PostgreSQL", () => {
  it("freezes the complete selected text atomically and never replaces it on retry", async()=>{
    const s=await seed(); const text="Original content\n"+"x".repeat(8000);
    const first=await create(s,text); const repeated=await create(s,"replacement");
    expect(first.already_existed).toBe(false); expect(repeated.already_existed).toBe(true);
    expect(repeated.announcement_id).toBe(first.announcement_id);
    expect((await db.query("select shared_source_text from public.bty_tracked_announcements where id=$1",[first.announcement_id])).rows[0].shared_source_text).toBe(text);
  });
  it("does not backfill a Track made through the old writer",async()=>{
    const s=await seed();
    const original=(await db.query("select * from public.bty_track_announcement_v1($1,$2,$3,'Old notice',$4,'response',null)",[s.owner,s.owner,source(s),[s.oid]])).rows[0];
    const duplicate=await create(s,"newly shared content");
    expect(duplicate.announcement_id).toBe(original.announcement_id);
    expect(duplicate.already_existed).toBe(true);
    expect((await db.query("select shared_source_text from public.bty_tracked_announcements where id=$1",[original.announcement_id])).rows[0].shared_source_text).toBeNull();
  });
  it("rejects excessive source text and a forged actor without creating a Track",async()=>{
    const s=await seed(); const count=async()=>Number((await db.query("select count(*) n from public.bty_tracked_announcements where owner_user_id=$1",[s.owner])).rows[0].n);
    expect(await count()).toBe(0);
    await expect(create(s,"x".repeat(16001))).rejects.toThrow("source_too_long");
    await expect(create(s,"source",s.oid)).rejects.toThrow("invalid_actor");
    expect(await count()).toBe(0);
  });
  it("permits exactly 16000 characters and keeps NULL content optional",async()=>{
    const s=await seed();await create(s,"x".repeat(16000));
    const other=await seed();const a=await create(other,null);
    expect((await db.query("select shared_source_text from public.bty_tracked_announcements where id=$1",[a.announcement_id])).rows[0].shared_source_text).toBeNull();
  });
  it("keeps append-only replies and nonces, then refuses new messages after closure",async()=>{
    const s=await seed(); const a=await create(s,"shared"); const id=await recipient(a.announcement_id);
    expect((await post(id,s.user,"first","nonce")).result).toBe("posted");
    expect((await post(id,s.user,"changed retry","nonce")).result).toBe("duplicate");
    await db.query("update public.bty_tracked_announcements set status='closed',closed_at=clock_timestamp() where id=$1",[a.announcement_id]);
    expect((await post(id,s.owner,"host follow-up","host-key")).result).toBe("closed");
    expect((await post(id,s.user,"recipient follow-up","recipient-key")).result).toBe("closed");
    const rows=(await db.query("select body from public.bty_announcement_thread_messages where recipient_id=$1",[id])).rows;
    expect(rows).toEqual([{body:"first"}]);
    const stranger=(await seed()).user;
    expect((await post(id,stranger,"probe","stranger-key")).result).toBe("not_found");
  });
  it("keeps first written replies on Today without changing write-once response evidence",async()=>{
    const s=await seed(),a=await create(s,"shared");
    await db.query("select * from public.bty_record_announcement_evidence($1,$2,'respond','first answer')",[a.announcement_id,s.user]);
    const first=(await db.query("select response_text,response_submitted_at from public.bty_tracked_announcement_recipients where announcement_id=$1",[a.announcement_id])).rows[0];
    await db.query("select * from public.bty_record_announcement_evidence($1,$2,'respond','replacement')",[a.announcement_id,s.user]);
    const repeated=(await db.query("select response_text,response_submitted_at from public.bty_tracked_announcement_recipients where announcement_id=$1",[a.announcement_id])).rows[0];
    expect(repeated).toEqual(first);expect(first.response_text).toBe("first answer");expect(first.response_submitted_at).not.toBeNull();
    expect(Number((await db.query("select count(*) n from public.bty_today_dismissals where user_id=$1 and item_kind='track_recipient'",[s.user])).rows[0].n)).toBe(0);
  });
  it("retains acknowledgment auto-dismissal without duplicate dismissal rows",async()=>{
    const s=await seed();
    const a=(await db.query("select * from public.bty_track_announcement_v3($1,$2,$3,'Please acknowledge',$4,'acknowledgment',null,$5,'notice')",[s.owner,s.owner,source(s),[s.oid],[]])).rows[0];
    for(let i=0;i<2;i++)await db.query("select * from public.bty_record_announcement_evidence($1,$2,'acknowledge',null)",[a.announcement_id,s.user]);
    expect(Number((await db.query("select count(*) n from public.bty_today_dismissals where user_id=$1 and item_kind='track_recipient'",[s.user])).rows[0].n)).toBe(1);
  });
  it("grants only service_role execution and pins the function search path",async()=>{
    const sig="public.bty_track_announcement_v3(uuid,text,jsonb,text,text[],text,text,text[],text)";
    for(const role of ["anon","authenticated"]) expect((await db.query("select has_function_privilege($1,$2,'EXECUTE') as allowed",[role,sig])).rows[0].allowed).toBe(false);
    expect((await db.query("select has_function_privilege('service_role',$1,'EXECUTE') as allowed",[sig])).rows[0].allowed).toBe(true);
    const rows=(await db.query("select prosecdef,proconfig,exists(select 1 from aclexplode(coalesce(proacl,acldefault('f',proowner))) x where x.grantee=0 and x.privilege_type='EXECUTE') as public_execute from pg_proc where oid=$1::regprocedure",[sig])).rows;
    expect(rows[0]).toMatchObject({prosecdef:true,proconfig:["search_path=pg_catalog"],public_execute:false});
  });
});
