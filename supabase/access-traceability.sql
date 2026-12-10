-- Legado: histórico do fluxo anterior. O app atual usa token-access.sql.
-- Sessões confirmadas no Auth; o cliente não fornece identidade, IP nem horário.
create table if not exists mavis_private.access_journal (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  session_id uuid not null,
  event text not null check (event in ('login','logout')),
  occurred_at timestamptz not null,
  recorded_at timestamptz not null default now(),
  method text not null,
  ip_address text,
  user_agent text,
  unique (session_id,event)
);
create index if not exists mavis_access_user_time_idx on mavis_private.access_journal(user_id,occurred_at desc);
alter table mavis_private.access_journal enable row level security;
revoke all on mavis_private.access_journal from public,anon,authenticated;

create or replace function mavis_private.record_current_access()
returns uuid language plpgsql security definer set search_path=''
as $$
declare actor uuid:=auth.uid(); sid uuid; started timestamptz; addr text; agent text; kind text; eid uuid;
begin
  if actor is null or not mavis_private.has_access() then raise exception 'Conta sem acesso ao MAVIS' using errcode='42501'; end if;
  sid:=nullif(auth.jwt()->>'session_id','')::uuid;
  select s.created_at,s.ip::text,left(s.user_agent,300) into started,addr,agent
    from auth.sessions s where s.id=sid and s.user_id=actor;
  if not found then raise exception 'Sessão não confirmada pelo servidor' using errcode='42501'; end if;
  select coalesce(string_agg(distinct c.authentication_method,','),'unknown') into kind
    from auth.mfa_amr_claims c where c.session_id=sid;
  insert into mavis_private.access_journal(user_id,session_id,event,occurred_at,method,ip_address,user_agent)
    values(actor,sid,'login',started,kind,addr,agent) on conflict(session_id,event) do nothing;
  select id into eid from mavis_private.access_journal where user_id=actor and session_id=sid and event='login';
  return eid;
end; $$;

create or replace function mavis_private.record_closed_access()
returns uuid language plpgsql security definer set search_path=''
as $$
declare actor uuid:=auth.uid(); sid uuid; eid uuid;
begin
  if actor is null or not mavis_private.has_access() then raise exception 'Conta sem acesso ao MAVIS' using errcode='42501'; end if;
  sid:=nullif(auth.jwt()->>'session_id','')::uuid;
  -- Um JWT assinado identifica a sessão encerrada; a ausência é conferida no Auth.
  if sid is null or (
    exists(select 1 from auth.sessions s where s.id=sid)
    and not (
      exists(select 1 from auth.refresh_tokens r where r.session_id=sid and r.revoked)
      and not exists(select 1 from auth.refresh_tokens r where r.session_id=sid and r.revoked is not true)
    )
  ) then
    raise exception 'A sessão ainda não foi encerrada no servidor' using errcode='42501';
  end if;
  insert into mavis_private.access_journal(user_id,session_id,event,occurred_at,method,ip_address,user_agent)
    select actor,sid,'logout',now(),j.method,j.ip_address,j.user_agent from mavis_private.access_journal j
    where j.user_id=actor and j.session_id=sid and j.event='login'
    on conflict(session_id,event) do nothing;
  select id into eid from mavis_private.access_journal where user_id=actor and session_id=sid and event='logout';
  if eid is null then raise exception 'Sessão sem entrada confirmada' using errcode='42501'; end if;
  return eid;
end; $$;

create or replace function mavis_private.read_access_history()
returns jsonb language plpgsql stable security definer set search_path=''
as $$
declare actor uuid:=auth.uid(); output jsonb; provider_count int;
begin
  if actor is null or not mavis_private.has_access() then raise exception 'Conta sem acesso ao MAVIS' using errcode='42501'; end if;
  if not exists(select 1 from auth.sessions s where s.id=nullif(auth.jwt()->>'session_id','')::uuid and s.user_id=actor) then
    raise exception 'Sessão não confirmada pelo servidor' using errcode='42501';
  end if;
  select count(*) into provider_count from auth.audit_log_entries a
    where a.payload->>'actor_id'=actor::text and a.created_at>=now()-interval '90 days';
  select coalesce(jsonb_agg(to_jsonb(t) order by t.occurred_at desc),'[]'::jsonb) into output from (
    select j.id::text as id,j.event,j.occurred_at,j.recorded_at,j.method,j.ip_address,j.user_agent,j.session_id::text,'auth.sessions'::text as source
      from mavis_private.access_journal j where j.user_id=actor
    union all
    select a.id::text,a.payload->>'action',a.created_at,a.created_at,
      case when a.payload::jsonb->'traits'->>'provider' in ('email','password','otp','magiclink','oauth','sso','recovery') then a.payload::jsonb->'traits'->>'provider' else 'unknown' end,
      nullif(a.ip_address,''),null::text,null::text,'auth.audit_log_entries'
      from auth.audit_log_entries a where a.payload->>'actor_id'=actor::text
        and a.created_at>=now()-interval '90 days'
        and a.payload->>'action' not in ('login','logout')
    order by occurred_at desc limit 100
  ) t;
  return jsonb_build_object('events',output,'provider_events',provider_count,'user_id',actor);
end; $$;

revoke all on function mavis_private.record_current_access(),mavis_private.record_closed_access(),mavis_private.read_access_history() from public,anon;
grant execute on function mavis_private.record_current_access(),mavis_private.record_closed_access(),mavis_private.read_access_history() to authenticated;
create or replace function public.mavis_record_access() returns uuid language sql security invoker set search_path='' as $$ select mavis_private.record_current_access(); $$;
create or replace function public.mavis_record_logout() returns uuid language sql security invoker set search_path='' as $$ select mavis_private.record_closed_access(); $$;
create or replace function public.mavis_access_history() returns jsonb language sql stable security invoker set search_path='' as $$ select mavis_private.read_access_history(); $$;
revoke all on function public.mavis_record_access(),public.mavis_record_logout(),public.mavis_access_history() from public,anon;
grant execute on function public.mavis_record_access(),public.mavis_record_logout(),public.mavis_access_history() to authenticated;

-- Preserva somente evidência real que já existe, sem inventar eventos passados.
insert into mavis_private.access_journal(user_id,session_id,event,occurred_at,method,ip_address,user_agent)
select s.user_id,s.id,'login',s.created_at,
  coalesce((select string_agg(distinct c.authentication_method,',') from auth.mfa_amr_claims c where c.session_id=s.id),'unknown'),
  s.ip::text,left(s.user_agent,300)
from auth.sessions s join auth.users u on u.id=s.user_id
join mavis_private.allowed_email a on lower(a.email)=lower(u.email)
where a.enabled and u.email_confirmed_at is not null
on conflict(session_id,event) do nothing;
