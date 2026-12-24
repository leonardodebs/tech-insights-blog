-- profiles expunha o e-mail do administrador a qualquer visitante com a chave
-- pública. Cada usuário passa a ver apenas o próprio registro.
drop policy if exists "Public profiles are viewable by everyone" on public.profiles;
create policy "Users can view their own profile" on public.profiles
  for select to authenticated
  using ((select auth.uid()) = id);

-- Funções de gatilho não precisam ser chamadas pela API. O gatilho continua
-- funcionando: o Postgres não exige EXECUTE de quem o dispara.
revoke execute on function public.handle_new_user() from public, anon, authenticated;
revoke execute on function public.rls_auto_enable() from public, anon, authenticated;
