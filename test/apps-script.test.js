import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

// Executa apps-script/Code.gs com CalendarApp e ContentService falsos.
async function loadScript() {
  const events = [];
  let createdCount = 0;
  const calendar = {
    getName: () => 'Barbearia',
    createEvent(title, start, end, options) {
      const tags = {};
      const id = `evt-${(createdCount += 1)}`;
      const event = {
        title,
        start,
        end,
        description: options.description,
        getId: () => id,
        getTitle: () => title,
        getStartTime: () => start,
        getEndTime: () => end,
        setTag: (key, value) => { tags[key] = value; },
        getTag: (key) => tags[key] ?? null,
        deleteEvent: () => { events.splice(events.indexOf(event), 1); },
      };
      events.push(event);
      return event;
    },
    getEvents: (from, to) => events.filter((event) => event.start < to && event.end > from),
    getEventById: (id) => events.find((event) => event.getId() === id) || null,
  };
  const context = {
    CalendarApp: { getDefaultCalendar: () => calendar, getCalendarById: () => calendar },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: (text) => ({ text, setMimeType() { return this; } }) },
  };
  vm.createContext(context);
  vm.runInContext(await readFile(new URL('../apps-script/Code.gs', import.meta.url), 'utf8'), context);
  const call = (body) => JSON.parse(context.doPost({
    postData: { contents: JSON.stringify({ secret: 'TROQUE-ESTE-SEGREDO-ANTES-DE-PUBLICAR', ...body }) },
  }).text);
  return { call, events };
}

const TAG_A = 'a'.repeat(64);
const TAG_B = 'b'.repeat(64);
const booking = (start, customerTag) => ({
  action: 'createBooking',
  summary: 'Corte — Cliente',
  description: 'Agendamento criado pelo assistente virtual. Cliente: Cliente.',
  start,
  end: start.replace('T10', 'T11'),
  serviceId: 'corte',
  customerTag,
});

test('stores the customer tag and service as hidden event tags', async () => {
  const { call, events } = await loadScript();
  assert.equal(call(booking('2030-01-07T10:00:00.000Z', TAG_A)).ok, true);
  assert.equal(events[0].getTag('customerTag'), TAG_A);
  assert.equal(events[0].getTag('serviceId'), 'corte');
  assert.doesNotMatch(events[0].description, /Chat ID/);
});

test('lists only the events of the requested customer', async () => {
  const { call } = await loadScript();
  call(booking('2030-01-07T10:00:00.000Z', TAG_A));
  call(booking('2030-01-08T10:00:00.000Z', TAG_B));
  call(booking('2030-01-09T10:00:00.000Z', TAG_A));
  call({ action: 'createBooking', summary: 'Bloqueio pessoal', start: '2030-01-10T10:00:00.000Z', end: '2030-01-10T11:00:00.000Z' });

  const result = call({ action: 'listCustomerBookings', customerTag: TAG_A, timeMin: '2030-01-01T00:00:00.000Z', timeMax: '2030-02-01T00:00:00.000Z' });
  assert.equal(result.ok, true);
  assert.deepEqual(result.events.map((event) => event.start), ['2030-01-07T10:00:00.000Z', '2030-01-09T10:00:00.000Z']);
  assert.equal(result.events[0].serviceId, 'corte');
});

test('rejects a malformed tag and a wrong secret', async () => {
  const { call } = await loadScript();
  assert.deepEqual(
    call({ action: 'listCustomerBookings', customerTag: '123', timeMin: '2030-01-01', timeMax: '2030-02-01' }),
    { ok: false, error: 'customerTag inválido' },
  );
  assert.equal(call({ secret: 'errado', action: 'listCustomerBookings', customerTag: TAG_A }).error, 'unauthorized');
});

test('cancels only a future event of the same customer', async () => {
  const { call, events } = await loadScript();
  call(booking('2030-01-07T10:00:00.000Z', TAG_A));
  const id = events[0].getId();

  assert.deepEqual(call({ action: 'cancelCustomerBooking', customerTag: TAG_B, eventId: id }), { ok: false, error: 'not_found' });
  assert.deepEqual(call({ action: 'cancelCustomerBooking', customerTag: TAG_A, eventId: 'nao-existe' }), { ok: false, error: 'not_found' });
  assert.equal(events.length, 1);

  const result = call({ action: 'cancelCustomerBooking', customerTag: TAG_A, eventId: id });
  assert.equal(result.ok, true);
  assert.equal(result.event.start, '2030-01-07T10:00:00.000Z');
  assert.equal(result.event.serviceId, 'corte');
  assert.equal(events.length, 0);
  assert.deepEqual(call({ action: 'cancelCustomerBooking', customerTag: TAG_A, eventId: id }), { ok: false, error: 'not_found' });
});

test('refuses to cancel an event that already started', async () => {
  const { call, events } = await loadScript();
  call(booking('2020-01-07T10:00:00.000Z', TAG_A));
  assert.deepEqual(call({ action: 'cancelCustomerBooking', customerTag: TAG_A, eventId: events[0].getId() }), { ok: false, error: 'already_started' });
  assert.equal(events.length, 1);
});
