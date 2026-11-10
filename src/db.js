import { createClient } from '@supabase/supabase-js';
import { config } from './config.js';
import { BUSINESS } from './business.js';
import { createSupabaseAppointmentRepository } from './supabase-appointment-repository.js';

export const supabase = config.supabaseUrl && config.supabaseServiceKey
  ? createClient(config.supabaseUrl, config.supabaseServiceKey, { auth: { persistSession: false } })
  : null;

const appointmentRepository = supabase
  ? createSupabaseAppointmentRepository(supabase)
  : null;

export function databaseEnabled() { return Boolean(supabase); }

export async function upsertAppointment({
  businessId = BUSINESS.id,
  chatId,
  customerName,
  service,
  start,
  end,
  calendarEventId = null,
  idempotencyKey,
}) {
  if (!appointmentRepository) return null;
  return appointmentRepository.upsert({
    businessId,
    chatId,
    customerName,
    service,
    start,
    end,
    calendarEventId,
    idempotencyKey,
  });
}

export async function markAppointmentCancelled({ businessId = BUSINESS.id, calendarEventId }) {
  if (!appointmentRepository) return;
  await appointmentRepository.markCancelled({ businessId, calendarEventId });
}
