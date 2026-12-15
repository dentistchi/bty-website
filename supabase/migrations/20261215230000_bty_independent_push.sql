-- Independent BTY push: source transactions enqueue identifiers, never message content.
-- No historical backfill. A scheduler claims this durable outbox; it is not a second task model.
begin;

alter table public.bty_action_captures
  add column if not exists saved_reminder_at timestamptz,
  add column if not exists saved_reminder_version bigint not null default 0;
grant select (saved_reminder_at, saved_reminder_version) on public.bty_action_captures to service_role;

create table if not exists public.bty_push_preferences (
  user_id uuid primary key references auth.users(id) on delete cascade,
  enabled boolean not null default true,
  saved boolean not null default true,
  requests boolean not null default true,
  replies boolean not null default true,
  locale text not null default 'en' check(locale in ('en','ko')),
  updated_at timestamptz not null default clock_timestamp()
);

create table if not exists public.bty_push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  installation_id uuid not null unique,
  binding_id uuid not null default gen_random_uuid(),
  recoverable_binding_id uuid,
  transport text not null check(transport in ('apns','webpush')),
  apns_token text,
  apns_environment text check(apns_environment in ('sandbox','production')),
  endpoint text,
  p256dh text,
  auth text,
  locale text not null default 'en' check(locale in ('en','ko')),
  revoked_at timestamptz,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  constraint bty_push_transport_fields check (
    (transport='apns' and apns_token is not null and apns_environment is not null
      and endpoint is null and p256dh is null and auth is null)
    or (transport='webpush' and endpoint is not null and p256dh is not null and auth is not null
      and apns_token is null and apns_environment is null)
  )
);
-- Kept additive when validating/reapplying an earlier prepared version of this migration.
alter table public.bty_push_subscriptions add column if not exists recoverable_binding_id uuid;
create unique index if not exists bty_push_active_web_endpoint on public.bty_push_subscriptions(endpoint)
  where revoked_at is null and transport='webpush';
create unique index if not exists bty_push_active_apns_token on public.bty_push_subscriptions(apns_environment,apns_token)
  where revoked_at is null and transport='apns';

create table if not exists public.bty_push_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check(kind in ('saved_reminder','track_request','track_response','track_reply')),
  source_key text not null check(char_length(source_key) between 1 and 200),
  capture_id uuid references public.bty_action_captures(id) on delete cascade,
  announcement_id uuid references public.bty_tracked_announcements(id) on delete cascade,
  recipient_id uuid references public.bty_tracked_announcement_recipients(id) on delete cascade,
  thread_message_id uuid references public.bty_announcement_thread_messages(id) on delete cascade,
  role text check(role in ('recipient','host')),
  source_version bigint,
  not_before timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null,
  read_at timestamptz,
  cancelled_at timestamptz,
  created_at timestamptz not null default clock_timestamp(),
  unique(user_id,kind,source_key),
  constraint bty_push_event_target check (
    (kind='saved_reminder' and capture_id is not null and announcement_id is null and role is null and source_version is not null)
    or (kind<>'saved_reminder' and capture_id is null and announcement_id is not null and recipient_id is not null and role is not null)
  ),
  check(expires_at>not_before)
);
create index if not exists bty_push_due_events on public.bty_push_events(not_before)
  where cancelled_at is null and read_at is null;

create table if not exists public.bty_push_deliveries (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.bty_push_events(id) on delete cascade,
  subscription_id uuid not null references public.bty_push_subscriptions(id) on delete cascade,
  binding_id uuid not null,
  status text not null default 'pending' check(status in ('pending','claimed','sending','accepted','retry','unknown','cancelled','permanent')),
  claim_token uuid,
  claim_until timestamptz,
  attempt_count integer not null default 0 check(attempt_count between 0 and 5),
  retry_count integer not null default 0 check(retry_count between 0 and 5),
  next_attempt_at timestamptz not null default clock_timestamp(),
  sending_started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz not null default clock_timestamp(),
  unique(event_id,subscription_id,binding_id)
);
create index if not exists bty_push_delivery_queue on public.bty_push_deliveries(next_attempt_at)
  where status in ('pending','retry','claimed');

alter table public.bty_push_preferences enable row level security;
alter table public.bty_push_subscriptions enable row level security;
alter table public.bty_push_events enable row level security;
alter table public.bty_push_deliveries enable row level security;
revoke all on public.bty_push_preferences,public.bty_push_subscriptions,public.bty_push_events,public.bty_push_deliveries from public,anon,authenticated;
grant select,insert,update,delete on public.bty_push_preferences,public.bty_push_subscriptions,public.bty_push_events,public.bty_push_deliveries to service_role;

create or replace function public.bty_push_event_is_live(p_event_id uuid)
returns boolean language plpgsql security definer set search_path=pg_catalog as $$
declare e record; r record; a record; c record;
begin
 select * into e from public.bty_push_events where id=p_event_id;
 if not found or e.cancelled_at is not null or e.read_at is not null
   or e.not_before>clock_timestamp() or e.expires_at<=clock_timestamp() then return false; end if;
 if not exists(select 1 from auth.users u where u.id=e.user_id and u.deleted_at is null
   and (u.banned_until is null or u.banned_until<=clock_timestamp())) then return false; end if;
 if e.kind='saved_reminder' then
   select * into c from public.bty_action_captures where id=e.capture_id and user_id=e.user_id;
   return found and c.status='captured' and c.saved_at is not null and c.saved_removed_at is null
     and c.saved_reminder_at is not null and c.saved_reminder_version=e.source_version;
 end if;
 select * into a from public.bty_tracked_announcements where id=e.announcement_id;
 if not found or a.status<>'active' or a.owner_user_id is null then return false; end if;
 select * into r from public.bty_tracked_announcement_recipients where id=e.recipient_id and announcement_id=a.id;
 if not found then return false; end if;
 if e.role='recipient' and r.user_id is distinct from e.user_id then return false; end if;
 if e.role='host' and a.owner_user_id is distinct from e.user_id then return false; end if;
 if e.kind='track_request' then
   return (a.tracking_mode='acknowledgment' and r.acknowledged_at is null)
     or (a.tracking_mode='response' and r.response_submitted_at is null)
     or (a.tracking_mode is null and r.response is null);
 end if;
 if e.kind='track_reply' then
   return exists(select 1 from public.bty_announcement_thread_messages m where m.id=e.thread_message_id and m.recipient_id=r.id)
     and not exists(select 1 from public.bty_announcement_thread_message_reads rd
       where rd.message_id=e.thread_message_id and rd.reader_user_id=e.user_id);
 end if;
 return e.kind='track_response' and (r.acknowledged_at is not null or r.response_submitted_at is not null);
end $$;

create or replace function public.bty_push_subscription_allows(p_subscription_id uuid,p_binding_id uuid,p_event_id uuid)
returns boolean language sql security definer set search_path=pg_catalog as $$
 select exists(select 1 from public.bty_push_subscriptions s
 join public.bty_push_events e on e.id=p_event_id and e.user_id=s.user_id
 join public.bty_push_preferences p on p.user_id=s.user_id
 where s.id=p_subscription_id and s.binding_id=p_binding_id and s.revoked_at is null and p.enabled
 and case e.kind when 'saved_reminder' then p.saved when 'track_request' then p.requests else p.replies end)
 and public.bty_push_event_is_live(p_event_id)
$$;

create or replace function public.bty_register_push_subscription(
 p_actor_user_id uuid,p_installation_id uuid,p_transport text,p_apns_token text,p_apns_environment text,
 p_endpoint text,p_p256dh text,p_auth text,p_locale text,p_expected_binding_id uuid default null
) returns table(result text,subscription_id uuid,binding_id uuid)
language plpgsql security definer set search_path=pg_catalog as $$
#variable_conflict use_column
declare s record; v_binding uuid; v_id uuid; v_same_credentials boolean; v_recovering boolean;
 v_locale text:=case when p_locale='ko' then 'ko' else 'en' end;
 v_token text:=lower(nullif(btrim(p_apns_token),'')); v_endpoint text:=nullif(btrim(p_endpoint),'');
begin
 if not exists(select 1 from auth.users u where u.id=p_actor_user_id and u.deleted_at is null
   and (u.banned_until is null or u.banned_until<=clock_timestamp())) then
   return query select 'invalid_actor'::text,null::uuid,null::uuid; return; end if;
 if p_installation_id is null or p_transport not in ('apns','webpush') or p_transport is null
 or (p_transport='apns' and (v_token is null or v_token!~'^[0-9a-f]+$' or length(v_token) not between 32 and 512 or length(v_token)%2<>0
   or p_apns_environment is null or p_apns_environment not in ('sandbox','production')
   or p_endpoint is not null or p_p256dh is not null or p_auth is not null))
 or (p_transport='webpush' and (v_endpoint is null or length(v_endpoint)>4096
   or v_endpoint!~*'^https://([a-z0-9-]+\.)+[a-z]{2,63}(:443)?/'
   or p_p256dh is null or p_p256dh!~'^[A-Za-z0-9_-]{87}$'
   or p_auth is null or p_auth!~'^[A-Za-z0-9_-]{22}$'
   or p_apns_token is not null or p_apns_environment is not null)) then
   return query select 'invalid_subscription'::text,null::uuid,null::uuid; return; end if;
 -- Installation and provider endpoint can move together. A short global registration lock
 -- avoids crossed transfers without holding any lock during external provider I/O.
 perform pg_advisory_xact_lock(hashtextextended('bty-push-subscription-register',0));
 select * into s from public.bty_push_subscriptions where installation_id=p_installation_id for update;
 v_same_credentials:=s.id is not null and s.transport=p_transport and s.apns_token is not distinct from v_token
   and s.apns_environment is not distinct from p_apns_environment and s.endpoint is not distinct from v_endpoint
   and s.p256dh is not distinct from p_p256dh and s.auth is not distinct from p_auth;
 -- Only a provider-invalidated binding is recoverable with its old browser cookie. Logout
 -- clears that one-shot pointer, so the same exception cannot undo an explicit revocation.
 v_recovering:=s.id is not null and s.revoked_at is not null and s.user_id=p_actor_user_id
   and p_expected_binding_id is not null and s.recoverable_binding_id=p_expected_binding_id;
 if (s.id is not null and p_expected_binding_id is not null and s.binding_id is distinct from p_expected_binding_id
     and v_recovering is not true)
   or (s.id is not null and s.revoked_at is null and
     ((s.user_id<>p_actor_user_id and not v_same_credentials)
       or ((s.user_id<>p_actor_user_id or not v_same_credentials) and p_expected_binding_id is null)))
   or exists(select 1 from public.bty_push_subscriptions other where other.installation_id<>p_installation_id
     and other.revoked_at is null and other.user_id<>p_actor_user_id
     and p_transport='webpush' and other.endpoint=v_endpoint
     and (other.p256dh is distinct from p_p256dh or other.auth is distinct from p_auth)) then
   return query select 'conflict'::text,null::uuid,null::uuid; return;
 end if;
 update public.bty_push_subscriptions old set revoked_at=clock_timestamp(),binding_id=gen_random_uuid(),
   recoverable_binding_id=null,updated_at=clock_timestamp()
 where old.installation_id<>p_installation_id and (old.revoked_at is null or old.recoverable_binding_id is not null)
 and ((p_transport='webpush' and old.endpoint=v_endpoint)
   or (p_transport='apns' and old.apns_token=v_token and old.apns_environment=p_apns_environment));
 v_binding:=case when s.id is not null and s.revoked_at is null and s.user_id=p_actor_user_id
   and s.transport=p_transport and s.apns_token is not distinct from v_token
   and s.apns_environment is not distinct from p_apns_environment and s.endpoint is not distinct from v_endpoint
   and s.p256dh is not distinct from p_p256dh and s.auth is not distinct from p_auth then s.binding_id else gen_random_uuid() end;
 insert into public.bty_push_subscriptions(user_id,installation_id,binding_id,transport,apns_token,apns_environment,endpoint,p256dh,auth,locale)
 values(p_actor_user_id,p_installation_id,v_binding,p_transport,v_token,p_apns_environment,v_endpoint,p_p256dh,p_auth,v_locale)
 on conflict(installation_id) do update set user_id=excluded.user_id,binding_id=excluded.binding_id,
   transport=excluded.transport,apns_token=excluded.apns_token,apns_environment=excluded.apns_environment,
   endpoint=excluded.endpoint,p256dh=excluded.p256dh,auth=excluded.auth,locale=excluded.locale,
   revoked_at=null,recoverable_binding_id=null,updated_at=clock_timestamp() returning id into v_id;
 update public.bty_push_deliveries d set status='cancelled',finished_at=clock_timestamp()
 where d.status in ('pending','claimed','retry') and exists(select 1 from public.bty_push_subscriptions x
   where x.id=d.subscription_id and (x.revoked_at is not null or x.binding_id<>d.binding_id));
 insert into public.bty_push_preferences(user_id,locale) values(p_actor_user_id,v_locale)
 on conflict(user_id) do update set locale=excluded.locale,updated_at=clock_timestamp();
 return query select 'registered'::text,v_id,v_binding;
end $$;

create or replace function public.bty_revoke_push_subscription(p_actor_user_id uuid,p_installation_id uuid,p_binding_id uuid)
returns table(result text) language plpgsql security definer set search_path=pg_catalog as $$
declare v_id uuid;
begin
 update public.bty_push_subscriptions set revoked_at=clock_timestamp(),binding_id=gen_random_uuid(),
   recoverable_binding_id=null,updated_at=clock_timestamp()
 where user_id=p_actor_user_id and installation_id=p_installation_id
   and (binding_id=p_binding_id or (revoked_at is not null and recoverable_binding_id=p_binding_id))
 returning id into v_id;
 if not found then return query select 'not_found'::text; return; end if;
 update public.bty_push_deliveries set status='cancelled',finished_at=clock_timestamp()
 where subscription_id=v_id and binding_id=p_binding_id and status in ('pending','claimed','retry');
 return query select 'revoked'::text;
end $$;

create or replace function public.bty_set_push_preferences(p_actor_user_id uuid,p_enabled boolean,p_saved boolean,p_requests boolean,p_replies boolean)
returns table(result text) language plpgsql security definer set search_path=pg_catalog as $$
begin
 if not exists(select 1 from auth.users where id=p_actor_user_id and deleted_at is null) then
   return query select 'invalid_actor'::text; return; end if;
 if p_enabled is null or p_saved is null or p_requests is null or p_replies is null then
   return query select 'invalid_preferences'::text; return; end if;
 insert into public.bty_push_preferences(user_id,enabled,saved,requests,replies)
 values(p_actor_user_id,p_enabled,p_saved,p_requests,p_replies)
 on conflict(user_id) do update set enabled=excluded.enabled,saved=excluded.saved,
   requests=excluded.requests,replies=excluded.replies,updated_at=clock_timestamp();
 update public.bty_push_deliveries d set status='cancelled',finished_at=clock_timestamp()
 from public.bty_push_events e where e.id=d.event_id and e.user_id=p_actor_user_id
 and d.status in ('pending','claimed','retry')
 and (not p_enabled or not(case e.kind when 'saved_reminder' then p_saved when 'track_request' then p_requests else p_replies end));
 return query select 'updated'::text;
end $$;

create or replace function public.bty_saved_push_before()
returns trigger language plpgsql security definer set search_path=pg_catalog as $$
declare v_active boolean; v_new_save boolean;
begin
 v_active:=new.status='captured' and new.saved_at is not null and new.saved_removed_at is null;
 v_new_save:=v_active and (tg_op='INSERT' or old.saved_at is null or old.saved_removed_at is not null
   or old.status<>'captured' or new.saved_at is distinct from old.saved_at);
 if v_new_save then
   new.saved_reminder_version:=coalesce(case when tg_op='UPDATE' then old.saved_reminder_version else 0 end,0)+1;
   new.saved_reminder_at:=clock_timestamp()+interval '24 hours';
 elsif not v_active and (new.saved_reminder_at is not null or (tg_op='UPDATE' and old.saved_reminder_at is not null)) then
   new.saved_reminder_at:=null;
   new.saved_reminder_version:=coalesce(case when tg_op='UPDATE' then old.saved_reminder_version else 0 end,0)+1;
 end if;
 return new;
end $$;

create or replace function public.bty_saved_push_after()
returns trigger language plpgsql security definer set search_path=pg_catalog as $$
begin
 if tg_op='UPDATE' and new.saved_reminder_version=old.saved_reminder_version
   and new.saved_reminder_at is not distinct from old.saved_reminder_at
   and new.status=old.status and new.saved_removed_at is not distinct from old.saved_removed_at then return new; end if;
 update public.bty_push_events set cancelled_at=clock_timestamp()
 where capture_id=new.id and kind='saved_reminder' and cancelled_at is null
   and (new.saved_reminder_at is null or source_version<>new.saved_reminder_version);
 update public.bty_push_deliveries d set status='cancelled',finished_at=clock_timestamp()
 from public.bty_push_events e where e.id=d.event_id and e.capture_id=new.id
   and e.cancelled_at is not null and d.status in ('pending','claimed','retry');
 if new.status='captured' and new.saved_at is not null and new.saved_removed_at is null and new.saved_reminder_at is not null then
   insert into public.bty_push_events(user_id,kind,source_key,capture_id,source_version,not_before,expires_at)
   values(new.user_id,'saved_reminder',new.id::text||':'||new.saved_reminder_version::text,new.id,
     new.saved_reminder_version,new.saved_reminder_at,new.saved_reminder_at+interval '24 hours')
   on conflict(user_id,kind,source_key) do nothing;
 end if;
 return new;
end $$;
drop trigger if exists bty_saved_push_before on public.bty_action_captures;
create trigger bty_saved_push_before before insert or update on public.bty_action_captures for each row execute function public.bty_saved_push_before();
drop trigger if exists bty_saved_push_after on public.bty_action_captures;
create trigger bty_saved_push_after after insert or update on public.bty_action_captures for each row execute function public.bty_saved_push_after();

create or replace function public.bty_schedule_saved_push_reminder(p_actor_user_id uuid,p_capture_id uuid,p_remind_at timestamptz)
returns table(result text,remind_at timestamptz) language plpgsql security definer set search_path=pg_catalog as $$
declare c record;
begin
 select * into c from public.bty_action_captures where id=p_capture_id and user_id=p_actor_user_id
   and status='captured' and saved_at is not null and saved_removed_at is null for update;
 if not found then return query select 'not_found'::text,null::timestamptz; return; end if;
 if p_remind_at is not null and (p_remind_at<=clock_timestamp() or p_remind_at>clock_timestamp()+interval '365 days') then
   return query select 'invalid_time'::text,c.saved_reminder_at::timestamptz; return; end if;
 update public.bty_action_captures set saved_reminder_at=p_remind_at,saved_reminder_version=saved_reminder_version+1 where id=c.id;
 return query select case when p_remind_at is null then 'cancelled' else 'scheduled' end,p_remind_at;
end $$;

create or replace function public.bty_track_push_recipient()
returns trigger language plpgsql security definer set search_path=pg_catalog as $$
declare a record; v_complete boolean; v_old_complete boolean:=false;
begin
 select * into a from public.bty_tracked_announcements where id=new.announcement_id;
 if not found then return new; end if;
 v_complete:=case a.tracking_mode when 'acknowledgment' then new.acknowledged_at is not null
   when 'response' then new.response_submitted_at is not null else new.response is not null end;
 if tg_op='UPDATE' then v_old_complete:=case a.tracking_mode when 'acknowledgment' then old.acknowledged_at is not null
   when 'response' then old.response_submitted_at is not null else old.response is not null end; end if;
 if new.user_id is not null and a.status='active' and a.owner_user_id is not null and not v_complete
   and (tg_op='INSERT' or old.user_id is distinct from new.user_id) then
   insert into public.bty_push_events(user_id,kind,source_key,announcement_id,recipient_id,role,expires_at)
   values(new.user_id,'track_request',new.id::text,new.announcement_id,new.id,'recipient',clock_timestamp()+interval '7 days')
   on conflict(user_id,kind,source_key) do nothing;
 end if;
 if v_complete then
   update public.bty_push_events set cancelled_at=clock_timestamp()
   where recipient_id=new.id and kind='track_request' and cancelled_at is null;
 end if;
 if v_complete and not v_old_complete and a.owner_user_id is not null and a.status='active' and a.tracking_mode is not null then
   insert into public.bty_push_events(user_id,kind,source_key,announcement_id,recipient_id,role,expires_at)
   values(a.owner_user_id,'track_response',new.id::text,new.announcement_id,new.id,'host',clock_timestamp()+interval '7 days')
   on conflict(user_id,kind,source_key) do nothing;
 end if;
 return new;
end $$;
drop trigger if exists bty_track_push_recipient on public.bty_tracked_announcement_recipients;
create trigger bty_track_push_recipient after insert or update on public.bty_tracked_announcement_recipients for each row execute function public.bty_track_push_recipient();

create or replace function public.bty_track_push_reply()
returns trigger language plpgsql security definer set search_path=pg_catalog as $$
declare r record; a record; v_user uuid; v_role text;
begin
 select * into r from public.bty_tracked_announcement_recipients where id=new.recipient_id;
 select * into a from public.bty_tracked_announcements where id=r.announcement_id;
 if a.id is null or a.status<>'active' or a.owner_user_id is null then return new; end if;
 -- The historical QUESTION bridge already represents the initial response, not a new follow-up.
 if new.author_role='RECIPIENT' and new.client_message_id is null and new.created_at=r.responded_at
   and new.body is not distinct from r.question_text then return new; end if;
 v_user:=case new.author_role when 'HOST' then r.user_id else a.owner_user_id end;
 v_role:=case new.author_role when 'HOST' then 'recipient' else 'host' end;
 if v_user is null or v_user=new.author_user_id then return new; end if;
 insert into public.bty_push_events(user_id,kind,source_key,announcement_id,recipient_id,thread_message_id,role,expires_at)
 values(v_user,'track_reply',new.id::text,a.id,r.id,new.id,v_role,clock_timestamp()+interval '7 days')
 on conflict(user_id,kind,source_key) do nothing;
 return new;
end $$;
drop trigger if exists bty_track_push_reply on public.bty_announcement_thread_messages;
create trigger bty_track_push_reply after insert on public.bty_announcement_thread_messages for each row execute function public.bty_track_push_reply();

create or replace function public.bty_track_push_read()
returns trigger language plpgsql security definer set search_path=pg_catalog as $$
begin
 update public.bty_push_events set read_at=coalesce(read_at,clock_timestamp())
 where user_id=new.reader_user_id and thread_message_id=new.message_id;
 return new;
end $$;
drop trigger if exists bty_track_push_read on public.bty_announcement_thread_message_reads;
create trigger bty_track_push_read after insert on public.bty_announcement_thread_message_reads for each row execute function public.bty_track_push_read();

create or replace function public.bty_track_push_closed()
returns trigger language plpgsql security definer set search_path=pg_catalog as $$
begin
 if new.status='closed' or new.owner_user_id is null then
   update public.bty_push_events set cancelled_at=clock_timestamp() where announcement_id=new.id and cancelled_at is null;
   update public.bty_push_deliveries d set status='cancelled',finished_at=clock_timestamp()
   from public.bty_push_events e where e.id=d.event_id and e.announcement_id=new.id and d.status in ('pending','claimed','retry');
 end if;
 return new;
end $$;
drop trigger if exists bty_track_push_closed on public.bty_tracked_announcements;
create trigger bty_track_push_closed after update of status,owner_user_id on public.bty_tracked_announcements for each row execute function public.bty_track_push_closed();

create or replace function public.bty_claim_push_deliveries(p_limit integer,p_transports text[] default array['apns','webpush']::text[])
returns table(delivery_id uuid,event_id uuid,subscription_id uuid,binding_id uuid,claim_token uuid,
 transport text,locale text,kind text,expires_at timestamptz,apns_token text,apns_environment text,endpoint text,p256dh text,auth text)
language plpgsql security definer set search_path=pg_catalog as $$
#variable_conflict use_column
declare d record; v_token uuid; v_limit integer:=least(greatest(coalesce(p_limit,20),1),100); v_count integer:=0;
begin
 -- A crash after the external-send boundary is an unknown outcome, never permission to resend.
 update public.bty_push_deliveries set status='unknown',finished_at=clock_timestamp()
 where status='sending' and claim_until<clock_timestamp();
 insert into public.bty_push_deliveries(event_id,subscription_id,binding_id)
 select e.id,s.id,s.binding_id from public.bty_push_events e
 join public.bty_push_subscriptions s on s.user_id=e.user_id and s.revoked_at is null
 and s.transport=any(coalesce(p_transports,'{}'::text[]))
 where e.not_before<=clock_timestamp() and e.expires_at>clock_timestamp() and e.cancelled_at is null and e.read_at is null
 and public.bty_push_subscription_allows(s.id,s.binding_id,e.id)
 and not exists(select 1 from public.bty_push_deliveries prior where prior.event_id=e.id and prior.subscription_id=s.id
   and (prior.binding_id=s.binding_id or prior.status in ('accepted','sending','unknown')))
 limit v_limit*5
 on conflict(event_id,subscription_id,binding_id) do nothing;
 for d in select q.* from public.bty_push_deliveries q join public.bty_push_events e on e.id=q.event_id
   join public.bty_push_subscriptions ready on ready.id=q.subscription_id
   where q.attempt_count<5 and q.retry_count<5 and e.not_before<=clock_timestamp()
   and ready.transport=any(coalesce(p_transports,'{}'::text[]))
   and ((q.status in ('pending','retry') and q.next_attempt_at<=clock_timestamp()) or (q.status='claimed' and q.claim_until<clock_timestamp()))
   order by q.next_attempt_at,q.id for update of q skip locked limit v_limit
 loop
   if public.bty_push_subscription_allows(d.subscription_id,d.binding_id,d.event_id) is not true then
     update public.bty_push_deliveries set status='cancelled',finished_at=clock_timestamp() where id=d.id;
     continue;
   end if;
   v_token:=gen_random_uuid();
   update public.bty_push_deliveries set status='claimed',claim_token=v_token,claim_until=clock_timestamp()+interval '2 minutes' where id=d.id;
   return query select d.id,e.id,s.id,s.binding_id,v_token,s.transport,s.locale,e.kind,e.expires_at,
     s.apns_token,s.apns_environment,s.endpoint,s.p256dh,s.auth
   from public.bty_push_events e join public.bty_push_subscriptions s on s.id=d.subscription_id
   where e.id=d.event_id and s.binding_id=d.binding_id and s.user_id=e.user_id and s.revoked_at is null;
   v_count:=v_count+1;
   exit when v_count>=v_limit;
 end loop;
end $$;

create or replace function public.bty_begin_push_send(p_delivery_id uuid,p_claim_token uuid)
returns table(result text,delivery_id uuid,event_id uuid,subscription_id uuid,binding_id uuid,claim_token uuid,
 transport text,locale text,kind text,expires_at timestamptz,apns_token text,apns_environment text,endpoint text,p256dh text,auth text)
language plpgsql security definer set search_path=pg_catalog as $$
#variable_conflict use_column
declare d record;
begin
 -- Registration/revocation take subscription before delivery locks. Keep that same order,
 -- and freeze provider credentials for the complete validation-to-sending transition.
 select * into d from public.bty_push_deliveries where id=p_delivery_id;
 if found then perform 1 from public.bty_push_subscriptions where id=d.subscription_id for share; end if;
 select * into d from public.bty_push_deliveries where id=p_delivery_id for update;
 if not found or p_claim_token is null or d.status<>'claimed' or d.claim_token is distinct from p_claim_token
   or d.claim_until is null or d.claim_until<=clock_timestamp() then
   return query select 'stale'::text,null::uuid,null::uuid,null::uuid,null::uuid,null::uuid,
     null::text,null::text,null::text,null::timestamptz,null::text,null::text,null::text,null::text,null::text; return;
 end if;
 if public.bty_push_subscription_allows(d.subscription_id,d.binding_id,d.event_id) is not true then
   update public.bty_push_deliveries set status='cancelled',finished_at=clock_timestamp() where id=d.id;
   return query select 'cancelled'::text,null::uuid,null::uuid,null::uuid,null::uuid,null::uuid,
     null::text,null::text,null::text,null::timestamptz,null::text,null::text,null::text,null::text,null::text; return;
 end if;
 update public.bty_push_deliveries set status='sending',attempt_count=attempt_count+1,
   sending_started_at=clock_timestamp(),claim_until=clock_timestamp()+interval '2 minutes' where id=d.id;
 return query select 'sending'::text,d.id,e.id,s.id,s.binding_id,d.claim_token,s.transport,s.locale,e.kind,e.expires_at,
   s.apns_token,s.apns_environment,s.endpoint,s.p256dh,s.auth
 from public.bty_push_events e join public.bty_push_subscriptions s on s.id=d.subscription_id
 where e.id=d.event_id and s.binding_id=d.binding_id and s.user_id=e.user_id and s.revoked_at is null;
end $$;

create or replace function public.bty_finish_push_delivery(p_delivery_id uuid,p_claim_token uuid,p_outcome text,p_retry_after_seconds integer)
returns table(result text) language plpgsql security definer set search_path=pg_catalog as $$
declare d record; v_status text; v_seconds integer;
begin
 select * into d from public.bty_push_deliveries where id=p_delivery_id;
 if found then perform 1 from public.bty_push_subscriptions where id=d.subscription_id for update; end if;
 select * into d from public.bty_push_deliveries where id=p_delivery_id for update;
 if not found or p_claim_token is null or d.claim_token is distinct from p_claim_token or d.status not in ('claimed','sending') then
   return query select 'stale'::text; return; end if;
 if p_outcome is null or p_outcome not in ('accepted','retry','invalid_subscription','permanent','unknown') then
   return query select 'stale'::text; return; end if;
 if d.status='claimed' and p_outcome not in ('retry','permanent') then
   return query select 'stale'::text; return; end if;
 -- Only a definitive provider rejection (or pre-send unavailable configuration) may request retry.
 v_status:=case p_outcome when 'invalid_subscription' then 'permanent' else p_outcome end;
 if p_outcome='retry' and (d.attempt_count>=5 or d.retry_count>=4) then v_status:='permanent'; end if;
 v_seconds:=least(greatest(coalesce(p_retry_after_seconds,60),30),86400);
 if v_status='retry' then v_seconds:=greatest(v_seconds,least(3600,30*(2^greatest(d.attempt_count-1,0))::integer)); end if;
 update public.bty_push_deliveries set status=v_status,
   next_attempt_at=case when v_status='retry' then clock_timestamp()+make_interval(secs=>v_seconds) else next_attempt_at end,
   retry_count=case when p_outcome='retry' then retry_count+1 else retry_count end,
   claim_until=null,finished_at=case when v_status='retry' then null else clock_timestamp() end where id=d.id;
 if p_outcome='invalid_subscription' then
   update public.bty_push_subscriptions set revoked_at=clock_timestamp(),binding_id=gen_random_uuid(),
     recoverable_binding_id=d.binding_id,updated_at=clock_timestamp()
   where id=d.subscription_id and binding_id=d.binding_id and revoked_at is null;
   update public.bty_push_deliveries set status='cancelled',finished_at=clock_timestamp()
   where subscription_id=d.subscription_id and binding_id=d.binding_id and id<>d.id and status in ('pending','claimed','retry');
 end if;
 return query select case when p_outcome='invalid_subscription' then 'invalid_subscription' else v_status end;
end $$;

create or replace function public.bty_get_push_notification(p_actor_user_id uuid,p_event_id uuid)
returns table(result text,kind text,capture_id uuid,announcement_id uuid,role text,locale text)
language plpgsql security definer set search_path=pg_catalog as $$
#variable_conflict use_column
declare e record; v_locale text;
begin
 select * into e from public.bty_push_events where id=p_event_id and user_id=p_actor_user_id;
 if not found then return query select 'not_found'::text,null::text,null::uuid,null::uuid,null::text,null::text; return; end if;
 if e.kind='saved_reminder' then
   if not exists(select 1 from public.bty_action_captures c where c.id=e.capture_id and c.user_id=p_actor_user_id
     and c.status='captured' and c.saved_at is not null and c.saved_removed_at is null) then
     return query select 'not_found'::text,null::text,null::uuid,null::uuid,null::text,null::text; return; end if;
 elsif not exists(select 1 from public.bty_tracked_announcements a join public.bty_tracked_announcement_recipients r on r.announcement_id=a.id
   where a.id=e.announcement_id and r.id=e.recipient_id
   and ((e.role='host' and a.owner_user_id=p_actor_user_id) or (e.role='recipient' and r.user_id=p_actor_user_id))) then
   return query select 'not_found'::text,null::text,null::uuid,null::uuid,null::text,null::text; return;
 end if;
 select p.locale into v_locale from public.bty_push_preferences p where p.user_id=p_actor_user_id;
 return query select 'found'::text,e.kind,e.capture_id,e.announcement_id,e.role,coalesce(v_locale,'en');
end $$;

create or replace function public.bty_mark_push_notification_read(p_actor_user_id uuid,p_event_id uuid)
returns table(result text) language plpgsql security definer set search_path=pg_catalog as $$
begin
 if not exists(select 1 from public.bty_get_push_notification(p_actor_user_id,p_event_id) n where n.result='found') then
   return query select 'not_found'::text; return; end if;
 update public.bty_push_events set read_at=coalesce(read_at,clock_timestamp()) where id=p_event_id and user_id=p_actor_user_id;
 update public.bty_push_deliveries set status='cancelled',finished_at=clock_timestamp()
 where event_id=p_event_id and status in ('pending','claimed','retry');
 return query select 'read'::text;
end $$;

-- Only server-derived actors may call these service RPCs. Browser roles have no table policies.
revoke all on function public.bty_push_event_is_live(uuid),public.bty_push_subscription_allows(uuid,uuid,uuid),
 public.bty_register_push_subscription(uuid,uuid,text,text,text,text,text,text,text,uuid),
 public.bty_revoke_push_subscription(uuid,uuid,uuid),public.bty_set_push_preferences(uuid,boolean,boolean,boolean,boolean),
 public.bty_schedule_saved_push_reminder(uuid,uuid,timestamptz),public.bty_claim_push_deliveries(integer,text[]),
 public.bty_begin_push_send(uuid,uuid),public.bty_finish_push_delivery(uuid,uuid,text,integer),
 public.bty_get_push_notification(uuid,uuid),public.bty_mark_push_notification_read(uuid,uuid),
 public.bty_saved_push_before(),public.bty_saved_push_after(),public.bty_track_push_recipient(),
 public.bty_track_push_reply(),public.bty_track_push_read(),public.bty_track_push_closed()
 from public,anon,authenticated;
grant execute on function public.bty_register_push_subscription(uuid,uuid,text,text,text,text,text,text,text,uuid),
 public.bty_revoke_push_subscription(uuid,uuid,uuid),public.bty_set_push_preferences(uuid,boolean,boolean,boolean,boolean),
 public.bty_schedule_saved_push_reminder(uuid,uuid,timestamptz),public.bty_claim_push_deliveries(integer,text[]),
 public.bty_begin_push_send(uuid,uuid),public.bty_finish_push_delivery(uuid,uuid,text,integer),
 public.bty_get_push_notification(uuid,uuid),public.bty_mark_push_notification_read(uuid,uuid)
 to service_role;

comment on table public.bty_push_events is 'Identifier-only durable BTY push outbox. No announcement bodies, replies, patient data, preview text, XP or completion state is copied into push payloads.';
comment on column public.bty_action_captures.saved_reminder_at is 'Personal reminder time, not a deadline or commitment. Default 24h only on a new explicit Save or reactivation; no historical backfill.';
commit;
