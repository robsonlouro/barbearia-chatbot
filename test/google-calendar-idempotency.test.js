import test from 'node:test';
import assert from 'node:assert/strict';
import { googleCalendarEventId, insertGoogleCalendarEvent } from '../src/google-calendar-idempotency.js';

function calendarDouble() {
  const events = new Map();
  const calls = [];
  return {
    calls,
    events: {
      async insert({ calendarId, requestBody }) {
        calls.push({ method: 'insert', calendarId, id: requestBody.id });
        if (events.has(requestBody.id)) {
          const error = new Error('already exists');
          error.code = 409;
          throw error;
        }
        events.set(requestBody.id, structuredClone(requestBody));
        return { data: structuredClone(requestBody) };
      },
      async get({ calendarId, eventId }) {
        calls.push({ method: 'get', calendarId, id: eventId });
        return { data: structuredClone(events.get(eventId)) };
      },
    },
  };
}

const request = (calendar, idempotencyKey = 'approval-1') => insertGoogleCalendarEvent({
  calendar,
  calendarId: 'calendar-1',
  businessId: 'barbearia-classica',
  idempotencyKey,
  requestBody: { summary: 'Corte às 9h' },
});

test('uses a stable event ID scoped by business and idempotency key', () => {
  const first = googleCalendarEventId('barbearia-classica', 'approval-1');
  assert.equal(first, googleCalendarEventId('barbearia-classica', 'approval-1'));
  assert.match(first, /^[0-9a-f]{64}$/);
  assert.notEqual(first, googleCalendarEventId('pizzaria-centro', 'approval-1'));
});

test('recovers the existing matching event after a repeated insert', async () => {
  const calendar = calendarDouble();
  const created = await request(calendar);
  const replayed = await request(calendar);

  assert.equal(replayed.id, created.id);
  assert.deepEqual(calendar.calls.map(({ method }) => method), ['insert', 'insert', 'get']);
  assert.equal(calendar.calls[0].id, calendar.calls[1].id);
  assert.equal(calendar.calls[1].id, calendar.calls[2].id);
});

test('does not accept a conflicting event with a different business or key', async () => {
  const calendar = calendarDouble();
  await request(calendar);
  calendar.events.get = async () => ({
    data: { extendedProperties: { private: { businessId: 'outro-negocio', idempotencyKey: 'outra-chave' } } },
  });
  await assert.rejects(() => request(calendar), /não corresponde à chave idempotente/);
});

test('does not retry errors other than an event ID conflict', async () => {
  const calendar = calendarDouble();
  let reads = 0;
  calendar.events.insert = async () => { throw new Error('network timeout'); };
  calendar.events.get = async () => { reads += 1; return { data: {} }; };

  await assert.rejects(() => request(calendar), /network timeout/);
  assert.equal(reads, 0);
});
