-- As tabelas leads e automation_logs não são usadas pelo blog e aceitavam
-- qualquer usuário logado. Sem política, só a chave secreta do servidor acessa.
drop policy if exists "Authenticated users can view leads" on public.leads;
drop policy if exists "Authenticated users can insert leads" on public.leads;
drop policy if exists "Authenticated users can update leads" on public.leads;
drop policy if exists "Authenticated users can delete leads" on public.leads;
drop policy if exists "Allow authenticated read" on public.automation_logs;
drop policy if exists "Allow authenticated insert" on public.automation_logs;
drop policy if exists "Allow authenticated update" on public.automation_logs;

-- Caminho de busca fixo, para a função não ser desviada por outro schema.
alter function public.handle_updated_at() set search_path = '';
alter function public.handle_new_user() set search_path = '';
