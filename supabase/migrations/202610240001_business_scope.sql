-- Escopa sessões e dados operacionais por negócio.
-- Dados legados pertencem à configuração única anterior: barbearia-classica.
-- Antes de aplicar, conferir contagens e o escopo real dos dados em cada tabela.
-- Se o banco já recebeu dados de outra empresa, interromper e adaptar o backfill.
-- Preparar/revisar antes da aplicação; não executar como parte da CI.
begin;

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

commit;
