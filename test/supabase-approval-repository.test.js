import test from 'node:test';
import assert from 'node:assert/strict';
import { createSupabaseApprovalRepository } from '../src/supabase-approval-repository.js';

function createFakeSupabase() {
  const rows = new Map();
  const operations = [];
  const key = (businessId, approvalId) => JSON.stringify([businessId, approvalId]);

  return {
    rows,
    operations,
    from(table) {
      const operation = { table, filters: [] };
      operations.push(operation);
      const builder = {
        insert(row) {
          operation.action = 'insert';
          operation.row = row;
          return builder;
        },
        select(columns) {
          if (!operation.action) operation.action = 'select';
          operation.columns = columns;
          return builder;
        },
        update(patch) {
          operation.action = 'update';
          operation.patch = patch;
          return builder;
        },
        eq(column, value) {
          operation.filters.push([column, value]);
          return builder;
        },
        maybeSingle() {
          return Promise.resolve(execute());
        },
        then(resolve, reject) {
          return Promise.resolve(execute()).then(resolve, reject);
        },
      };

      function execute() {
        if (operation.action === 'insert') {
          const id = key(operation.row.business_id, operation.row.approval_id);
          if (rows.has(id)) return { data: null, error: { message: 'duplicate key' } };
          rows.set(id, structuredClone(operation.row));
          return { data: null, error: null };
        }

        const filters = Object.fromEntries(operation.filters);
        const id = key(filters.business_id, filters.approval_id);
        const current = rows.get(id);
        if (!current) return { data: null, error: null };
        if (Object.entries(filters).some(([field, value]) => current[field] !== value)) {
          return { data: null, error: null };
        }

        if (operation.action === 'update') {
          Object.assign(current, structuredClone(operation.patch));
          return { data: structuredClone(current), error: null };
        }
        return { data: structuredClone(current), error: null };
      }
      return builder;
    },
  };
}

function approvalRecord(overrides = {}) {
  return {
    approvalId: 'approval-1',
    businessId: 'barbearia-classica',
    configVersion: 1,
    channel: 'telegram',
    externalId: 'customer-1',
    capability: 'appointment.confirm',
    payload: { serviceId: 'corte' },
    summary: 'Corte às 9h',
    status: 'pending',
    createdAt: '2026-10-24T12:00:00.000Z',
    ...overrides,
  };
}

test('creates and reads approvals bound to one business', async () => {
  const fake = createFakeSupabase();
  const repository = createSupabaseApprovalRepository(fake, 'barbearia-classica');

  await repository.create(approvalRecord());
  const loaded = await repository.get('approval-1');

  assert.equal(loaded.approvalId, 'approval-1');
  assert.equal(loaded.businessId, 'barbearia-classica');
  assert.equal(loaded.payload.serviceId, 'corte');
  assert.equal(fake.operations[0].row.status, 'pending');
  assert.deepEqual(fake.operations[1].filters, [
    ['business_id', 'barbearia-classica'],
    ['approval_id', 'approval-1'],
  ]);
});

test('claims a pending approval atomically so only one reviewer wins', async () => {
  const fake = createFakeSupabase();
  const repository = createSupabaseApprovalRepository(fake, 'barbearia-classica');
  await repository.create(approvalRecord());

  const claims = await Promise.all([
    repository.claimPending('approval-1', 'admin-1'),
    repository.claimPending('approval-1', 'admin-2'),
  ]);

  assert.equal(claims.filter(Boolean).length, 1);
  assert.equal((await repository.get('approval-1')).status, 'processing');
});

test('completes, releases for retry, and records notification failure with guarded statuses', async () => {
  const fake = createFakeSupabase();
  const repository = createSupabaseApprovalRepository(
    fake,
    'barbearia-classica',
    () => new Date('2026-10-24T13:00:00.000Z'),
  );
  await repository.create(approvalRecord());

  await repository.failNotification('approval-1', { failedAt: '2026-10-24T12:01:00.000Z' });
  assert.equal((await repository.get('approval-1')).status, 'notification_failed');

  await repository.create(approvalRecord({ approvalId: 'approval-2' }));
  await repository.claimPending('approval-2', 'admin-1');
  await repository.release('approval-2', { error: 'temporary' });
  assert.equal((await repository.get('approval-2')).status, 'pending');

  await repository.claimPending('approval-2', 'admin-1');
  await repository.complete('approval-2', {
    status: 'approved',
    reviewedBy: 'admin-1',
    reviewedAt: '2026-10-24T13:01:00.000Z',
    result: { appointmentId: 'booking-1' },
  });
  const completed = await repository.get('approval-2');
  assert.equal(completed.status, 'approved');
  assert.equal(completed.reviewedBy, 'admin-1');
  assert.deepEqual(completed.result, { appointmentId: 'booking-1' });
});

test('rejects wrong business scope and status transitions without changing another row', async () => {
  const fake = createFakeSupabase();
  const repository = createSupabaseApprovalRepository(fake, 'barbearia-classica');
  await repository.create(approvalRecord());

  assert.throws(
    () => createSupabaseApprovalRepository(fake, ''),
    /businessId é obrigatório/,
  );
  await assert.rejects(
    () => createSupabaseApprovalRepository(fake, 'pizzaria-centro').complete('approval-1', {
      status: 'approved',
    }),
    /não está no estado esperado/,
  );
  await assert.rejects(
    () => repository.complete('approval-1', { status: 'approved' }),
    /não está no estado esperado/,
  );
  assert.equal((await repository.get('approval-1')).status, 'pending');
});

test('cancels only a pending approval owned by the scoped requester', async () => {
  const fake = createFakeSupabase();
  const repository = createSupabaseApprovalRepository(fake, 'barbearia-classica');
  await repository.create(approvalRecord());

  assert.equal(await repository.cancelPending('approval-1', {
    businessId: 'barbearia-classica',
    channel: 'telegram',
    externalId: 'someone-else',
  }), false);
  assert.equal((await repository.get('approval-1')).status, 'pending');

  assert.equal(await repository.cancelPending('approval-1', {
    businessId: 'barbearia-classica',
    channel: 'telegram',
    externalId: 'customer-1',
  }), true);
  assert.equal((await repository.get('approval-1')).status, 'cancelled');
  assert.equal(await repository.claimPending('approval-1', 'admin-1'), null);
});
