-- O acesso operacional agora passa exclusivamente pela função de tokens.
-- Preserva dados, contas e históricos; desativa a autorização legada do app.
revoke select on public.mavis_welds,public.mavis_curves,public.mavis_meta,public.mavis_maintenance from authenticated;
do $$ begin
  if to_regprocedure('public.mavis_record_access()') is not null then
    revoke execute on function public.mavis_record_access() from authenticated;
  end if;
  if to_regprocedure('public.mavis_record_logout()') is not null then
    revoke execute on function public.mavis_record_logout() from authenticated;
  end if;
  if to_regprocedure('public.mavis_access_history()') is not null then
    revoke execute on function public.mavis_access_history() from authenticated;
  end if;
end $$;
