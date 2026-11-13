import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DateTime } from 'luxon';
import { createBusinessRuntime } from '../src/business-runtime.js';
import { createBookingService } from '../src/booking-service.js';

const runtime = createBusinessRuntime(JSON.parse(await readFile(new URL('../businesses/barbearia-classica.v1.json', import.meta.url), 'utf8')));
const TAG = 'a'.repeat(64);

function service({ bookings = [], calls = [] } = {}) {
  return createBookingService({
    runtime,
    calendar: {
      listBusyEvents: async () => [],
      buildSlots: () => [],
      createBooking: async (booking) => { calls.push(booking); return { id: 'evt' }; },
      listCustomerBookings: async (query) => { calls.push(query); return bookings; },
    },
  });
}

test('lists upcoming bookings in order, with service names and without past ones', async () => {
  const now = DateTime.now().setZone(runtime.timezone);
  const at = (days, hour) => now.plus({ days }).set({ hour, minute: 0, second: 0, millisecond: 0 });
  const calls = [];
  const bookings = await service({
    calls,
    bookings: [
      { id: '2', start: at(3, 10), end: at(3, 11), serviceId: 'barba' },
      { id: 'old', start: at(-2, 10), end: at(-2, 11), serviceId: 'corte' },
      { id: '1', start: at(1, 9), end: at(1, 10), serviceId: 'corte' },
      { id: '3', start: at(5, 9), end: at(5, 10), serviceId: 'removido-do-catalogo' },
    ],
  }).listUpcomingBookings({ customerTag: TAG });

  assert.deepEqual(bookings.map((b) => b.id), ['1', '2', '3']);
  assert.deepEqual(bookings.map((b) => b.serviceName), ['Corte masculino', 'Barba', 'Agendamento']);
  assert.equal(calls[0].customerTag, TAG);
  assert.ok(calls[0].to > calls[0].from);
});

test('refuses to list without a tag or with an adapter that cannot list', async () => {
  await assert.rejects(service().listUpcomingBookings({ customerTag: null }), /não está configurada/);
  const noList = createBookingService({ runtime, calendar: { listBusyEvents: async () => [], buildSlots: () => [], createBooking: async () => ({}) } });
  await assert.rejects(noList.listUpcomingBookings({ customerTag: TAG }), /não lista/);
});

test('passes the customer tag to the calendar when booking', async () => {
  const calls = [];
  // Daqui a dois dias, pulando o domingo, que é fechado na configuração.
  let start = DateTime.now().setZone(runtime.timezone).plus({ days: 2 }).startOf('day').set({ hour: 10 });
  if (start.weekday === 7) start = start.plus({ days: 1 });
  const svc = createBookingService({
    runtime,
    calendar: {
      listBusyEvents: async () => [],
      buildSlots: () => [start],
      createBooking: async (booking) => { calls.push(booking); return { id: 'evt' }; },
    },
  });
  await svc.confirmBooking({ serviceId: 'corte', start, customerName: 'Cliente', chatId: '1', customerTag: TAG });
  assert.equal(calls[0].customerTag, TAG);
});
