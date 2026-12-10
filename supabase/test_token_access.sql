-- Teste transacional: não altera as cinco credenciais nem deixa sessões de teste.
begin;
set local role service_role;
do $$
declare a jsonb; v jsonb; result jsonb; admin_hash text:=repeat('a',64); viewer_hash text:=repeat('b',64);
begin
  update mavis_private.access_tokens set token_hash=repeat('1',64),enabled=true where slot=1;
  update mavis_private.access_tokens set token_hash=repeat('5',64),enabled=true,expires_at=null,responsible='Responsável original' where slot=5;
  a:=public.mavis_token_gateway('login',admin_hash,jsonb_build_object('token_hash',repeat('1',64)),'192.0.2.1','MAVIS teste transacional');
  v:=public.mavis_token_gateway('login',viewer_hash,jsonb_build_object('token_hash',repeat('5',64)),'192.0.2.2','MAVIS teste transacional');
  assert (a->>'status')::int=200 and (v->>'status')::int=200,'Valid tokens must open sessions';
  result:=public.mavis_token_gateway('tokens',viewer_hash);
  assert (result->>'status')::int=403,'Viewers cannot list credentials';
  result:=public.mavis_token_gateway('rotate_token',viewer_hash,jsonb_build_object('slot',1,'token_hash',repeat('9',64)));
  assert (result->>'status')::int=403,'Viewers cannot rotate credentials';
  result:=public.mavis_token_gateway('history',viewer_hash);
  assert not exists(select 1 from jsonb_array_elements(result->'events') e where (e->>'slot')::int<>5),'Viewer history must be isolated';
  result:=public.mavis_token_gateway('tokens',admin_hash);
  assert jsonb_array_length(result->'tokens')=5,'Exactly five credentials';
  assert not exists(select 1 from jsonb_array_elements(result->'tokens') e where e ? 'token_hash'),'Hashes must not be returned';
  result:=public.mavis_token_gateway('update_token',admin_hash,jsonb_build_object('slot',5,'label','Acesso de teste','responsible','Responsável novo','team','Teste','purpose','Teste transacional','enabled',false));
  assert (result->>'status')::int=200;
  result:=public.mavis_token_gateway('session',viewer_hash);
  assert (result->>'status')::int=401,'Blocked token must invalidate existing sessions';
  assert exists(select 1 from mavis_private.token_events where session_id=(v->>'session_id')::uuid and event='login' and details->'actor'->>'responsible'='Responsável original'),'History must preserve original identity';
  result:=public.mavis_token_gateway('update_token',admin_hash,jsonb_build_object('slot',1,'label','Admin','enabled',false));
  assert (result->>'status')::int=400,'Last administrator cannot be disabled';
  result:=public.mavis_token_gateway('rotate_token',admin_hash,jsonb_build_object('slot',5,'token_hash',repeat('6',64)));
  assert (result->>'status')::int=200;
  result:=public.mavis_token_gateway('login',repeat('c',64),jsonb_build_object('token_hash',repeat('5',64)),'192.0.2.2','MAVIS teste transacional');
  assert (result->>'status')::int=401,'Rotated credential must stop working';
  result:=public.mavis_token_gateway('login',repeat('d',64),jsonb_build_object('token_hash',repeat('6',64)),'192.0.2.2','MAVIS teste transacional');
  assert (result->>'status')::int=200,'New credential must work';
  update mavis_private.token_sessions set expires_at=now()-interval '1 second' where session_hash=repeat('d',64);
  result:=public.mavis_token_gateway('session',repeat('d',64));
  assert (result->>'status')::int=401,'Expired session must be refused';
  result:=public.mavis_token_gateway('logout',admin_hash);
  assert (result->>'status')::int=200;
  result:=public.mavis_token_gateway('authorize_read',admin_hash,jsonb_build_object('table','mavis_welds'));
  assert (result->>'status')::int=401,'Logout must immediately block data';
  result:=public.mavis_token_gateway('session',repeat('f',64));
  assert (result->>'status')::int=401,'Forged session must be refused';
end $$;
rollback;
select jsonb_build_object('five_tokens',true,'viewer_isolation',true,'metadata_snapshot',true,
  'revocation',true,'rotation',true,'expiration',true,'logout',true,'forged_session_denied',true) as passed;
