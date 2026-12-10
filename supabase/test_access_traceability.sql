-- Legado: histórico do fluxo anterior. O app atual usa token-access.sql.
-- Teste sem alterar usuários ou sessões do Auth. A única linha de teste é desfeita.
create or replace function pg_temp.test_mavis_access() returns jsonb language plpgsql as $$
declare
 actor uuid; sid uuid; missing_sid uuid:=gen_random_uuid(); fake_event uuid;
 first_id uuid; again_id uuid; closed_id uuid; history jsonb;
 own_only boolean:=false; write_blocked boolean:=false; forged_blocked boolean:=false;
 outsider_blocked boolean:=false; premature_logout_blocked boolean:=false;
begin
 select s.user_id,s.id into actor,sid from auth.sessions s join auth.users u on u.id=s.user_id
 join mavis_private.allowed_email a on lower(a.email)=lower(u.email)
 where a.enabled and u.email_confirmed_at is not null limit 1;
 if actor is null then raise exception 'Teste requer uma sessão real já existente'; end if;
 begin
  perform set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated','session_id',sid)::text,true);
  set local role authenticated;
  first_id:=public.mavis_record_access(); again_id:=public.mavis_record_access();
  history:=public.mavis_access_history();
  own_only:=history->>'user_id'=actor::text and jsonb_array_length(history->'events')>=1;
  begin
   insert into mavis_private.access_journal(user_id,session_id,event,occurred_at,method) values(actor,sid,'logout',now(),'test');
  exception when insufficient_privilege then write_blocked:=true; end;
  begin perform public.mavis_record_logout(); exception when insufficient_privilege then premature_logout_blocked:=true; end;
  reset role;
  perform set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated','session_id',missing_sid)::text,true);
  set local role authenticated;
  begin perform public.mavis_record_access(); exception when insufficient_privilege then forged_blocked:=true; end;
  reset role;
  perform set_config('request.jwt.claims',jsonb_build_object('sub',gen_random_uuid(),'role','authenticated','session_id',missing_sid)::text,true);
  set local role authenticated;
  begin perform public.mavis_access_history(); exception when insufficient_privilege then outsider_blocked:=true; end;
  reset role;
  -- Simula o registro preservado de uma sessão já encerrada, apenas na transação.
  insert into mavis_private.access_journal(user_id,session_id,event,occurred_at,method)
   values(actor,missing_sid,'login',now(),'test') returning id into fake_event;
  perform set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated','session_id',missing_sid)::text,true);
  set local role authenticated;
  closed_id:=public.mavis_record_logout();
  raise exception 'rollback test fixtures' using errcode='M0001';
 exception when sqlstate 'M0001' then null; end;
 return jsonb_build_object('idempotent',first_id=again_id,'own_history_only',own_only,'direct_write_blocked',write_blocked,
 'forged_session_blocked',forged_blocked,'unauthorized_account_blocked',outsider_blocked,
 'active_session_cannot_claim_logout',premature_logout_blocked,'server_confirmed_logout',closed_id is not null);
end; $$;
select pg_temp.test_mavis_access() as audit_tests;
