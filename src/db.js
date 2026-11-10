import { createClient } from '@supabase/supabase-js';
import { config } from './config.js';

export const supabase = config.supabaseUrl && config.supabaseServiceKey
  ? createClient(config.supabaseUrl, config.supabaseServiceKey, { auth: { persistSession: false } })
  : null;

export function databaseEnabled() { return Boolean(supabase); }

export async function upsertAppointment({ chatId, customerName, service, start, end, calendarEventId = null }) {
  if (!supabase) return null;
  const { data, error } = await supabase.from('appointments').insert({
    telegram_chat_id: String(chatId),
    customer_name: customerName,
    service_id: service.id,
    service_name: service.name,
    start_at: start.toISO(),
    end_at: end.toISO(),
    status: 'confirmed',
    google_event_id: calendarEventId,
  }).select('id').single();
  if (error) throw new Error(`Supabase appointments: ${error.message}`);
  return data;
}

export async function markAppointmentCancelled(calendarEventId) {
  if (!supabase || !calendarEventId) return;
  const { error } = await supabase.from('appointments')
    .update({ status: 'cancelled', updated_at: new Date().toISOString() })
    .eq('google_event_id', calendarEventId);
  if (error) throw new Error(`Supabase appointments: ${error.message}`);
}
