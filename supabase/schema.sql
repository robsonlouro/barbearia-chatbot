create extension if not exists pgcrypto;
create extension if not exists btree_gist;

-- A identidade da sessão é composta por negócio + canal + identificador externo.
-- telegram_chat_id é mantido para compatibilidade com dados e consultas antigas.
create table if not exists public.conversation_sessions (
  business_id text not null,
  telegram_chat_id text,
  channel text not null default 'telegram',
  channel_user_id text not null,
  state jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

-- Migração aditiva para instalações que ainda usam telegram_chat_id como chave primária.
alter table public.conversation_sessions add column if not exists business_id text;
alter table public.conversation_sessions add column if not exists channel text;
alter table public.conversation_sessions add column if not exists channel_user_id text;
update public.conversation_sessions set business_id = 'barbearia-classica' where business_id is null;
update public.conversation_sessions set channel = 'telegram' where channel is null;
update public.conversation_sessions set channel_user_id = telegram_chat_id where channel_user_id is null;
alter table public.conversation_sessions alter column business_id set not null;
alter table public.conversation_sessions alter column channel set default 'telegram';
alter table public.conversation_sessions alter column channel set not null;
alter table public.conversation_sessions alter column channel_user_id set not null;
alter table public.conversation_sessions alter column telegram_chat_id drop not null;

do $$
begin
  if exists (
    select 1 from pg_constraint
    where conrelid = 'public.conversation_sessions'::regclass
      and contype = 'p'
  ) then
    alter table public.conversation_sessions drop constraint conversation_sessions_pkey;
  end if;
end $$;

alter table public.conversation_sessions
  add constraint conversation_sessions_pkey primary key (business_id, channel, channel_user_id);

create table if not exists public.customers (
  id uuid primary key default gen_random_uuid(),
  business_id text not null,
  telegram_chat_id text,
  name text not null,
  phone text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint customers_business_chat_unique unique (business_id, telegram_chat_id)
);

alter table public.customers add column if not exists business_id text;
update public.customers set business_id = 'barbearia-classica' where business_id is null;
alter table public.customers alter column business_id set not null;
alter table public.customers drop constraint if exists customers_telegram_chat_id_key;
alter table public.customers drop constraint if exists customers_business_chat_unique;
alter table public.customers add constraint customers_business_chat_unique unique (business_id, telegram_chat_id);

create table if not exists public.appointments (
  id uuid primary key default gen_random_uuid(),
  business_id text not null,
  telegram_chat_id text not null,
  customer_name text not null,
  service_id text not null,
  service_name text not null,
  start_at timestamptz not null,
  end_at timestamptz not null,
  status text not null default 'confirmed' check (status in ('pending', 'confirmed', 'cancelled')),
  google_event_id text,
  idempotency_key text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint appointments_valid_range check (end_at > start_at)
);

alter table public.appointments add column if not exists business_id text;
update public.appointments set business_id = 'barbearia-classica' where business_id is null;
alter table public.appointments alter column business_id set not null;
alter table public.appointments add column if not exists idempotency_key text;
create unique index if not exists appointments_business_idempotency_unique
  on public.appointments (business_id, idempotency_key);

create index if not exists appointments_start_idx on public.appointments (start_at);
create index if not exists appointments_chat_idx on public.appointments (telegram_chat_id);

alter table public.appointments drop constraint if exists appointments_no_overlap;
alter table public.appointments add constraint appointments_no_overlap
  exclude using gist (business_id with =, tstzrange(start_at, end_at, '[)') with &&)
  where (status in ('pending', 'confirmed'));

alter table public.conversation_sessions enable row level security;
alter table public.customers enable row level security;
alter table public.appointments enable row level security;

-- O bot usa a chave service_role exclusivamente no Render. Ela ignora RLS;
-- nenhum segredo deve ser colocado no código do repositório.


-- Solicitações para ações que exigem aprovação humana.
-- Acesso somente pelo serviço do bot com service_role; nunca expor essa chave ao cliente.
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
