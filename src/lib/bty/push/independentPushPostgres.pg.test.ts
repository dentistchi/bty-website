import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { PushDeliveryClaim } from "@/domain/push/pushTypes";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Pool } from "pg";
import { readFileSync } from "node:fs";
import { join } from "node:path";
const URL = process.env.BTY_PUSH_PG_TEST_URL ?? "";
const SHARED = "20261215220000_bty_track_shared_content.sql";
const PUSH = "20261215230000_bty_independent_push.sql";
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
  source_type text, external_key text, source_metadata jsonb, status text default 'captured', saved_at timestamptz, captured_at timestamptz default clock_timestamp(),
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
  read("20260901000000_bty_action_capture_triage_v1.sql"),
  read("20260902000000_bty_tracked_announcements_v1.sql"),
  read("20260905000000_bty_action_capture_saved_at_v1.sql"),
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


// The server URL is opt-in and constrained to loopback. Each run gets a disposable database.
let root: Pool; let db: Pool; let databaseCreated = false;
const name = `independent_push_${process.pid}`;
const historicalUser=randomUUID(),historicalCapture=randomUUID();
beforeAll(async () => {
  if (!URL) return;
  const url = new globalThis.URL(URL);
  if (!["localhost", "127.0.0.1"].includes(url.hostname)) throw new Error("Local PostgreSQL only");
  root = new Pool({ connectionString: URL });
  await root.query(`create database ${name}`); databaseCreated = true;
  url.pathname = `/${name}`;
  db = new Pool({ connectionString: url.toString(), max: 8 });
  for (const sql of [...APPLIED,
    read("20260915000000_bty_host_track_history_retention_v1.sql"),
    read("20260916000000_bty_action_capture_saved_removed_v1.sql"), read(MIGRATION),
    read(ALIGNMENT), read(FIRST_LOGIN_INVITES), read(SHARED)]) await db.query(sql);
  await db.query('insert into auth.users(id) values($1)',[historicalUser]);
  await db.query("insert into public.bty_action_captures(id,user_id,status,saved_at,preview_text) values($1,$2,'captured',clock_timestamp()-interval '2 days','Historical saved item')",[historicalCapture,historicalUser]);
  await db.query(read(PUSH));await db.query(read(PUSH));
}, 60000);
afterAll(async () => {
  try { await db?.end(); if (databaseCreated) await root.query(`drop database ${name}`); }
  finally { await root?.end(); }
}, 60000);
const newUser=async()=>(await db.query('insert into auth.users default values returning id')).rows[0].id;
async function register(actor: string|null,installation=randomUUID(),token=randomUUID().replaceAll('-','').repeat(2),expected: string|null=null) {
 return (await db.query("select * from public.bty_register_push_subscription($1,$2,'apns',$3,'sandbox',null,null,null,'en',$4)",[actor,installation,token,expected])).rows[0];
}

async function seedTrack(mode: 'response'|'acknowledgment'='response') {
 const owner=await newUser(),user=await newUser(),oid=randomUUID(),org=randomUUID();
 await db.query("insert into public.bty_organizations values($1,'active')",[org]);
 for(const [id,object] of [[owner,owner],[user,oid]]) {
  await db.query("insert into auth.identities(user_id,provider,identity_data) values($1,'azure',$2)",[id,JSON.stringify({custom_claims:{tid:owner,oid:object}})]);
  await db.query("insert into public.bty_org_memberships values($1,$2,'active',true)",[id,org]);
 }
 const reg=await register(user);
 const source=JSON.stringify({provider:'teams',tenant_id:owner,conversation_id:'push-fixture',message_id:randomUUID()});
 const a=(await db.query("select * from public.bty_track_announcement_v3($1,$2,$3,'Please respond',$4,$5,null,$6,'Shared original')",[owner,owner,source,[oid],mode,[]])).rows[0];
 const recipient=(await db.query('select id from public.bty_tracked_announcement_recipients where announcement_id=$1',[a.announcement_id])).rows[0].id;
 return {owner,user,oid,mode,reg,announcement:a.announcement_id,recipient};
}
async function dueSaved() {
 const user=await newUser(),reg=await register(user);
 const c=(await db.query("insert into public.bty_action_captures(user_id,status,saved_at) values($1,'captured',clock_timestamp()) returning id",[user])).rows[0].id;
 await db.query("update public.bty_action_captures set saved_reminder_at=clock_timestamp()-interval '1 minute',saved_reminder_version=saved_reminder_version+1 where id=$1",[c]);
 return {user,reg,capture:c};
}
const claims=async()=>(await db.query('select * from public.bty_claim_push_deliveries(100)')).rows;
async function claimFor(subscription: string){const rows=await claims();const d=rows.find(x=>x.subscription_id===subscription);assert.ok(d,'expected due claim');return d;}
const begin=async(d: PushDeliveryClaim)=>(await db.query('select * from public.bty_begin_push_send($1,$2)',[d.delivery_id,d.claim_token])).rows[0];
const finish=async(d: PushDeliveryClaim,outcome: 'accepted'|'retry'|'invalid_subscription'|'permanent'|'unknown',seconds=60)=>(await db.query('select * from public.bty_finish_push_delivery($1,$2,$3,$4)',[d.delivery_id,d.claim_token,outcome,seconds])).rows[0].result;
const status=async(d: PushDeliveryClaim)=>(await db.query('select status from public.bty_push_deliveries where id=$1',[d.delivery_id])).rows[0].status;

describe.runIf(!!URL)("independent push: disposable native PostgreSQL",()=>{
it('existing saved rows are not silently scheduled or enqueued during migration/reapply',async()=>{
 const c=(await db.query('select saved_reminder_at,saved_reminder_version,preview_text from public.bty_action_captures where id=$1',[historicalCapture])).rows[0];
 assert.equal(c.saved_reminder_at,null);assert.equal(Number(c.saved_reminder_version),0);assert.equal(c.preview_text,'Historical saved item');
 assert.equal((await db.query('select count(*)::int n from public.bty_push_events where capture_id=$1',[historicalCapture])).rows[0].n,0);
});
it('invalid accounts and subscription payloads fail closed',async()=>{
 assert.equal((await register(null)).result,'invalid_actor');
 assert.equal((await register(await newUser(),randomUUID(),'invalid-token')).result,'invalid_subscription');
});
it('account switch replaces an installation binding',async()=>{
 const a=await newUser(),b=await newUser(),installation=randomUUID(),token='cd'.repeat(32);
 const first=await register(a,installation,token),second=await register(b,installation,token,first.binding_id);
 assert.equal(first.result,'registered');assert.equal(second.result,'registered');
 assert.ok(first.subscription_id);assert.ok(first.binding_id);assert.notEqual(second.binding_id,first.binding_id);
});

it('schema reapply keeps four RLS tables and client roles have no direct access',async()=>{
 const rows=(await db.query("select relname,relrowsecurity from pg_class where relnamespace='public'::regnamespace and relname in ('bty_push_preferences','bty_push_subscriptions','bty_push_events','bty_push_deliveries')")).rows;
 assert.equal(rows.length,4);assert.ok(rows.every(x=>x.relrowsecurity));
 for(const name of rows.map(x=>x.relname))for(const role of ['anon','authenticated'])assert.equal((await db.query("select has_table_privilege($1,$2,'SELECT,INSERT,UPDATE,DELETE') allowed",[role,'public.'+name])).rows[0].allowed,false);
});
it('new explicit Save schedules 24h later, Track-only capture schedules nothing',async()=>{
 const user=await newUser();const before=Date.now();
 const c=(await db.query("insert into public.bty_action_captures(user_id,status,saved_at) values($1,'captured',clock_timestamp()) returning id,saved_at,saved_reminder_at,saved_reminder_version",[user])).rows[0];
 assert.ok(new Date(c.saved_reminder_at).getTime()-before>=86399000);assert.equal(Number(c.saved_reminder_version),1);
 const e=(await db.query('select not_before,source_version from public.bty_push_events where capture_id=$1',[c.id])).rows;
 assert.equal(e.length,1);assert.equal(new Date(e[0].not_before).getTime(),new Date(c.saved_reminder_at).getTime());
 const track=(await db.query("insert into public.bty_action_captures(user_id,status,saved_at) values($1,'captured',null) returning id,saved_reminder_at",[user])).rows[0];
 assert.equal(track.saved_reminder_at,null);assert.equal((await db.query('select count(*)::int n from public.bty_push_events where capture_id=$1',[track.id])).rows[0].n,0);
});
it('saved schedule owner/time checks and cancellation preserve original saved_at',async()=>{
 const user=await newUser(),foreign=await newUser();const c=(await db.query("insert into public.bty_action_captures(user_id,status,saved_at) values($1,'captured',clock_timestamp()) returning id,saved_at",[user])).rows[0];
 const schedule=async(actor: string,time: string|null)=>(await db.query('select * from public.bty_schedule_saved_push_reminder($1,$2,$3)',[actor,c.id,time])).rows[0];
 assert.equal((await schedule(foreign,new Date(Date.now()+600000).toISOString())).result,'not_found');
 assert.equal((await schedule(user,new Date(Date.now()-60000).toISOString())).result,'invalid_time');
 assert.equal((await schedule(user,new Date(Date.now()+366*86400000).toISOString())).result,'invalid_time');
 assert.equal((await schedule(user,new Date(Date.now()+3600000).toISOString())).result,'scheduled');
 assert.equal((await schedule(user,null)).result,'cancelled');
 const after=(await db.query('select saved_at,saved_reminder_at from public.bty_action_captures where id=$1',[c.id])).rows[0];
 assert.equal(new Date(after.saved_at).getTime(),new Date(c.saved_at).getTime());assert.equal(after.saved_reminder_at,null);
 assert.equal((await db.query('select count(*)::int n from public.bty_push_events where capture_id=$1 and cancelled_at is null',[c.id])).rows[0].n,0);
});
it('remove cancels stale jobs and explicit re-Save creates a new due generation',async()=>{
 const f=await dueSaved(),d=await claimFor(f.reg.subscription_id);
 const saved=(await db.query('select saved_at from public.bty_action_captures where id=$1',[f.capture])).rows[0].saved_at;
 await db.query('update public.bty_action_captures set saved_removed_at=clock_timestamp() where id=$1',[f.capture]);assert.equal(await status(d),'cancelled');
 await db.query('update public.bty_action_captures set saved_removed_at=null where id=$1',[f.capture]);
 const row=(await db.query('select saved_at,saved_reminder_at,saved_reminder_version from public.bty_action_captures where id=$1',[f.capture])).rows[0];
 assert.equal(new Date(row.saved_at).getTime(),new Date(saved).getTime());assert.ok(new Date(row.saved_reminder_at).getTime()>Date.now()+86399000);
 assert.ok(Number(row.saved_reminder_version)>2);assert.ok(!(await claims()).some(x=>x.subscription_id===f.reg.subscription_id));
});
it('durable Track request identifies recipient and completion cancels unsent request',async()=>{
 const f=await seedTrack('acknowledgment'),d=await claimFor(f.reg.subscription_id);assert.equal(d.kind,'track_request');
 await db.query("select * from public.bty_record_announcement_evidence($1,$2,'acknowledge',null)",[f.announcement,f.user]);
 assert.equal((await begin(d)).result,'cancelled');
 const host=(await db.query("select user_id,role from public.bty_push_events where announcement_id=$1 and kind='track_response'",[f.announcement])).rows;
 assert.deepEqual(host,[{user_id:f.owner,role:'host'}]);
 await db.query("select * from public.bty_record_announcement_evidence($1,$2,'acknowledge',null)",[f.announcement,f.user]);
 assert.equal((await db.query("select count(*)::int n from public.bty_push_events where announcement_id=$1 and kind='track_response'",[f.announcement])).rows[0].n,1);
});
it('first response outbox is atomic with source evidence and retries deduplicate',async()=>{
 const f=await seedTrack();
 await db.query("create function public.fail_push_fixture() returns trigger language plpgsql as $$ begin raise exception 'fixture_enqueue_failure'; end $$; create trigger fail_push_fixture before insert on public.bty_push_events for each row execute function public.fail_push_fixture();");
 try {await assert.rejects(db.query("select * from public.bty_record_announcement_evidence($1,$2,'respond','Answer')",[f.announcement,f.user]),/fixture_enqueue_failure/);}finally{await db.query('drop trigger fail_push_fixture on public.bty_push_events; drop function public.fail_push_fixture();');}
 assert.equal((await db.query('select response_submitted_at from public.bty_tracked_announcement_recipients where id=$1',[f.recipient])).rows[0].response_submitted_at,null);
 assert.equal((await db.query("select count(*)::int n from public.bty_push_events where announcement_id=$1 and kind='track_response'",[f.announcement])).rows[0].n,0);
 for(let i=0;i<2;i++)await db.query("select * from public.bty_record_announcement_evidence($1,$2,'respond','Answer')",[f.announcement,f.user]);
 assert.equal((await db.query("select count(*)::int n from public.bty_push_events where announcement_id=$1 and kind='track_response'",[f.announcement])).rows[0].n,1);
});
it('thread replies target only the other party and a read cancels notification',async()=>{
 const f=await seedTrack();
 const m=(await db.query('select * from public.bty_post_announcement_thread_message($1,$2,$3,$4)',[f.recipient,f.owner,'Host reply',randomUUID()])).rows[0];
 const events=(await db.query("select user_id,thread_message_id,role from public.bty_push_events where announcement_id=$1 and kind='track_reply'",[f.announcement])).rows;
 assert.deepEqual(events,[{user_id:f.user,thread_message_id:m.message_id,role:'recipient'}]);
 await db.query('select * from public.bty_mark_announcement_thread_read($1,$2)',[f.recipient,f.user]);
 assert.ok((await db.query('select read_at from public.bty_push_events where thread_message_id=$1',[m.message_id])).rows[0].read_at);
});
it('claimed lease can be recovered; old claimant cannot begin or finish',async()=>{
 const f=await dueSaved(),d=await claimFor(f.reg.subscription_id);
 await db.query("update public.bty_push_deliveries set claim_until=clock_timestamp()-interval '1 second' where id=$1",[d.delivery_id]);
 const again=await claimFor(f.reg.subscription_id);assert.equal(again.delivery_id,d.delivery_id);assert.notEqual(again.claim_token,d.claim_token);
 assert.equal((await begin(d)).result,'stale');assert.equal(await finish(d,'accepted'),'stale');
 assert.equal((await begin(again)).result,'sending');assert.equal(await finish(again,'accepted'),'accepted');
 assert.equal(await status(again),'accepted');assert.ok(!(await claims()).some(x=>x.delivery_id===again.delivery_id));
});
it('a crash after sending starts becomes unknown and is never retried automatically',async()=>{
 const f=await dueSaved(),d=await claimFor(f.reg.subscription_id);assert.equal((await begin(d)).result,'sending');
 await db.query("update public.bty_push_deliveries set claim_until=clock_timestamp()-interval '1 second' where id=$1",[d.delivery_id]);
 assert.ok(!(await claims()).some(x=>x.delivery_id===d.delivery_id));assert.equal(await status(d),'unknown');
 assert.equal(await finish(d,'accepted'),'stale');
});
it('pre-send unavailable credentials can retry without crossing the send boundary',async()=>{
 const f=await dueSaved(),d=await claimFor(f.reg.subscription_id);assert.equal(await finish(d,'retry',60),'retry');
 const row=(await db.query('select attempt_count,sending_started_at,next_attempt_at from public.bty_push_deliveries where id=$1',[d.delivery_id])).rows[0];
 assert.equal(row.attempt_count,0);assert.equal(row.sending_started_at,null);assert.ok(new Date(row.next_attempt_at).getTime()>Date.now()+59000);
});
it('pre-send preference revocation blocks an already claimed delivery',async()=>{
 const f=await dueSaved(),d=await claimFor(f.reg.subscription_id);
 await db.query('select * from public.bty_set_push_preferences($1,false,true,true,true)',[f.user]);
 assert.ok(['stale','cancelled'].includes((await begin(d)).result));assert.equal(await status(d),'cancelled');
});
it('binding switch revokes old account claimed deliveries and stale logout cannot revoke the new account',async()=>{
 const f=await dueSaved(),d=await claimFor(f.reg.subscription_id);
 const old=(await db.query('select installation_id,apns_token from public.bty_push_subscriptions where id=$1',[f.reg.subscription_id])).rows[0];
 const other=await newUser(),switched=await register(other,old.installation_id,old.apns_token,f.reg.binding_id);
 assert.equal(switched.result,'registered');assert.notEqual(switched.binding_id,f.reg.binding_id);
 assert.ok(['stale','cancelled'].includes((await begin(d)).result));assert.equal(await status(d),'cancelled');
 assert.equal((await db.query('select * from public.bty_revoke_push_subscription($1,$2,$3)',[f.user,old.installation_id,f.reg.binding_id])).rows[0].result,'not_found');
 assert.equal((await db.query('select revoked_at from public.bty_push_subscriptions where id=$1',[switched.subscription_id])).rows[0].revoked_at,null);
});
it('notification lookup stays account-scoped and opening a notification never acknowledges a Track',async()=>{
 const f=await seedTrack(),event=(await db.query("select id from public.bty_push_events where user_id=$1 and kind='track_request'",[f.user])).rows[0].id;
 assert.equal((await db.query('select * from public.bty_get_push_notification($1,$2)',[f.owner,event])).rows[0].result,'not_found');
 assert.equal((await db.query('select * from public.bty_get_push_notification($1,$2)',[f.user,event])).rows[0].result,'found');
 assert.equal((await db.query('select * from public.bty_mark_push_notification_read($1,$2)',[f.user,event])).rows[0].result,'read');
 const evidence=(await db.query('select acknowledged_at,response_submitted_at,opened_at from public.bty_tracked_announcement_recipients where id=$1',[f.recipient])).rows[0];
 assert.deepEqual(evidence,{acknowledged_at:null,response_submitted_at:null,opened_at:null});
});

it('late registration cannot steal a newer account binding or replace its credentials',async()=>{
 const a=await newUser(),b=await newUser(),installation=randomUUID(),token=randomUUID().replaceAll('-','').repeat(2);
 const first=await register(a,installation,token);
 assert.equal((await register(b,installation,token)).result,'conflict');
 assert.equal((await register(b,installation,'de'.repeat(32),first.binding_id)).result,'conflict');
 const next=await register(b,installation,token,first.binding_id);assert.equal(next.result,'registered');
 assert.equal((await register(a,installation,token,first.binding_id)).result,'conflict');
 const row=(await db.query('select user_id,binding_id from public.bty_push_subscriptions where installation_id=$1',[installation])).rows[0];
 assert.equal(row.user_id,b);assert.equal(row.binding_id,next.binding_id);
});
it('a different account cannot mutate another installation webpush endpoint credentials',async()=>{
 const a=await newUser(),b=await newUser(),one=randomUUID(),two=randomUUID(),endpoint='https://fcm.googleapis.com/fcm/send/'+randomUUID();
 const call=async(user: string,installation: string,key: string)=>(await db.query("select * from public.bty_register_push_subscription($1,$2,'webpush',null,null,$3,$4,$5,'en',null)",[user,installation,endpoint,'A'.repeat(87),key])).rows[0];
 const first=await call(a,one,'B'.repeat(22));assert.equal(first.result,'registered');
 assert.equal((await call(b,two,'C'.repeat(22))).result,'conflict');
 const row=(await db.query('select user_id,auth,revoked_at from public.bty_push_subscriptions where id=$1',[first.subscription_id])).rows[0];
 assert.deepEqual(row,{user_id:a,auth:'B'.repeat(22),revoked_at:null});
});
it('only ready transports materialize or claim jobs; missing APNs credentials do not burn a budget',async()=>{
 const f=await dueSaved();
 for(const transports of [['webpush'],[],null])assert.ok(!(await db.query('select * from public.bty_claim_push_deliveries(100,$1)',[transports])).rows.some(x=>x.subscription_id===f.reg.subscription_id));
 assert.equal((await db.query('select count(*)::int n from public.bty_push_deliveries where subscription_id=$1',[f.reg.subscription_id])).rows[0].n,0);
 const d=(await db.query("select * from public.bty_claim_push_deliveries(100,array['apns'])")).rows.find(x=>x.subscription_id===f.reg.subscription_id);assert.ok(d);
 const row=(await db.query('select attempt_count,retry_count,status from public.bty_push_deliveries where id=$1',[d.delivery_id])).rows[0];
 assert.deepEqual(row,{attempt_count:0,retry_count:0,status:'claimed'});
});
it('accepted logical events are not resent when the same installation rotates credentials',async()=>{
 const f=await dueSaved(),d=await claimFor(f.reg.subscription_id);assert.equal((await begin(d)).result,'sending');assert.equal(await finish(d,'accepted'),'accepted');
 const old=(await db.query('select installation_id from public.bty_push_subscriptions where id=$1',[f.reg.subscription_id])).rows[0];
 const rotated=await register(f.user,old.installation_id,randomUUID().replaceAll('-','').repeat(2),f.reg.binding_id);assert.equal(rotated.result,'registered');assert.notEqual(rotated.binding_id,f.reg.binding_id);
 assert.ok(!(await claims()).some(x=>x.event_id===d.event_id));
 assert.equal((await db.query('select count(*)::int n from public.bty_push_deliveries where event_id=$1',[d.event_id])).rows[0].n,1);
});
it('definitive pre-send retry budget is bounded and never claims a permanent job again',async()=>{
 const f=await dueSaved();let d=await claimFor(f.reg.subscription_id);
 for(let i=1;i<=5;i++){
  assert.equal(await finish(d,'retry',30),i<5?'retry':'permanent');
  if(i<5){await db.query("update public.bty_push_deliveries set next_attempt_at=clock_timestamp()-interval '1 second' where id=$1",[d.delivery_id]);d=await claimFor(f.reg.subscription_id);}
 }
 const row=(await db.query('select retry_count,attempt_count,status from public.bty_push_deliveries where id=$1',[d.delivery_id])).rows[0];
 assert.deepEqual(row,{retry_count:5,attempt_count:0,status:'permanent'});assert.ok(!(await claims()).some(x=>x.delivery_id===d.delivery_id));
});
it('invalid provider subscription revokes only that current binding and stops its queued work',async()=>{
 const f=await dueSaved(),d=await claimFor(f.reg.subscription_id);assert.equal((await begin(d)).result,'sending');
 const c=(await db.query("insert into public.bty_action_captures(user_id,status,saved_at) values($1,'captured',clock_timestamp()) returning id",[f.user])).rows[0].id;
 await db.query("update public.bty_action_captures set saved_reminder_at=clock_timestamp()-interval '1 minute',saved_reminder_version=saved_reminder_version+1 where id=$1",[c]);
 const other=await claimFor(f.reg.subscription_id);assert.notEqual(other.delivery_id,d.delivery_id);
 assert.equal(await finish(d,'invalid_subscription'),'invalid_subscription');assert.equal(await status(d),'permanent');assert.equal(await status(other),'cancelled');
 assert.ok((await db.query('select revoked_at from public.bty_push_subscriptions where id=$1',[f.reg.subscription_id])).rows[0].revoked_at);
});
it('all push definer functions have pinned search paths and no public execution',async()=>{
 const rows=(await db.query("select proname,prosecdef,proconfig,exists(select 1 from aclexplode(coalesce(proacl,acldefault('f',proowner))) x where x.grantee=0 and x.privilege_type='EXECUTE') public_execute,has_function_privilege('anon',oid,'EXECUTE') anon_execute,has_function_privilege('authenticated',oid,'EXECUTE') authenticated_execute from pg_proc where pronamespace='public'::regnamespace and proname like 'bty_%push%'" )).rows;
 assert.ok(rows.length>=10);for(const row of rows){assert.equal(row.prosecdef,true,row.proname);assert.deepEqual(row.proconfig,['search_path=pg_catalog'],row.proname);assert.equal(row.public_execute,false,row.proname);assert.equal(row.anon_execute,false,row.proname);assert.equal(row.authenticated_execute,false,row.proname);}
});
it('explicit logout rotates the binding so late registration cannot reactivate it',async()=>{
 const user=await newUser(),installation=randomUUID(),token=randomUUID().replaceAll('-','').repeat(2),first=await register(user,installation,token);
 assert.equal((await db.query('select * from public.bty_revoke_push_subscription($1,$2,$3)',[user,installation,first.binding_id])).rows[0].result,'revoked');
 const revoked=(await db.query('select binding_id,revoked_at from public.bty_push_subscriptions where id=$1',[first.subscription_id])).rows[0];
 assert.notEqual(revoked.binding_id,first.binding_id);assert.ok(revoked.revoked_at);
 assert.equal((await register(user,installation,token,first.binding_id)).result,'conflict');
 const fresh=await register(user,installation,token);assert.equal(fresh.result,'registered');assert.notEqual(fresh.binding_id,first.binding_id);
});
it('provider-invalid feedback allows one-shot same-owner recovery with refreshed credentials',async()=>{
 const f=await dueSaved(),d=await claimFor(f.reg.subscription_id);assert.equal((await begin(d)).result,'sending');
 const old=(await db.query('select installation_id,apns_token from public.bty_push_subscriptions where id=$1',[f.reg.subscription_id])).rows[0];
 assert.equal(await finish(d,'invalid_subscription'),'invalid_subscription');
 const token=randomUUID().replaceAll('-','').repeat(2),recovered=await register(f.user,old.installation_id,token,f.reg.binding_id);
 assert.equal(recovered.result,'registered');assert.notEqual(recovered.binding_id,f.reg.binding_id);
 const after=(await db.query('select recoverable_binding_id,revoked_at from public.bty_push_subscriptions where id=$1',[recovered.subscription_id])).rows[0];
 assert.deepEqual(after,{recoverable_binding_id:null,revoked_at:null});
 assert.equal((await register(f.user,old.installation_id,old.apns_token,f.reg.binding_id)).result,'conflict');
 const fresh=await claimFor(recovered.subscription_id);assert.notEqual(fresh.delivery_id,d.delivery_id);assert.equal(fresh.binding_id,recovered.binding_id);
 assert.equal((await begin(fresh)).apns_token,token);assert.equal(await finish(fresh,'accepted'),'accepted');
});
it('provider invalidation followed by logout with the old cookie fences late recovery',async()=>{
 const f=await dueSaved(),d=await claimFor(f.reg.subscription_id);assert.equal((await begin(d)).result,'sending');
 const old=(await db.query('select installation_id,apns_token from public.bty_push_subscriptions where id=$1',[f.reg.subscription_id])).rows[0];
 await finish(d,'invalid_subscription');
 assert.equal((await db.query('select * from public.bty_revoke_push_subscription($1,$2,$3)',[f.user,old.installation_id,f.reg.binding_id])).rows[0].result,'revoked');
 const revoked=(await db.query('select recoverable_binding_id,binding_id,revoked_at from public.bty_push_subscriptions where id=$1',[f.reg.subscription_id])).rows[0];
 assert.equal(revoked.recoverable_binding_id,null);assert.notEqual(revoked.binding_id,f.reg.binding_id);assert.ok(revoked.revoked_at);
 assert.equal((await register(f.user,old.installation_id,old.apns_token,f.reg.binding_id)).result,'conflict');
});
it('a missing installation can register fresh despite an obsolete cookie binding',async()=>{
 const user=await newUser(),installation=randomUUID(),stale=randomUUID();
 const fresh=await register(user,installation,randomUUID().replaceAll('-','').repeat(2),stale);
 assert.equal(fresh.result,'registered');assert.notEqual(fresh.binding_id,stale);
});
it('provider feedback arriving after logout cannot restore recovery authority',async()=>{
 const f=await dueSaved(),d=await claimFor(f.reg.subscription_id);assert.equal((await begin(d)).result,'sending');
 const old=(await db.query('select installation_id,apns_token from public.bty_push_subscriptions where id=$1',[f.reg.subscription_id])).rows[0];
 assert.equal((await db.query('select * from public.bty_revoke_push_subscription($1,$2,$3)',[f.user,old.installation_id,f.reg.binding_id])).rows[0].result,'revoked');
 assert.equal(await finish(d,'invalid_subscription'),'invalid_subscription');
 const revoked=(await db.query('select recoverable_binding_id,revoked_at from public.bty_push_subscriptions where id=$1',[f.reg.subscription_id])).rows[0];
 assert.equal(revoked.recoverable_binding_id,null);assert.ok(revoked.revoked_at);
 assert.equal((await register(f.user,old.installation_id,old.apns_token,f.reg.binding_id)).result,'conflict');
});
it('another account cannot consume provider recovery from the previous owner',async()=>{
 const f=await dueSaved(),d=await claimFor(f.reg.subscription_id);assert.equal((await begin(d)).result,'sending');
 const old=(await db.query('select installation_id,apns_token from public.bty_push_subscriptions where id=$1',[f.reg.subscription_id])).rows[0];
 await finish(d,'invalid_subscription');
 assert.equal((await register(await newUser(),old.installation_id,old.apns_token,f.reg.binding_id)).result,'conflict');
 const pointer=(await db.query('select recoverable_binding_id,user_id from public.bty_push_subscriptions where id=$1',[f.reg.subscription_id])).rows[0];
 assert.equal(pointer.recoverable_binding_id,f.reg.binding_id);assert.equal(pointer.user_id,f.user);
 assert.equal((await register(f.user,old.installation_id,randomUUID().replaceAll('-','').repeat(2),f.reg.binding_id)).result,'registered');
});
it('fresh registration on another installation clears an old provider recovery pointer',async()=>{
 const f=await dueSaved(),d=await claimFor(f.reg.subscription_id);assert.equal((await begin(d)).result,'sending');
 const old=(await db.query('select installation_id,apns_token from public.bty_push_subscriptions where id=$1',[f.reg.subscription_id])).rows[0];
 await finish(d,'invalid_subscription');
 const replacement=await register(f.user,randomUUID(),old.apns_token);assert.equal(replacement.result,'registered');
 const obsolete=(await db.query('select recoverable_binding_id,revoked_at from public.bty_push_subscriptions where id=$1',[f.reg.subscription_id])).rows[0];
 assert.equal(obsolete.recoverable_binding_id,null);assert.ok(obsolete.revoked_at);
 assert.equal((await register(f.user,old.installation_id,randomUUID().replaceAll('-','').repeat(2),f.reg.binding_id)).result,'conflict');
});

it('WebPush410 refreshes endpoint and keys using the old cookie once and dispatches only the new credentials',async()=>{
 const user=await newUser(),installation=randomUUID(),oldEndpoint='https://fcm.googleapis.com/fcm/send/'+randomUUID(),newEndpoint='https://fcm.googleapis.com/fcm/send/'+randomUUID();
 const call=async(endpoint: string,p256dh: string,auth: string,expected: string|null)=>(await db.query("select * from public.bty_register_push_subscription($1,$2,'webpush',null,null,$3,$4,$5,'en',$6)",[user,installation,endpoint,p256dh,auth,expected])).rows[0];
 const first=await call(oldEndpoint,'A'.repeat(87),'B'.repeat(22),null);assert.equal(first.result,'registered');
 const capture=(await db.query("insert into public.bty_action_captures(user_id,status,saved_at) values($1,'captured',clock_timestamp()) returning id",[user])).rows[0].id;
 await db.query("update public.bty_action_captures set saved_reminder_at=clock_timestamp()-interval '1 minute',saved_reminder_version=saved_reminder_version+1 where id=$1",[capture]);
 const d=await claimFor(first.subscription_id);assert.equal(d.transport,'webpush');
 const sending=await begin(d);assert.equal(sending.result,'sending');assert.equal(sending.endpoint,oldEndpoint);assert.equal(sending.p256dh,'A'.repeat(87));assert.equal(sending.auth,'B'.repeat(22));
 assert.equal(await finish(d,'invalid_subscription'),'invalid_subscription');
 const recovered=await call(newEndpoint,'C'.repeat(87),'D'.repeat(22),first.binding_id);assert.equal(recovered.result,'registered');assert.notEqual(recovered.binding_id,first.binding_id);
 const next=await claimFor(recovered.subscription_id);assert.notEqual(next.delivery_id,d.delivery_id);assert.equal(next.binding_id,recovered.binding_id);
 const refreshed=await begin(next);assert.equal(refreshed.result,'sending');assert.equal(refreshed.endpoint,newEndpoint);assert.equal(refreshed.p256dh,'C'.repeat(87));assert.equal(refreshed.auth,'D'.repeat(22));assert.equal(refreshed.apns_token,null);
 assert.equal(await finish(next,'accepted'),'accepted');
 assert.equal((await call(oldEndpoint,'A'.repeat(87),'B'.repeat(22),first.binding_id)).result,'conflict');
 const winner=(await db.query('select endpoint,p256dh,auth,binding_id,recoverable_binding_id from public.bty_push_subscriptions where id=$1',[recovered.subscription_id])).rows[0];
 assert.deepEqual(winner,{endpoint:newEndpoint,p256dh:'C'.repeat(87),auth:'D'.repeat(22),binding_id:recovered.binding_id,recoverable_binding_id:null});
});

});
