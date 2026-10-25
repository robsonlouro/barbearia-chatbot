-- Stores human approvals for operational actions.
-- This migration is prepared for review only and must not be applied automatically.
begin;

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

-- The bot accesses this table only through the server-side service_role client.
-- Do not add public policies or expose the service key to channel clients.

commit;
