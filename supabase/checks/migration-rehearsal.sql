-- ENSAIO das migrações 0001-0003 a partir do esquema do main. NUNCA rode em produção.
-- Recria o esquema antigo com dados de exemplo, aplica as migrações, roda a verificação
-- e termina com um erro proposital: a mensagem mostra o resultado e tudo é desfeito.
-- Ensaiado no dev em 13/11/2026: 17 de 17 OK.
begin;
drop table if exists public.business_action_approvals, public.conversation_sessions, public.customers, public.appointments cascade;
create extension if not exists pgcrypto;
create extension if not exists btree_gist;
create table if not exists public.conversation_sessions (
  telegram_chat_id text primary key,
  state jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
create table if not exists public.customers (
  id uuid primary key default gen_random_uuid(),
  telegram_chat_id text unique,
  name text not null,
  phone text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists public.appointments (
  id uuid primary key default gen_random_uuid(),
  telegram_chat_id text not null,
  customer_name text not null,
  service_id text not null,
  service_name text not null,
  start_at timestamptz not null,
  end_at timestamptz not null,
  status text not null default 'confirmed' check (status in ('pending', 'confirmed', 'cancelled')),
  google_event_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint appointments_valid_range check (end_at > start_at)
);
create index if not exists appointments_start_idx on public.appointments (start_at);
create index if not exists appointments_chat_idx on public.appointments (telegram_chat_id);
alter table public.appointments drop constraint if exists appointments_no_overlap;
alter table public.appointments add constraint appointments_no_overlap
  exclude using gist (tstzrange(start_at, end_at, '[)') with &&)
  where (status in ('pending', 'confirmed'));
alter table public.conversation_sessions enable row level security;
alter table public.customers enable row level security;
alter table public.appointments enable row level security;
insert into public.conversation_sessions (telegram_chat_id, state) values ('111', '{"step":"service"}'), ('222', '{"step":"time","history":[]}');
insert into public.customers (telegram_chat_id, name) values ('111', 'Cliente A');
insert into public.appointments (telegram_chat_id, customer_name, service_id, service_name, start_at, end_at, status, google_event_id) values
 ('111', 'Cliente A', 'corte', 'Corte', '2026-11-20T12:00Z', '2026-11-20T12:45Z', 'confirmed', 'evt1'),
 ('222', 'Cliente B', 'corte', 'Corte', '2026-11-20T12:00Z', '2026-11-20T12:45Z', 'cancelled', 'evt2');
create extension if not exists btree_gist;
alter table public.conversation_sessions add column if not exists business_id text;
alter table public.conversation_sessions add column if not exists channel text;
alter table public.conversation_sessions add column if not exists channel_user_id text;
update public.conversation_sessions
set business_id = 'barbearia-classica'
where business_id is null;
update public.conversation_sessions
set channel = 'telegram'
where channel is null;
update public.conversation_sessions
set channel_user_id = telegram_chat_id
where channel_user_id is null;
alter table public.conversation_sessions alter column business_id set not null;
alter table public.conversation_sessions alter column channel set not null;
alter table public.conversation_sessions alter column channel_user_id set not null;
do $$
declare
  primary_key_name text;
begin
  select conname into primary_key_name
  from pg_constraint
  where conrelid = 'public.conversation_sessions'::regclass
    and contype = 'p';
  if primary_key_name is not null then
    execute format(
      'alter table public.conversation_sessions drop constraint %I',
      primary_key_name
    );
  end if;
end $$;
alter table public.conversation_sessions
  add constraint conversation_sessions_pkey
  primary key (business_id, channel, channel_user_id);
alter table public.customers add column if not exists business_id text;
update public.customers
set business_id = 'barbearia-classica'
where business_id is null;
alter table public.customers alter column business_id set not null;
alter table public.customers drop constraint if exists customers_telegram_chat_id_key;
alter table public.customers drop constraint if exists customers_business_chat_unique;
alter table public.customers
  add constraint customers_business_chat_unique
  unique (business_id, telegram_chat_id);
alter table public.appointments add column if not exists business_id text;
update public.appointments
set business_id = 'barbearia-classica'
where business_id is null;
alter table public.appointments alter column business_id set not null;
alter table public.appointments drop constraint if exists appointments_no_overlap;
alter table public.appointments add constraint appointments_no_overlap
  exclude using gist (
    business_id with =,
    tstzrange(start_at, end_at, '[)') with &&
  )
  where (status in ('pending', 'confirmed'));
create table if not exists public.business_action_approvals (
  approval_id text not null,
  business_id text not null,
  config_version integer not null check (config_version > 0),
  channel text not null,
  channel_user_id text not null,
  capability text not null,
  payload jsonb not null,
  summary text not null,
  status text not null default 'pending'
    check (status in ('pending', 'processing', 'approved', 'rejected', 'stale', 'notification_failed', 'cancelled')),
  created_at timestamptz not null default now(),
  claimed_by text,
  claimed_at timestamptz,
  reviewed_by text,
  reviewed_at timestamptz,
  result jsonb,
  last_failure jsonb,
  constraint business_action_approvals_pkey primary key (business_id, approval_id)
);
create index if not exists business_action_approvals_pending_idx
  on public.business_action_approvals (business_id, status, created_at)
  where status in ('pending', 'processing');
alter table public.business_action_approvals enable row level security;
alter table public.appointments
  add column if not exists idempotency_key text;
create unique index if not exists appointments_business_idempotency_unique
  on public.appointments (business_id, idempotency_key);
insert into public.conversation_sessions (business_id, channel, channel_user_id, telegram_chat_id, state) values ('barbearia-classica', 'telegram', '111', '111', '{"step":"x"}')
 on conflict (business_id, channel, channel_user_id) do update set state = excluded.state;
insert into public.appointments (business_id, telegram_chat_id, customer_name, service_id, service_name, start_at, end_at, idempotency_key)
 values ('barbearia-classica', '333', 'C', 'corte', 'Corte', '2026-11-21T12:00Z', '2026-11-21T12:45Z', 'k1')
 on conflict (business_id, idempotency_key) do update set customer_name = excluded.customer_name;
do $ensaio$
declare r text; extra text;
begin
select string_agg(ordem || case when ok then ' OK' else ' FALHA(' || resultado || '<>' || esperado || ')' end, '; ' order by ordem) into r from (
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
order by ordem
) p;
select format('sessoes=%s (111 state=%s) clientes=%s agendamentos=%s', (select count(*) from public.conversation_sessions), (select state->>'step' from public.conversation_sessions where channel_user_id = '111'), (select count(*) from public.customers), (select count(*) from public.appointments)) into extra;
raise exception 'ENSAIO (tudo desfeito): % || %', r, extra;
end
$ensaio$;
