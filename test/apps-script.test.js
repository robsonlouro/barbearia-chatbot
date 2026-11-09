import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

// Executa apps-script/Code.gs com CalendarApp e ContentService falsos.
async function loadScript() {
  const events = [];
  const calendar = {
    getName: () => 'Barbearia',
    createEvent(title, start, end, options) {
      const tags = {};
      const event = {
        title,
        start,
        end,
        description: options.description,
        getId: () => `evt-${events.length}`,
        getTitle: () => title,
        getStartTime: () => start,
        getEndTime: () => end,
        setTag: (key, value) => { tags[key] = value; },
        getTag: (key) => tags[key] ?? null,
      };
      events.push(event);
      return event;
    },
    getEvents: (from, to) => events.filter((event) => event.start < to && event.end > from),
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
