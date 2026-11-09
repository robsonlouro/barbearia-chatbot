-- Somente leitura. Execute depois das migrações 202610240001, 0002 e 0003.
-- Uma única consulta, porque o SQL Editor do Supabase mostra só o último resultado.
-- Todas as linhas devem voltar com ok = true.
with
cols as (
  select table_name, column_name, is_nullable
  from information_schema.columns
  where table_schema = 'public'
),
cons as (
  select c.conname, c.contype, t.relname, pg_get_constraintdef(c.oid) as def
  from pg_constraint c
  join pg_class t on t.oid = c.conrelid
  join pg_namespace n on n.oid = t.relnamespace
  where n.nspname = 'public'
),
pk_sessions as (
  select string_agg(a.attname, ',' order by k.ord) as cols
  from pg_constraint c
  join pg_class t on t.oid = c.conrelid
  join pg_namespace n on n.oid = t.relnamespace
  cross join lateral unnest(c.conkey) with ordinality as k(attnum, ord)
  join pg_attribute a on a.attrelid = t.oid and a.attnum = k.attnum
  where n.nspname = 'public' and t.relname = 'conversation_sessions' and c.contype = 'p'
),
idx as (
  select i.relname as index_name, ix.indisunique
  from pg_index ix
  join pg_class i on i.oid = ix.indexrelid
  join pg_namespace n on n.oid = i.relnamespace
  where n.nspname = 'public'
),
rls as (
  select c.relname, c.relrowsecurity
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind = 'r'
),
checks(ordem, verificacao, resultado, esperado) as (
  select 1, 'colunas NOT NULL de escopo em conversation_sessions',
    (select count(*)::text from cols where table_name = 'conversation_sessions'
       and column_name in ('business_id', 'channel', 'channel_user_id') and is_nullable = 'NO'), '3'
  union all select 2, 'customers.business_id NOT NULL',
    (select count(*)::text from cols where table_name = 'customers' and column_name = 'business_id' and is_nullable = 'NO'), '1'
  union all select 3, 'appointments.business_id NOT NULL',
    (select count(*)::text from cols where table_name = 'appointments' and column_name = 'business_id' and is_nullable = 'NO'), '1'
  union all select 4, 'appointments.idempotency_key existe',
    (select count(*)::text from cols where table_name = 'appointments' and column_name = 'idempotency_key'), '1'
  union all select 5, 'chave primária de conversation_sessions',
    (select coalesce(cols, '(nenhuma)') from pk_sessions), 'business_id,channel,channel_user_id'
  union all select 6, 'unique customers_business_chat_unique',
    (select count(*)::text from cons where conname = 'customers_business_chat_unique' and contype = 'u'), '1'
  union all select 7, 'exclusão de sobreposição escopada por negócio',
    (select count(*)::text from cons where conname = 'appointments_no_overlap' and contype = 'x'
       and def like '%business_id WITH =%'), '1'
  union all select 8, 'tabela business_action_approvals com PK',
    (select count(*)::text from cons where conname = 'business_action_approvals_pkey' and contype = 'p'), '1'
  union all select 9, 'status de aprovação aceita cancelled',
    (select count(*)::text from cons where relname = 'business_action_approvals' and contype = 'c'
       and def like '%cancelled%'), '1'
  union all select 10, 'índice de aprovações pendentes',
    (select count(*)::text from idx where index_name = 'business_action_approvals_pending_idx'), '1'
  union all select 11, 'índice único de idempotência de agendamentos',
    (select count(*)::text from idx where index_name = 'appointments_business_idempotency_unique' and indisunique), '1'
  union all select 12, 'tabelas sem RLS (sessões, clientes, agendamentos, aprovações)',
    (select count(*)::text from rls where relname in ('conversation_sessions', 'customers', 'appointments', 'business_action_approvals')
       and not relrowsecurity), '0'
  union all select 13, 'tabelas do domínio encontradas',
    (select count(*)::text from rls where relname in ('conversation_sessions', 'customers', 'appointments', 'business_action_approvals')), '4'
  union all select 14, 'políticas RLS em business_action_approvals (acesso só via service_role)',
    (select count(*)::text from pg_policies where schemaname = 'public' and tablename = 'business_action_approvals'), '0'
  union all select 15, 'linhas sem business_id (todas as tabelas)',
    (select ((select count(*) from public.conversation_sessions where business_id is null)
           + (select count(*) from public.customers where business_id is null)
           + (select count(*) from public.appointments where business_id is null))::text), '0'
  union all select 16, 'sessões duplicadas por negócio/canal/contato',
    (select count(*)::text from (
       select 1 from public.conversation_sessions
       group by business_id, channel, channel_user_id having count(*) > 1) d), '0'
  union all select 17, 'agendamentos ativos sobrepostos no mesmo negócio',
    (select count(*)::text from public.appointments a
       join public.appointments b on a.id < b.id and a.business_id = b.business_id
        and tstzrange(a.start_at, a.end_at, '[)') && tstzrange(b.start_at, b.end_at, '[)')
      where a.status in ('pending', 'confirmed') and b.status in ('pending', 'confirmed')), '0'
)
select ordem, verificacao, resultado, esperado, resultado = esperado as ok
from checks
order by ordem;
