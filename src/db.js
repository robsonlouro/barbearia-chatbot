import { createClient } from '@supabase/supabase-js';
import { config } from './config.js';
import { BUSINESS } from './business.js';

export const supabase = config.supabaseUrl && config.supabaseServiceKey
  ? createClient(config.supabaseUrl, config.supabaseServiceKey, { auth: { persistSession: false } })
  : null;

export function databaseEnabled() { return Boolean(supabase); }

export async function upsertAppointment({ businessId = BUSINESS.id, chatId, customerName, service, start, end, calendarEventId = null }) {
  if (!supabase) return null;
  const { data, error } = await supabase.from('appointments').insert({
    business_id: businessId,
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
