-- A função de gatilho do projeto não é uma RPC da aplicação.
revoke execute on function public.rls_auto_enable() from public, anon, authenticated;
