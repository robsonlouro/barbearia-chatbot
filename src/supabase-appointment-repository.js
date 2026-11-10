function requireText(value, field) {
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`${field} deve ser um texto não vazio.`);
  return value.trim();
}

export function createSupabaseAppointmentRepository(client) {
  if (typeof client?.from !== 'function') throw new Error('Cliente Supabase inválido.');

  async function upsert(appointment) {
    const row = {
      business_id: requireText(appointment.businessId, 'businessId'),
      telegram_chat_id: requireText(String(appointment.chatId ?? ''), 'chatId'),
      customer_name: requireText(appointment.customerName, 'customerName'),
      service_id: requireText(appointment.service?.id, 'service.id'),
      service_name: requireText(appointment.service?.name, 'service.name'),
      start_at: appointment.start?.toISO?.(),
      end_at: appointment.end?.toISO?.(),
      status: 'confirmed',
      google_event_id: appointment.calendarEventId || null,
    };
    if (!row.start_at || !row.end_at) throw new Error('start e end devem ser datas válidas.');

    const key = appointment.idempotencyKey;
    if (key !== undefined && key !== null) {
      row.idempotency_key = requireText(key, 'idempotencyKey');
      const { data, error } = await client
        .from('appointments')
        .upsert(row, { onConflict: 'business_id,idempotency_key' })
        .select('id')
        .single();
      if (error) throw new Error(`Supabase appointments (idempotent upsert): ${error.message}`);
      return data;
    }

    const { data, error } = await client
      .from('appointments')
      .insert(row)
      .select('id')
      .single();
    if (error) throw new Error(`Supabase appointments: ${error.message}`);
    return data;
  }

  // Marca como cancelado o registro de um evento apagado da agenda.
  async function markCancelled({ businessId, calendarEventId }) {
    if (!calendarEventId) return;
    const { error } = await client
      .from('appointments')
      .update({ status: 'cancelled', updated_at: new Date().toISOString() })
      .eq('business_id', requireText(businessId, 'businessId'))
      .eq('google_event_id', calendarEventId);
    if (error) throw new Error(`Supabase appointments (cancel): ${error.message}`);
  }

  return Object.freeze({ upsert, markCancelled });
}
