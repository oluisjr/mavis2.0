-- Acesso com cinco credenciais independentes. Somente a Edge Function chama
-- esta API com a chave de servidor; os navegadores nunca recebem essa chave.
create table if not exists mavis_private.access_tokens (
  slot smallint primary key check (slot between 1 and 5),
  token_hash text unique check (token_hash ~ '^[a-f0-9]{64}$'),
  label text not null check (length(label) between 1 and 60),
  responsible text not null default '' check (length(responsible)<=100),
  team text not null default '' check (length(team)<=80),
  purpose text not null default '' check (length(purpose)<=160),
  permission text not null check (permission in ('admin','viewer')),
  enabled boolean not null default false,
  created_at timestamptz not null default now(),
  changed_at timestamptz not null default now(),
  expires_at timestamptz,
  last_used_at timestamptz,
  login_count bigint not null default 0
);
insert into mavis_private.access_tokens(slot,label,permission)
select n,'Acesso '||lpad(n::text,2,'0'),case when n=1 then 'admin' else 'viewer' end
from generate_series(1,5) n on conflict(slot) do nothing;

create table if not exists mavis_private.token_sessions (
  id uuid primary key default gen_random_uuid(),
  slot smallint not null references mavis_private.access_tokens(slot),
  session_hash text not null unique check(session_hash ~ '^[a-f0-9]{64}$'),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now()+interval '8 hours',
  last_seen_at timestamptz not null default now(),
  closed_at timestamptz,
  ip_address text,
  user_agent text
);
create index if not exists mavis_token_sessions_slot_idx on mavis_private.token_sessions(slot,created_at desc);
create table if not exists mavis_private.token_events (
  id uuid primary key default gen_random_uuid(),
  slot smallint references mavis_private.access_tokens(slot),
  session_id uuid references mavis_private.token_sessions(id),
  event text not null,
  occurred_at timestamptz not null default now(),
  ip_address text,
  user_agent text,
  details jsonb not null default '{}'
);
create index if not exists mavis_token_events_slot_time_idx on mavis_private.token_events(slot,occurred_at desc);
create index if not exists mavis_token_events_ip_time_idx on mavis_private.token_events(ip_address,occurred_at desc) where event='login_failed';
alter table mavis_private.access_tokens enable row level security;
alter table mavis_private.token_sessions enable row level security;
alter table mavis_private.token_events enable row level security;
revoke all on mavis_private.access_tokens,mavis_private.token_sessions,mavis_private.token_events from public,anon,authenticated;
grant usage on schema mavis_private to service_role;
grant select,insert,update on mavis_private.access_tokens,mavis_private.token_sessions,mavis_private.token_events to service_role;

-- Invoker: grants de execução e das tabelas restritos a service_role.
create or replace function public.mavis_token_gateway(
  p_action text, p_session_hash text default '', p_payload jsonb default '{}',
  p_ip text default '', p_agent text default ''
) returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  credential mavis_private.access_tokens%rowtype;
  active_session mavis_private.token_sessions%rowtype;
  target mavis_private.access_tokens%rowtype;
  session_id uuid;
  target_slot smallint;
  response jsonb;
  changed jsonb;
  remote_ip text := left(p_ip,100);
  agent text := left(p_agent,300);
begin
  if p_action='login' then
    if p_session_hash !~ '^[a-f0-9]{64}$' or coalesce(p_payload->>'token_hash','') !~ '^[a-f0-9]{64}$' then
      return jsonb_build_object('status',401,'message','Token inválido ou desativado.');
    end if;
    perform pg_advisory_xact_lock(hashtext('mavis-login:'||remote_ip));
    if (select count(*) from mavis_private.token_events where event='login_failed' and ip_address=remote_ip and occurred_at>now()-interval '5 minutes')>=20 then
      return jsonb_build_object('status',429,'message','Muitas tentativas. Aguarde cinco minutos.');
    end if;
    select * into credential from mavis_private.access_tokens where token_hash=p_payload->>'token_hash' for update;
    if not found or not credential.enabled or (credential.expires_at is not null and credential.expires_at<=now()) then
      insert into mavis_private.token_events(slot,event,ip_address,user_agent,details)
      values(credential.slot,'login_failed',remote_ip,agent,jsonb_build_object('reason','invalid_or_disabled'));
      return jsonb_build_object('status',401,'message','Token inválido ou desativado.');
    end if;
    insert into mavis_private.token_sessions(slot,session_hash,ip_address,user_agent)
      values(credential.slot,p_session_hash,remote_ip,agent) returning * into active_session;
    update mavis_private.access_tokens set last_used_at=now(),login_count=login_count+1 where slot=credential.slot;
    insert into mavis_private.token_events(slot,session_id,event,ip_address,user_agent,details)
      values(credential.slot,active_session.id,'login',remote_ip,agent,jsonb_build_object('label',credential.label,'responsible',credential.responsible));
  else
    select * into active_session from mavis_private.token_sessions
      where session_hash=p_session_hash and closed_at is null and expires_at>now();
    if not found then return jsonb_build_object('status',401,'message','Sua sessão terminou. Entre com seu token.'); end if;
    select * into credential from mavis_private.access_tokens where slot=active_session.slot for update;
    if not credential.enabled or (credential.expires_at is not null and credential.expires_at<=now()) then
      return jsonb_build_object('status',401,'message','Token desativado ou vencido.');
    end if;
    update mavis_private.token_sessions set last_seen_at=now() where id=active_session.id and last_seen_at<now()-interval '1 minute';
  end if;
  session_id:=active_session.id;
  if p_action in ('login','session') then
    return jsonb_build_object('status',200,'identity',jsonb_build_object(
      'slot',credential.slot,'label',credential.label,'responsible',credential.responsible,
      'team',credential.team,'permission',credential.permission),
      'session_id',session_id,'expires_at',active_session.expires_at);
  elsif p_action='logout' then
    update mavis_private.token_sessions set closed_at=now() where id=session_id;
    insert into mavis_private.token_events(slot,session_id,event,ip_address,user_agent)
      values(credential.slot,session_id,'logout',remote_ip,agent);
    return jsonb_build_object('status',200,'ok',true);
  elsif p_action='authorize_read' then
    if p_payload->>'table' is null or p_payload->>'table' not in ('mavis_meta','mavis_welds','mavis_curves','mavis_maintenance') then
      return jsonb_build_object('status',403,'message','Consulta não permitida.');
    end if;
    insert into mavis_private.token_events(slot,session_id,event,ip_address,user_agent,details)
      values(credential.slot,session_id,'data_read',remote_ip,agent,jsonb_build_object(
        'table',p_payload->>'table','query',left(p_payload->>'query',1500)));
    return jsonb_build_object('status',200,'ok',true);
  elsif p_action='history' then
    select jsonb_agg(to_jsonb(e) order by e.occurred_at desc,e.id) into response from (
      select e.id,e.slot,e.session_id,e.event,e.occurred_at,e.ip_address,e.user_agent,e.details,
        t.label,t.responsible
      from mavis_private.token_events e left join mavis_private.access_tokens t on t.slot=e.slot
      where (credential.permission='admin' or e.slot=credential.slot)
        and (coalesce(p_payload->>'slot','')='' or e.slot=(p_payload->>'slot')::smallint)
      order by e.occurred_at desc,e.id limit 200
    ) e;
    return jsonb_build_object('status',200,'events',coalesce(response,'[]'::jsonb),'limit',200);
  elsif p_action='tokens' then
    if credential.permission<>'admin' then return jsonb_build_object('status',403,'message','Somente o administrador gerencia os tokens.'); end if;
    select jsonb_agg(to_jsonb(t) order by t.slot) into response from (
      select slot,label,responsible,team,purpose,permission,enabled,created_at,changed_at,expires_at,last_used_at,login_count
      from mavis_private.access_tokens order by slot
    ) t;
    return jsonb_build_object('status',200,'tokens',response);
  elsif p_action in ('update_token','rotate_token') then
    if credential.permission<>'admin' then return jsonb_build_object('status',403,'message','Somente o administrador gerencia os tokens.'); end if;
    target_slot:=(p_payload->>'slot')::smallint;
    select * into target from mavis_private.access_tokens where slot=target_slot for update;
    if not found then return jsonb_build_object('status',404,'message','Token não encontrado.'); end if;
    -- O token administrador permanece disponível para recuperar os outros quatro.
    if p_action='update_token' then
      if length(trim(coalesce(p_payload->>'label',''))) not between 1 and 60 or
         length(coalesce(p_payload->>'responsible',''))>100 or length(coalesce(p_payload->>'team',''))>80 or
         length(coalesce(p_payload->>'purpose',''))>160 then
        return jsonb_build_object('status',400,'message','Confira a identificação e os limites dos campos.');
      end if;
      if target.slot=1 and (not coalesce((p_payload->>'enabled')::boolean,true) or nullif(p_payload->>'expires_at','') is not null) then
        return jsonb_build_object('status',400,'message','Mantenha o token administrador ativo. Ele pode ser substituído pela opção Gerar novo token.');
      end if;
      changed:=jsonb_build_object('before',jsonb_build_object('label',target.label,'responsible',target.responsible,'team',target.team,'purpose',target.purpose,'enabled',target.enabled,'expires_at',target.expires_at));
      update mavis_private.access_tokens set label=trim(p_payload->>'label'),responsible=coalesce(p_payload->>'responsible',''),
        team=coalesce(p_payload->>'team',''),purpose=coalesce(p_payload->>'purpose',''),
        enabled=coalesce((p_payload->>'enabled')::boolean,true),expires_at=nullif(p_payload->>'expires_at','')::timestamptz,changed_at=now()
      where slot=target_slot;
      if not coalesce((p_payload->>'enabled')::boolean,true) then
        update mavis_private.token_sessions set closed_at=now() where slot=target_slot and closed_at is null;
      end if;
      changed:=changed||jsonb_build_object('after',p_payload-'token_hash');
    else
      if coalesce(p_payload->>'token_hash','') !~ '^[a-f0-9]{64}$' then return jsonb_build_object('status',400,'message','Credencial inválida.'); end if;
      update mavis_private.access_tokens set token_hash=p_payload->>'token_hash',enabled=true,expires_at=case when expires_at>now() then expires_at else null end,changed_at=now() where slot=target_slot;
      update mavis_private.token_sessions set closed_at=now() where slot=target_slot and closed_at is null;
      changed:=jsonb_build_object('previous_sessions_closed',true);
    end if;
    insert into mavis_private.token_events(slot,session_id,event,ip_address,user_agent,details)
      values(credential.slot,session_id,p_action,remote_ip,agent,changed||jsonb_build_object('target_slot',target_slot));
    return jsonb_build_object('status',200,'ok',true,'reauthenticate',p_action='rotate_token' and target_slot=credential.slot);
  end if;
  return jsonb_build_object('status',400,'message','Operação não permitida.');
end; $$;
revoke all on function public.mavis_token_gateway(text,text,jsonb,text,text) from public,anon,authenticated;
grant execute on function public.mavis_token_gateway(text,text,jsonb,text,text) to service_role;

-- Identificação histórica: mudanças de responsável não reescrevem o passado.
create or replace function mavis_private.token_event_snapshot()
returns trigger language plpgsql security invoker set search_path='' as $$
declare identity jsonb;
begin
  select jsonb_build_object('label',label,'responsible',responsible,'team',team,'permission',permission)
    into identity from mavis_private.access_tokens where slot=new.slot;
  new.details:=new.details||jsonb_build_object('actor',identity);
  return new;
end; $$;
revoke all on function mavis_private.token_event_snapshot() from public,anon,authenticated;
grant execute on function mavis_private.token_event_snapshot() to service_role;
create trigger mavis_token_event_identity before insert on mavis_private.token_events
for each row execute function mavis_private.token_event_snapshot();
