import test from 'node:test';
import assert from 'node:assert/strict';
import { createSupabaseAppointmentRepository } from '../src/supabase-appointment-repository.js';

function fakeClient() {
  const rows = new Map();
  const operations = [];
  let nextId = 1;
  return {
    rows,
    operations,
    from(table) {
      const operation = { table };
      operations.push(operation);
      const builder = {
        insert(row) { operation.action = 'insert'; operation.row = structuredClone(row); return builder; },
        upsert(row, options) { operation.action = 'upsert'; operation.row = structuredClone(row); operation.options = options; return builder; },
        select(columns) { operation.columns = columns; return builder; },
        single() {
          const key = operation.row.idempotency_key
            ? JSON.stringify([operation.row.business_id, operation.row.idempotency_key])
            : null;
          let record;
          if (operation.action === 'upsert' && rows.has(key)) {
            record = rows.get(key);
            Object.assign(record, operation.row);
          } else {
            record = { ...operation.row, id: `appointment-${nextId++}` };
            if (key) rows.set(key, record);
          }
          return Promise.resolve({ data: { id: record.id }, error: null });
        },
      };
      return builder;
    },
  };
}

function appointment(overrides = {}) {
  return {
    businessId: 'barbearia-classica',
    chatId: 'customer-1',
    customerName: 'Cliente',
    service: { id: 'corte', name: 'Corte masculino' },
    start: { toISO: () => '2026-10-26T09:00:00-03:00' },
    end: { toISO: () => '2026-10-26T09:45:00-03:00' },
    calendarEventId: 'event-1',
    idempotencyKey: 'approval-1',
    ...overrides,
  };
}

test('upserts by business and idempotency key so retries return the same appointment', async () => {
  const client = fakeClient();
  const repository = createSupabaseAppointmentRepository(client);

  const first = await repository.upsert(appointment());
  const second = await repository.upsert(appointment({ customerName: 'Atualizado' }));

  assert.equal(first.id, second.id);
  assert.equal(client.rows.size, 1);
  assert.deepEqual(client.operations[0].options, { onConflict: 'business_id,idempotency_key' });
  assert.equal(client.operations[0].row.idempotency_key, 'approval-1');
  assert.equal(client.operations[0].row.business_id, 'barbearia-classica');
});

test('keeps legacy non-idempotent appointment writes on insert', async () => {
  const client = fakeClient();
  const repository = createSupabaseAppointmentRepository(client);

  await repository.upsert(appointment({ idempotencyKey: undefined }));

  assert.equal(client.operations[0].action, 'insert');
  assert.equal(client.operations[0].row.idempotency_key, undefined);
});

test('rejects missing idempotency key instead of silently falling back to insert', async () => {
  const client = fakeClient();
  const repository = createSupabaseAppointmentRepository(client);

  await assert.rejects(
    () => repository.upsert(appointment({ idempotencyKey: '   ' })),
    /idempotencyKey deve ser um texto não vazio/,
  );
  assert.equal(client.operations.length, 0);
});
