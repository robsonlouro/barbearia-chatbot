-- Somente leitura. Execute depois da migração de business_id.
select 'conversation_sessions' as table_name,
       count(*) filter (where business_id is null) as rows_without_business
from public.conversation_sessions
union all
select 'customers',
       count(*) filter (where business_id is null)
from public.customers
union all
select 'appointments',
       count(*) filter (where business_id is null)
from public.appointments;

select 'conversation_sessions' as table_name, business_id, count(*) as row_count
from public.conversation_sessions
group by business_id
union all
select 'customers', business_id, count(*)
from public.customers
group by business_id
union all
select 'appointments', business_id, count(*)
from public.appointments
group by business_id
order by table_name, business_id;

select business_id, channel, channel_user_id, count(*) as duplicate_count
from public.conversation_sessions
group by business_id, channel, channel_user_id
having count(*) > 1;

select count(*) as overlapping_active_appointments
from public.appointments a
join public.appointments b
  on a.id < b.id
 and a.business_id = b.business_id
 and tstzrange(a.start_at, a.end_at, '[)') && tstzrange(b.start_at, b.end_at, '[)')
where a.status in ('pending', 'confirmed')
  and b.status in ('pending', 'confirmed');
