import { createHash } from 'node:crypto';

function requireText(value, field) {
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`${field} deve ser um texto não vazio.`);
  return value.trim();
}

export function googleCalendarEventId(businessId, idempotencyKey) {
  const scopedBusinessId = requireText(businessId, 'businessId');
  const key = requireText(idempotencyKey, 'idempotencyKey');
  // Hexadecimal uses only characters accepted by Google Calendar's event ID format.
  return createHash('sha256').update(`${scopedBusinessId}: ${key}`).digest('hex');
}

function isAlreadyExists(error) {
  return error?.code === 409 || error?.status === 409 || error?.response?.status === 409;
}

export async function insertGoogleCalendarEvent({ calendar, calendarId, businessId, idempotencyKey, requestBody }) {
  if (typeof calendar?.events?.insert !== 'function' || typeof calendar?.events?.get !== 'function') {
    throw new Error('Adaptador Google Calendar inválido para inserção idempotente.');
  }
  const scopedBusinessId = requireText(businessId, 'businessId');
  const key = idempotencyKey == null ? null : requireText(idempotencyKey, 'idempotencyKey');
  if (!key) {
    const response = await calendar.events.insert({ calendarId, requestBody });
    return response.data;
  }

  const eventId = googleCalendarEventId(scopedBusinessId, key);
  const event = {
    ...requestBody,
    id: eventId,
    extendedProperties: {
      ...requestBody.extendedProperties,
      private: {
        ...requestBody.extendedProperties?.private,
        businessId: scopedBusinessId,
        idempotencyKey: key,
      },
    },
  };
  try {
    const response = await calendar.events.insert({ calendarId, requestBody: event });
    return response.data;
  } catch (error) {
    if (!isAlreadyExists(error)) throw error;
    const existing = await calendar.events.get({ calendarId, eventId });
    const stored = existing.data;
    if (stored.extendedProperties?.private?.businessId !== scopedBusinessId ||
        stored.extendedProperties?.private?.idempotencyKey !== key) {
      throw new Error('O evento existente não corresponde à chave idempotente solicitada.');
    }
    return stored;
  }
}
