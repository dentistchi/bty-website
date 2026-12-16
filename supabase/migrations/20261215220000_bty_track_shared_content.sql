-- Apply before the Worker that calls bty_track_announcement_v3.
-- This is the selected message the sender explicitly shares with this frozen audience.
-- Existing announcements remain NULL; private capture previews/metadata are not backfilled.
begin;

do $$
begin
  if to_regprocedure('public.bty_track_announcement_v2(uuid,text,jsonb,text,text[],text,text,text[])') is null then
    raise exception 'Apply first-login Track invitations before shared announcement content';
  end if;
end;
$$;

alter table public.bty_tracked_announcements
  add column if not exists shared_source_text text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.bty_tracked_announcements'::regclass
      and conname = 'bty_tracked_ann_shared_source_text_length'
  ) then
    alter table public.bty_tracked_announcements
      add constraint bty_tracked_ann_shared_source_text_length
      check (shared_source_text is null or char_length(btrim(shared_source_text)) between 1 and 16000);
  end if;
end;
$$;

create or replace function public.bty_track_announcement_v3(
  p_owner_user_id uuid,
  p_actor_oid text,
  p_source jsonb,
  p_host_framing text,
  p_recipient_oids text[],
  p_tracking_mode text,
  p_service_url text,
  p_preverified_unlinked_oids text[],
  p_shared_source_text text
)
returns table (announcement_id uuid, resolved_count integer, already_existed boolean)
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_shared text := nullif(btrim(p_shared_source_text), '');
  v_run record;
begin
  -- Refuse oversized content instead of silently sending a clipped announcement.
  if char_length(v_shared) > 16000 then
    raise exception 'source_too_long' using errcode = '22023';
  end if;

  -- v2 repeats canonical actor/tenant authority and verifies the entire frozen audience
  -- before it writes. Its transaction-level lock is retained until this wrapper commits.
  select * into v_run from public.bty_track_announcement_v2(
    p_owner_user_id, p_actor_oid, p_source, p_host_framing, p_recipient_oids,
    p_tracking_mode, p_service_url, p_preverified_unlinked_oids
  );
  if not found or v_run.announcement_id is null then
    raise exception 'track_failed' using errcode = 'P0001';
  end if;

  -- A retry returns the original announcement without changing what its recipients saw.
  if v_run.already_existed is false then
    update public.bty_tracked_announcements a
    set shared_source_text = v_shared
    where a.id = v_run.announcement_id and a.owner_user_id = p_owner_user_id;
    if not found then
      raise exception 'track_failed' using errcode = 'P0001';
    end if;
  end if;

  return query select v_run.announcement_id::uuid, v_run.resolved_count::integer, v_run.already_existed::boolean;
end;
$$;

revoke all on function public.bty_track_announcement_v3(uuid, text, jsonb, text, text[], text, text, text[], text)
  from public, anon, authenticated;
grant execute on function public.bty_track_announcement_v3(uuid, text, jsonb, text, text[], text, text, text[], text)
  to service_role;

-- Existing threads remain append-only. Closing a Track makes both sides read-only;
-- reading the existing conversation is unchanged.
create or replace function public.bty_post_announcement_thread_message(
  p_recipient_id uuid,
  p_actor_user_id uuid,
  p_body text,
  p_client_message_id text
)
returns table (result text, message_id uuid, author_role text, created_at timestamptz, reopened boolean)
language plpgsql
security definer
set search_path = pg_catalog
as $$
#variable_conflict use_column
declare
  v_role text;
  v_body text := btrim(coalesce(p_body, ''));
  v_key text := nullif(btrim(coalesce(p_client_message_id, '')), '');
  v_existing record;
  v_id uuid;
  v_now timestamptz;
  v_reopened boolean := false;
  v_owner uuid;
  v_status text;
begin
  select r.role into v_role
    from public.bty_resolve_announcement_thread_role(p_recipient_id, p_actor_user_id) as r;

  if v_role is null or v_role = 'none' then
    return query select 'not_found'::text, null::uuid, null::text, null::timestamptz, false; return;
  end if;

  -- Membership is resolved before revealing lifecycle state. Hold the announcement
  -- row until the message transaction commits, so closure cannot race past this check.
  select a.owner_user_id, a.status into v_owner, v_status
    from public.bty_tracked_announcement_recipients r
    join public.bty_tracked_announcements a on a.id = r.announcement_id
   where r.id = p_recipient_id
   for share of a;
  if not found then
    return query select 'not_found'::text, null::uuid, null::text, null::timestamptz, false; return;
  end if;
  if v_owner is null then
    return query select 'host_unavailable'::text, null::uuid, null::text, null::timestamptz, false; return;
  end if;
  if v_status = 'closed' then
    return query select 'closed'::text, null::uuid, null::text, null::timestamptz, false; return;
  end if;

  -- Nothing to say is not a message. Checked before the length bound so an
  -- all-whitespace body is 'empty_message' rather than a confusing size error.
  if char_length(v_body) < 1 then
    return query select 'empty_message'::text, null::uuid, null::text, null::timestamptz, false; return;
  end if;
  if char_length(v_body) > 1000 then
    return query select 'message_too_long'::text, null::uuid, null::text, null::timestamptz, false; return;
  end if;
  if v_key is not null and char_length(v_key) > 100 then
    return query select 'invalid_client_key'::text, null::uuid, null::text, null::timestamptz, false; return;
  end if;

  if v_key is not null then
    select m.id, m.author_role, m.created_at
      into v_existing
      from public.bty_announcement_thread_messages m
     where m.recipient_id = p_recipient_id
       and m.author_user_id = p_actor_user_id
       and m.client_message_id = v_key;
    if found then
      -- The same act, seen twice. The first message stands, untouched, and
      -- nothing is reopened: no NEW thing was said.
      return query select 'duplicate'::text, v_existing.id, v_existing.author_role, v_existing.created_at, false;
      return;
    end if;
  end if;

  insert into public.bty_announcement_thread_messages
    (recipient_id, author_user_id, author_role, body, client_message_id)
  values
    (p_recipient_id, p_actor_user_id, v_role, v_body, v_key)
  returning id, created_at into v_id, v_now;

  -- ★ THE REOPEN. Same transaction as the message it is caused by, so an item
  -- can never be settled while an unanswered message from that person exists.
  -- Guarded, so the ordinary case writes nothing at all.
  if v_role = 'RECIPIENT' then
    update public.bty_tracked_announcement_recipients
       set handled_at = null, handled_by_user_id = null
     where id = p_recipient_id
       and handled_at is not null;
    if found then
      v_reopened := true;
    end if;
  end if;

  return query select 'posted'::text, v_id, v_role, v_now, v_reopened;
exception
  when unique_violation then
    -- Two requests carrying the same nonce raced past the lookup. Exactly one
    -- row exists; return it, so the loser sees the same answer as the winner.
    select m.id, m.author_role, m.created_at
      into v_existing
      from public.bty_announcement_thread_messages m
     where m.recipient_id = p_recipient_id
       and m.author_user_id = p_actor_user_id
       and m.client_message_id = v_key;
    if found then
      return query select 'duplicate'::text, v_existing.id, v_existing.author_role, v_existing.created_at, false;
      return;
    end if;
    return query select 'failed'::text, null::uuid, null::text, null::timestamptz, false;
end;
$$;

revoke all on function public.bty_post_announcement_thread_message(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.bty_post_announcement_thread_message(uuid, uuid, text, text) to service_role;

-- Keep the existing evidence writer and its write-once response authority.
create or replace function public.bty_record_announcement_evidence(
 p_announcement_id uuid, p_actor_user_id uuid, p_action text, p_response_text text default null
) returns table(result text)
language plpgsql security definer set search_path=pg_catalog as $$
declare r record; a record;
begin
 -- Non-member and missing announcement are indistinguishable. Actor comes from verified session.
 if not exists (select 1 from public.bty_tracked_announcement_recipients
   where announcement_id=p_announcement_id and user_id=p_actor_user_id) then
   return query select 'not_a_recipient'::text; return;
 end if;
 -- Lock parent before child, matching host deletion/cascade lock order.
 select * into a from public.bty_tracked_announcements where id=p_announcement_id for share;
 select * into r from public.bty_tracked_announcement_recipients
 where announcement_id=p_announcement_id and user_id=p_actor_user_id for update;
 if not found then return query select 'not_a_recipient'::text; return; end if;
 if a.owner_user_id is null or a.status <> 'active' then return query select 'closed'::text; return; end if;
 if a.tracking_mode is null then return query select 'legacy'::text; return; end if;
 if p_action='open' then
   update public.bty_tracked_announcement_recipients set opened_at=coalesce(opened_at,clock_timestamp()) where id=r.id;
 elsif p_action='acknowledge' and a.tracking_mode='acknowledgment' then
   update public.bty_tracked_announcement_recipients set acknowledged_at=coalesce(acknowledged_at,clock_timestamp()),
     responded_at=coalesce(responded_at,clock_timestamp()),response=coalesce(response,'ACKNOWLEDGED') where id=r.id;
 elsif p_action='respond' and a.tracking_mode='response' then
   if p_response_text is null or char_length(btrim(p_response_text)) not between 1 and 1000 then
     return query select 'invalid_response'::text; return;
   end if;
   -- Write once: retries preserve both original text and timestamp.
   update public.bty_tracked_announcement_recipients
   set response_submitted_at=clock_timestamp(),response_text=btrim(p_response_text),
     responded_at=coalesce(responded_at,clock_timestamp()),response=coalesce(response,'ACKNOWLEDGED')
   where id=r.id and response_submitted_at is null;
 else return query select 'invalid_action'::text; return;
 end if;
 -- Acknowledgment finishes a one-tap request. A written answer starts the
 -- continuing BTY conversation and stays on Today until its reader removes it.
 if p_action='acknowledge' then
   insert into public.bty_today_dismissals(user_id,item_kind,item_id,dismissed_activity_version)
   select p_actor_user_id,'track_recipient',r.id,count(*)
   from public.bty_announcement_thread_messages m where m.recipient_id=r.id and m.author_role='HOST'
   on conflict(user_id,item_kind,item_id) do update
     set dismissed_at=clock_timestamp(),dismissed_activity_version=excluded.dismissed_activity_version;
 end if;
 return query select 'recorded'::text;
end $$;
revoke all on function public.bty_record_announcement_evidence(uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function public.bty_record_announcement_evidence(uuid,uuid,text,text) to service_role;
comment on column public.bty_tracked_announcements.shared_source_text is
  'Plain-text selected message explicitly shared by the sender with this Track audience. NULL on historical announcements; never reconstructed from private captures.';
comment on function public.bty_track_announcement_v3(uuid, text, jsonb, text, text[], text, text, text[], text) is
  'Service-only atomic Track v2 authority plus a new announcement content snapshot. Duplicate Track attempts never replace the original snapshot.';

commit;
