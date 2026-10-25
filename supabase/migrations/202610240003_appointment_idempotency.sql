-- Gives externally created appointments a stable per-business retry key.
-- Prepared for review only; do not apply automatically.
begin;

alter table public.appointments
  add column if not exists idempotency_key text;

create unique index if not exists appointments_business_idempotency_unique
  on public.appointments (business_id, idempotency_key);

commit;
