-- Apaga a cópia de segurança feita antes da migração de 13/11/2026.
-- Rodar só depois de 20/11/2026 e se a produção seguir estável.
-- Antes, confira que a produção tem os mesmos agendamentos (ou mais):
--   select count(*) from public.appointments;  -- era 4 em 13/11
drop table if exists backup.conversation_sessions_20261113;
drop table if exists backup.customers_20261113;
drop table if exists backup.appointments_20261113;
drop schema if exists backup;
