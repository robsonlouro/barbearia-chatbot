import { google } from 'googleapis';
import { DateTime } from 'luxon';
import { config } from './config.js';

function getCalendar() {
  if (!config.serviceAccountJson) throw new Error('GOOGLE_SERVICE_ACCOUNT_JSON não configurado.');
  const credentials = JSON.parse(config.serviceAccountJson);
  const auth = new google.auth.GoogleAuth({ credentials, scopes: ['https://www.googleapis.com/auth/calendar'] });
  return google.calendar({ version: 'v3', auth });
}

export async function listBusyEvents(day) {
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

export async function createBooking({ service, start, customerName, chatId }) {
  const calendar = getCalendar();
  const end = start.plus({ minutes: service.duration });
  const response = await calendar.events.insert({
    calendarId: config.calendarId,
    requestBody: {
      summary: `${service.name} — ${customerName}`,
      description: `Agendamento criado pelo bot Telegram. Cliente: ${customerName}. Chat ID: ${chatId}.`,
      start: { dateTime: start.toISO(), timeZone: config.timezone },
      end: { dateTime: end.toISO(), timeZone: config.timezone },
    },
  });
  return { id: response.data.id, htmlLink: response.data.htmlLink };
}
