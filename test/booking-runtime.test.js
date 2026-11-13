import test from 'node:test';
import assert from 'node:assert/strict';
import { DateTime } from 'luxon';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createBusinessRuntime } from '../src/business-runtime.js';
import { createBookingService } from '../src/booking-service.js';
import { formatDate, parseDate } from '../src/date.js';

const configPath = fileURLToPath(new URL('../businesses/barbearia-classica.v1.json', import.meta.url));
const readConfig = async () => JSON.parse(await readFile(configPath, 'utf8'));

function nextWeekday(weekday, timezone) {
  const today = DateTime.now().setZone(timezone).startOf('day');
  const daysAhead = (weekday - today.weekday + 7) % 7 || 7;
  return today.plus({ days: daysAhead });
}

function makeCalendar(calls) {
  return {
    async listBusyEvents(day, runtime) {
      calls.push({ method: 'listBusyEvents', businessId: runtime.businessId });
      return [];
    },
    buildSlots(day, duration, busyEvents, runtime) {
      calls.push({ method: 'buildSlots', businessId: runtime.businessId, duration });
      const [hour, minute] = runtime.schedule.openingTime.split(':').map(Number);
      return [day.set({ hour, minute, second: 0, millisecond: 0 })];
    },
    async createBooking({ service }, runtime) {
      calls.push({ method: 'createBooking', businessId: runtime.businessId, serviceId: service.id });
      return { id: `${runtime.businessId}:${service.id}` };
    },
  };
}

test('date parsing and formatting use the supplied business locale and time zone', async () => {
  const barberConfig = await readConfig();
  const salonConfig = structuredClone(barberConfig);
  salonConfig.id = 'barbearia-oeste';
  salonConfig.displayName = 'Barbearia Oeste';
  salonConfig.locale = 'en-US';
  salonConfig.currency = 'USD';
  salonConfig.timezone = 'America/New_York';

  const barber = createBusinessRuntime(barberConfig);
  const salon = createBusinessRuntime(salonConfig);
  const barberToday = parseDate('hoje', barber);
  const salonToday = parseDate('hoje', salon);

  assert.equal(barberToday.zoneName, 'America/Sao_Paulo');
  assert.equal(salonToday.zoneName, 'America/New_York');
  assert.notEqual(formatDate(barberToday, barber), formatDate(salonToday, salon));
});

test('booking operations keep schedules and catalogs isolated by business runtime', async () => {
  const barberConfig = await readConfig();
  const salonConfig = structuredClone(barberConfig);
  salonConfig.id = 'barbearia-oeste';
  salonConfig.displayName = 'Barbearia Oeste';
  salonConfig.timezone = 'America/New_York';
  salonConfig.schedule = {
    openingTime: '10:00',
    closingTime: '20:00',
    slotIntervalMinutes: 15,
    closedWeekdays: [1],
  };
  salonConfig.messages.closedDay = 'Fechado às segundas.';
  salonConfig.catalog.services = [
    { id: 'corte-oeste', name: 'Corte Oeste', durationMinutes: 60, price: 55, aliases: ['corte oeste'] },
  ];

  const barber = createBusinessRuntime(barberConfig);
  const salon = createBusinessRuntime(salonConfig);
  const calls = [];
  const barberBooking = createBookingService({ runtime: barber, calendar: makeCalendar(calls) });
  const salonBooking = createBookingService({ runtime: salon, calendar: makeCalendar(calls) });

  const barberTuesday = nextWeekday(2, barber.timezone);
  const salonTuesday = nextWeekday(2, salon.timezone);
  const barberAvailability = await barberBooking.getAvailableSlots({ serviceId: 'corte', date: barberTuesday });
  const salonAvailability = await salonBooking.getAvailableSlots({ serviceId: 'corte-oeste', date: salonTuesday });

  assert.equal(barberAvailability.service.duration, 45);
  assert.equal(barberAvailability.slots[0].hour, 9);
  assert.equal(salonAvailability.service.duration, 60);
  assert.equal(salonAvailability.slots[0].hour, 10);
  assert.equal(barberBooking.validateBookingDate(nextWeekday(1, barber.timezone)), null);
  assert.equal(salonBooking.validateBookingDate(nextWeekday(1, salon.timezone)), 'Fechado às segundas.');

  const confirmed = await barberBooking.confirmBooking({
    serviceId: 'corte',
    start: barberAvailability.slots[0],
    customerName: 'Cliente',
    chatId: '123',
  });
  assert.equal(confirmed.booking.id, 'barbearia-classica:corte');
  assert.ok(calls.filter((call) => call.businessId === 'barbearia-oeste').every((call) => call.duration === undefined || call.duration === 60));
});

test('passes the approval idempotency key to the calendar adapter', async () => {
  const config = await readConfig();
  const runtime = createBusinessRuntime(config);
  let receivedKey;
  const calendar = {
    async listBusyEvents() { return []; },
    buildSlots(day, duration) {
      const start = nextWeekday(2, runtime.timezone).set({ hour: 9, minute: 0 });
      return [start];
    },
    async createBooking({ idempotencyKey }) {
      receivedKey = idempotencyKey;
      return { id: 'event-idempotent' };
    },
  };
  const bookingService = createBookingService({ runtime, calendar });
  const start = nextWeekday(2, runtime.timezone).set({ hour: 9, minute: 0 });

  await bookingService.confirmBooking({
    serviceId: 'corte',
    start,
    customerName: 'Cliente',
    chatId: 'customer-1',
    idempotencyKey: 'approval-123',
  });

  assert.equal(receivedKey, 'approval-123');
});

test('marks pre-write availability failures safe for approval retry', async () => {
  const config = await readConfig();
  const runtime = createBusinessRuntime(config);
  let createCalls = 0;
  const calendar = {
    async listBusyEvents() { throw new Error('availability service unavailable'); },
    buildSlots() { return []; },
    async createBooking() { createCalls += 1; return { id: 'must-not-exist' }; },
  };
  const bookingService = createBookingService({ runtime, calendar });
  const future = nextWeekday(2, runtime.timezone).set({ hour: 9, minute: 0 });

  await assert.rejects(
    () => bookingService.confirmBooking({
      serviceId: 'corte',
      start: future,
      customerName: 'Cliente',
      chatId: 'chat-1',
      idempotencyKey: 'approval-1',
    }),
    (error) => error.message === 'availability service unavailable' && error.safeToRetry === true,
  );
  assert.equal(createCalls, 0);
});
