-- As verificações registram o token usado e a data do registro no servidor.
create table if not exists mavis_private.operation_checks (
  id uuid primary key default gen_random_uuid(),
  dia date not null,
  receita integer not null check (receita > 0),
  item text not null check (length(item) between 1 and 120),
  titulo text not null check (length(titulo) between 1 and 180),
  resultado text not null check (resultado in (
    'Conferido, dentro do padrão', 'Desvio confirmado', 'Encaminhado para manutenção'
  )),
  nota text not null default '' check (length(nota) <= 500),
  token_slot smallint not null references mavis_private.access_tokens(slot),
  responsavel text not null,
  hora timestamptz not null default now(),
  unique (dia, receita, item)
);
alter table mavis_private.operation_checks enable row level security;
revoke all on mavis_private.operation_checks from public, anon, authenticated;
grant select, insert on mavis_private.operation_checks to service_role;

create or replace function public.mavis_operation_checks(
  p_action text, p_session_hash text, p_payload jsonb, p_ip text default '', p_agent text default ''
) returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  session_info jsonb;
  actor jsonb;
  focus date;
  recipe integer;
  item_key text;
  verification mavis_private.operation_checks%rowtype;
begin
  session_info := public.mavis_token_gateway('session', p_session_hash, '{}', p_ip, p_agent);
  if (session_info->>'status')::integer <> 200 then return session_info; end if;
  actor := session_info->'identity';
  if coalesce(p_payload->>'dia','') !~ '^\d{4}-\d{2}-\d{2}$'
    or coalesce(p_payload->>'receita','') !~ '^[1-9][0-9]{0,8}$'
  then return jsonb_build_object('status',400,'message','Data ou receita inválida.'); end if;
  focus := (p_payload->>'dia')::date;
  recipe := (p_payload->>'receita')::integer;
  if p_action = 'read' then
    return jsonb_build_object('status',200,'registros',coalesce((
      select jsonb_agg(to_jsonb(c) order by c.hora desc)
      from mavis_private.operation_checks c where c.dia=focus and c.receita=recipe
    ),'[]'::jsonb));
  end if;
  if p_action <> 'record' then return jsonb_build_object('status',400,'message','Operação inválida.'); end if;
  if actor->>'permission' <> 'admin' then
    return jsonb_build_object('status',403,'message','O token de consulta permite ver as verificações.');
  end if;
  item_key := coalesce(p_payload->>'item','');
  if item_key !~ '^(sensor:[0-9]{1,16}:(CORRENTE|VELOCIDADE|PRESSAO_SOLDA|PRESSAO_MARTELADOR)|parada:[0-9a-f]{16})$'
    or length(trim(coalesce(p_payload->>'titulo',''))) not between 1 and 180
    or coalesce(p_payload->>'resultado','') not in ('Conferido, dentro do padrão','Desvio confirmado','Encaminhado para manutenção')
    or length(coalesce(p_payload->>'nota','')) > 500
  then return jsonb_build_object('status',400,'message','Confira o resultado e a observação da verificação.'); end if;
  if item_key like 'sensor:%' and not exists (
    select 1 from public.mavis_welds w where w.weld_id=split_part(item_key,':',2)::bigint and w.recipe_id=recipe and w.recorded_at::date=focus
  ) then return jsonb_build_object('status',400,'message','Solda fora da data ou receita informada.'); end if;
  if item_key like 'parada:%' and not exists (
    select 1 from public.mavis_meta m cross join lateral jsonb_array_elements(m.value->'historico'->'episodios') item
    where m.key='manutencao' and item->>'id'=split_part(item_key,':',2) and (item->>'inicio')::date=focus
  ) then return jsonb_build_object('status',400,'message','Parada fora do dia em foco.'); end if;
  insert into mavis_private.operation_checks(dia,receita,item,titulo,resultado,nota,token_slot,responsavel)
    values(focus,recipe,item_key,trim(p_payload->>'titulo'),p_payload->>'resultado',trim(coalesce(p_payload->>'nota','')),
           (actor->>'slot')::smallint, coalesce(nullif(actor->>'responsible',''),actor->>'label'))
    on conflict (dia,receita,item) do nothing returning * into verification;
  if found then
    insert into mavis_private.token_events(slot,session_id,event,ip_address,user_agent,details)
    values((actor->>'slot')::smallint,(session_info->>'session_id')::uuid,'check_recorded',p_ip,p_agent,
           jsonb_build_object('verification_id',verification.id,'item',item_key,'dia',focus,'receita',recipe));
  end if;
  return jsonb_build_object('status',200,'ok',true);
exception
  when invalid_datetime_format or datetime_field_overflow or numeric_value_out_of_range
  then return jsonb_build_object('status',400,'message','Data ou receita inválida.');
end;
$$;
revoke all on function public.mavis_operation_checks(text,text,jsonb,text,text) from public, anon, authenticated;
grant execute on function public.mavis_operation_checks(text,text,jsonb,text,text) to service_role;
