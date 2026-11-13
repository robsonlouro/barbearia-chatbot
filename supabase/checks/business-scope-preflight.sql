-- Somente leitura. Execute antes da migração de business_id.
-- As consultas mostram volume e IDs explícitos, mas não conseguem provar sozinhas
-- a qual empresa pertencem registros antigos sem business_id.
select 'conversation_sessions' as table_name, count(*) as row_count
from public.conversation_sessions;

select count(*) as telegram_rows,
       count(distinct telegram_chat_id) as distinct_contacts
from public.conversation_sessions;

select count(*) as rows_with_non_barbershop_business_metadata
from public.conversation_sessions
where state ? 'businessId'
  and state->>'businessId' <> 'barbearia-classica';

select 'customers' as table_name, count(*) as row_count
from public.customers;

select 'appointments' as table_name, count(*) as row_count
from public.appointments;

-- Pare e ajuste o backfill se o ambiente já foi usado por outro negócio.
-- Confirme também com o responsável pelo ambiente que as tabelas acima
-- pertencem somente à barbearia-classica.
