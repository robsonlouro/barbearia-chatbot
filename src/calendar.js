import { google } from 'googleapis';
import { DateTime } from 'luxon';
import { config } from './config.js';
import { upsertAppointment, markAppointmentCancelled } from './db.js';
import { SERVICES } from './services.js';

function getCalendar() {
  if (!config.serviceAccountJson) throw new Error('GOOGLE_SERVICE_ACCOUNT_JSON não configurado.');
  const credentials = JSON.parse(config.serviceAccountJson);
  const auth = new google.auth.GoogleAuth({ credentials, scopes: ['https://www.googleapis.com/auth/calendar'] });
  return google.calendar({ version: 'v3', auth });
}

async function appsScriptRequest(body) {
  const response = await fetch(config.appsScriptUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...body, secret: config.appsScriptSecret }),
  });
  if (!response.ok) throw new Error(`Apps Script HTTP ${response.status}`);
  const data = await response.json();
  if (!data.ok) throw new Error(data.error || 'Erro no Apps Script');
  return data;
}

export async function listBusyEvents(day) {
  if (config.appsScriptUrl) {
    const result = await appsScriptRequest({
      action: 'listBusyEvents',
      timeMin: day.startOf('day').toUTC().toISO(),
      timeMax: day.endOf('day').toUTC().toISO(),
    });
    return (result.events || []).map((event) => ({
      start: DateTime.fromISO(event.start, { zone: config.timezone }),
      end: DateTime.fromISO(event.end, { zone: config.timezone }),
    }));
  }
  const calendar = getCalendar();
  const response = await calendar.events.list({
    calendarId: config.calendarId,
    timeMin: day.startOf('day').toUTC().toISO(),
    timeMax: day.endOf('day').toUTC().toISO(),
    singleEvents: true,
    orderBy: 'startTime',
  });
  return (response.data.items || []).filter((event) => event.status !== 'cancelled').map((event) => ({
    start: DateTime.fromISO(event.start.dateTime || event.start.date, { zone: config.timezone }),
    end: DateTime.fromISO(event.end.dateTime || event.end.date, { zone: config.timezone }),
  }));
}

export function buildSlots(day, duration, busyEvents) {
  const [openHour, openMinute] = config.openingTime.split(':').map(Number);
  const [closeHour, closeMinute] = config.closingTime.split(':').map(Number);
  let cursor = day.set({ hour: openHour, minute: openMinute, second: 0, millisecond: 0 });
  const closing = day.set({ hour: closeHour, minute: closeMinute, second: 0, millisecond: 0 });
  const slots = [];
  while (cursor.plus({ minutes: duration }) <= closing) {
    const end = cursor.plus({ minutes: duration });
    const overlaps = busyEvents.some((event) => cursor < event.end && end > event.start);
    if (!overlaps && cursor > DateTime.now().setZone(config.timezone)) slots.push(cursor);
    cursor = cursor.plus({ minutes: config.slotInterval });
  }
  return slots;
}

// A agenda é a fonte da verdade e o evento já foi criado: uma falha no registro
// auxiliar do Supabase (indisponível, ou horário ainda marcado lá porque o barbeiro
// apagou o evento direto na agenda) não pode fazer o cliente achar que não marcou.
async function recordAppointment(appointment) {
  try {
    await upsertAppointment(appointment);
  } catch (error) {
    console.error('Falha ao registrar agendamento no Supabase (o evento está na agenda):', error?.message);
  }
}

// O ID do contato não vai para a agenda: a etiqueta HMAC liga o evento ao cliente.
const bookingDescription = (customerName) => `Agendamento criado pelo assistente virtual. Cliente: ${customerName}.`;

export async function createBooking({ service, start, customerName, chatId, customerTag = null }) {
  const end = start.plus({ minutes: service.duration });
  if (config.appsScriptUrl) {
    const booking = await appsScriptRequest({
      action: 'createBooking',
      summary: `${service.name} — ${customerName}`,
      description: bookingDescription(customerName),
      start: start.toISO(),
      end: end.toISO(),
      serviceId: service.id,
      ...(customerTag ? { customerTag } : {}),
    });
    await recordAppointment({ chatId, customerName, service, start, end, calendarEventId: booking.id });
    return booking;
  }
  const calendar = getCalendar();
  const response = await calendar.events.insert({
    calendarId: config.calendarId,
    requestBody: {
      summary: `${service.name} — ${customerName}`,
      description: bookingDescription(customerName),
      start: { dateTime: start.toISO(), timeZone: config.timezone },
      end: { dateTime: end.toISO(), timeZone: config.timezone },
      extendedProperties: { private: { serviceId: service.id, ...(customerTag ? { customerTag } : {}) } },
    },
  });
  await recordAppointment({ chatId, customerName, service, start, end, calendarEventId: response.data.id });
  return { id: response.data.id, htmlLink: response.data.htmlLink };
}

// Agendamentos futuros de um cliente, lidos da agenda (fonte da verdade) pela etiqueta.
export async function listUpcomingBookings(customerTag, { days = 90 } = {}) {
  if (!/^[0-9a-f]{64}$/.test(String(customerTag || ''))) throw new Error('A consulta de agendamentos não está configurada.');
  const now = DateTime.now().setZone(config.timezone);
  const from = now.toUTC().toISO();
  const to = now.plus({ days }).toUTC().toISO();
  let events;
  if (config.appsScriptUrl) {
    events = (await appsScriptRequest({ action: 'listCustomerBookings', customerTag, timeMin: from, timeMax: to })).events || [];
  } else {
    const response = await getCalendar().events.list({
      calendarId: config.calendarId, timeMin: from, timeMax: to, singleEvents: true, orderBy: 'startTime',
      privateExtendedProperty: [`customerTag=${customerTag}`],
    });
    events = (response.data.items || []).filter((event) => event.status !== 'cancelled').map((event) => ({
      id: event.id,
      start: event.start.dateTime || event.start.date,
      end: event.end.dateTime || event.end.date,
      serviceId: event.extendedProperties?.private?.serviceId,
    }));
  }
  return events
    .map(toCustomerBooking)
    .filter((booking) => booking.start.isValid && booking.end > now)
    .sort((a, b) => a.start.toMillis() - b.start.toMillis());
}

function toCustomerBooking(event) {
  return {
    id: event.id,
    start: DateTime.fromISO(event.start, { zone: config.timezone }),
    end: DateTime.fromISO(event.end, { zone: config.timezone }),
    serviceName: SERVICES.find((service) => service.id === event.serviceId)?.name || 'Agendamento',
  };
}

// not_found cobre tanto evento inexistente quanto evento de outra pessoa.
export class BookingCancellationError extends Error {
  constructor(code) {
    super(code);
    this.name = 'BookingCancellationError';
    this.code = code;
  }
}

// Cancela um agendamento futuro do próprio cliente; a etiqueta é conferida na agenda.
export async function cancelCustomerBooking(customerTag, eventId) {
  if (!/^[0-9a-f]{64}$/.test(String(customerTag || ''))) throw new Error('A consulta de agendamentos não está configurada.');
  if (!eventId) throw new BookingCancellationError('not_found');
  let cancelled;
  if (config.appsScriptUrl) {
    try {
      cancelled = (await appsScriptRequest({ action: 'cancelCustomerBooking', customerTag, eventId: String(eventId) })).event;
    } catch (error) {
      if (['not_found', 'already_started'].includes(error.message)) throw new BookingCancellationError(error.message);
      throw error;
    }
  } else {
    const calendar = getCalendar();
    let event;
    try {
      event = (await calendar.events.get({ calendarId: config.calendarId, eventId: String(eventId) })).data;
    } catch (error) {
      if ([404, 410].includes(error?.code ?? error?.status)) throw new BookingCancellationError('not_found');
      throw error;
    }
    if (event.status === 'cancelled' || event.extendedProperties?.private?.customerTag !== customerTag) throw new BookingCancellationError('not_found');
    const start = event.start.dateTime || event.start.date;
    if (DateTime.fromISO(start) <= DateTime.now()) throw new BookingCancellationError('already_started');
    await calendar.events.delete({ calendarId: config.calendarId, eventId: event.id });
    cancelled = { id: event.id, start, end: event.end.dateTime || event.end.date, serviceId: event.extendedProperties?.private?.serviceId };
  }
  // O registro no Supabase é auxiliar: a agenda já foi alterada, então uma falha aqui só é registrada.
  await markAppointmentCancelled(cancelled.id).catch((error) => console.error('Falha ao marcar cancelamento no Supabase:', error?.message));
  return toCustomerBooking(cancelled);
}
