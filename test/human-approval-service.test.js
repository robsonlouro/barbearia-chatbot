import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { businessIdentity } from '../src/identity.js';
import { createBusinessRuntime } from '../src/business-runtime.js';
import { createHumanApprovalService } from '../src/human-approval-service.js';

const configPath = fileURLToPath(new URL('../businesses/barbearia-classica.v1.json', import.meta.url));
const readConfig = async () => JSON.parse(await readFile(configPath, 'utf8'));

async function setup({ notifyResult = 1, execute } = {}) {
  const config = await readConfig();
  config.policies.staffApprovalCapabilities = ['appointment.confirm'];
  const runtime = createBusinessRuntime(config);
  const records = new Map();
  const repository = {
    async create(record) {
      if (records.has(record.approvalId)) throw new Error('approvalId duplicado.');
      records.set(record.approvalId, structuredClone(record));
    },
    async get(id) {
      return structuredClone(records.get(id) || null);
    },
    async claimPending(id, approverId) {
      const current = records.get(id);
      if (!current || current.status !== 'pending') return null;
      const claimed = { ...current, status: 'processing', claimedBy: approverId };
      records.set(id, claimed);
      return structuredClone(claimed);
    },
    async complete(id, result) {
      const current = records.get(id);
      if (!current || current.status !== 'processing') throw new Error('Aprovação não está em processamento.');
      records.set(id, { ...current, ...structuredClone(result) });
    },
    async release(id, failure) {
      const current = records.get(id);
      if (!current || current.status !== 'processing') throw new Error('Aprovação não está em processamento.');
      records.set(id, { ...current, status: 'pending', lastFailure: structuredClone(failure) });
    },
    async failNotification(id, info) {
      const current = records.get(id);
      records.set(id, { ...current, status: 'notification_failed', ...structuredClone(info) });
    },
    async cancelPending(id, identity) {
      const current = records.get(id);
      if (!current || current.status !== 'pending' ||
          current.businessId !== identity.businessId ||
          current.channel !== identity.channel ||
          current.externalId !== identity.externalId) return false;
      records.set(id, { ...current, status: 'cancelled', reviewedBy: 'customer' });
      return true;
    },
  };
  const notifications = [];
  const calls = [];
  const service = createHumanApprovalService({
    runtime,
    repository,
    authorizedApproverIds: ['admin-1'],
    notifyApprovers: async (notification) => {
      notifications.push(notification);
      return notifyResult;
    },
    executors: {
      'appointment.confirm': async (payload, context) => {
        calls.push({ payload, context });
        if (execute) return execute(payload, context);
        return { bookingId: 'booking-1' };
      },
    },
    idFactory: () => 'approval-1',
    now: () => new Date('2026-10-24T12:00:00.000Z'),
  });
  return {
    service,
    runtime,
    repository,
    records,
    notifications,
    calls,
    identity: businessIdentity('barbearia-classica', 'telegram', 'customer-1'),
  };
}

async function requestApproval(harness) {
  return harness.service.request({
    identity: harness.identity,
    capability: 'appointment.confirm',
    payload: { serviceId: 'corte', start: '2026-10-26T09:00:00.000-03:00' },
    summary: 'Corte masculino, segunda-feira às 9h.',
  });
}

test('stores a scoped pending approval and notifies approvers', async () => {
  const h = await setup();
  const result = await requestApproval(h);

  assert.deepEqual(result, { status: 'pending', approvalId: 'approval-1' });
  assert.equal(h.records.get('approval-1').businessId, 'barbearia-classica');
  assert.equal(h.records.get('approval-1').status, 'pending');
  assert.deepEqual(h.notifications[0], {
    approvalId: 'approval-1',
    businessId: 'barbearia-classica',
    capability: 'appointment.confirm',
    summary: 'Corte masculino, segunda-feira às 9h.',
  });
});

test('saves the customer state before notifying staff', async () => {
  const h = await setup();
  let persistedBeforeNotification = false;
  const result = await h.service.request({
    identity: h.identity,
    capability: 'appointment.confirm',
    payload: { serviceId: 'corte', start: '2026-10-26T09:00:00.000-03:00' },
    summary: 'Carlos — Corte masculino às 9h',
    onPending: async ({ approvalId }) => {
      persistedBeforeNotification = h.records.get(approvalId)?.status === 'pending' && h.notifications.length === 0;
    },
  });

  assert.equal(result.status, 'pending');
  assert.equal(persistedBeforeNotification, true);
  assert.equal(h.notifications.length, 1);
});

test('does not notify staff when the requesting conversation state cannot be saved', async () => {
  const h = await setup();
  const result = await h.service.request({
    identity: h.identity,
    capability: 'appointment.confirm',
    payload: { serviceId: 'corte', start: '2026-10-26T09:00:00.000-03:00' },
    summary: 'Carlos — Corte masculino às 9h',
    onPending: async () => { throw new Error('session store unavailable'); },
  });

  assert.equal(result.status, 'notification_failed');
  assert.equal(h.records.get('approval-1').status, 'notification_failed');
  assert.equal(h.notifications.length, 0);
});

test('rejects capabilities without a configured human approval policy', async () => {
  const config = await readConfig();
  const runtime = createBusinessRuntime(config);
  const h = await setup();
  const service = createHumanApprovalService({
    runtime,
    repository: h.repository,
    authorizedApproverIds: ['admin-1'],
    notifyApprovers: async () => 1,
    executors: { 'appointment.confirm': async () => ({}) },
    idFactory: () => 'approval-x',
  });

  await assert.rejects(() => service.request({
    identity: h.identity,
    capability: 'appointment.confirm',
    payload: {},
    summary: 'Resumo',
  }), /não exige aprovação humana/);
});

test('rejects identities from another business and unscoped identities', async () => {
  const h = await setup();
  await assert.rejects(() => h.service.request({
    identity: businessIdentity('pizzaria-centro', 'telegram', 'customer-1'),
    capability: 'appointment.confirm',
    payload: {},
    summary: 'Resumo',
  }), /outro negócio/);
  await assert.rejects(() => h.service.request({
    identity: { channel: 'telegram', externalId: 'customer-1' },
    capability: 'appointment.confirm',
    payload: {},
    summary: 'Resumo',
  }), /não tem escopo/);
});

test('only an authorized approver can execute an approved action once', async () => {
  const h = await setup();
  await requestApproval(h);

  assert.deepEqual(await h.service.review({
    approvalId: 'approval-1',
    approverId: 'intruder',
    decision: 'approve',
  }), { status: 'unauthorized' });
  assert.equal(h.calls.length, 0);

  const result = await h.service.review({
    approvalId: 'approval-1',
    approverId: 'admin-1',
    decision: 'approve',
  });
  assert.equal(result.status, 'approved');
  assert.equal(result.result.bookingId, 'booking-1');
  assert.deepEqual(h.calls[0], {
    payload: { serviceId: 'corte', start: '2026-10-26T09:00:00.000-03:00' },
    context: {
      approvalId: 'approval-1',
      idempotencyKey: 'approval-1',
      businessId: 'barbearia-classica',
      configVersion: 1,
      identity: {
        businessId: 'barbearia-classica',
        channel: 'telegram',
        externalId: 'customer-1',
      },
    },
  });
  assert.equal((await h.service.review({
    approvalId: 'approval-1',
    approverId: 'admin-1',
    decision: 'approve',
  })).status, 'not_pending');
  assert.equal(h.calls.length, 1);
});

test('rejection records the decision without calling the executor', async () => {
  const h = await setup();
  await requestApproval(h);
  const result = await h.service.review({
    approvalId: 'approval-1',
    approverId: 'admin-1',
    decision: 'reject',
  });

  assert.equal(result.status, 'rejected');
  assert.equal(h.records.get('approval-1').reviewedBy, 'admin-1');
  assert.equal(h.calls.length, 0);
});

test('releases a failed execution for an idempotent retry', async () => {
  let attempts = 0;
  const h = await setup({
    execute: async () => {
      attempts += 1;
      if (attempts === 1) {
        throw Object.assign(new Error('agenda indisponível antes da execução'), { safeToRetry: true });
      }
      return { bookingId: 'booking-2' };
    },
  });
  await requestApproval(h);

  assert.equal((await h.service.review({
    approvalId: 'approval-1',
    approverId: 'admin-1',
    decision: 'approve',
  })).status, 'execution_failed');
  assert.equal(h.records.get('approval-1').status, 'pending');

  assert.equal((await h.service.review({
    approvalId: 'approval-1',
    approverId: 'admin-1',
    decision: 'approve',
  })).status, 'approved');
  assert.equal(attempts, 2);
});

test('keeps an approval locked when executor failure may have happened after the external action', async () => {
  let attempts = 0;
  const h = await setup({
    execute: async () => {
      attempts += 1;
      throw new Error('timeout: resultado externo desconhecido');
    },
  });
  await requestApproval(h);

  assert.deepEqual(await h.service.review({
    approvalId: 'approval-1',
    approverId: 'admin-1',
    decision: 'approve',
  }), { status: 'execution_uncertain', approvalId: 'approval-1' });
  assert.equal(h.records.get('approval-1').status, 'processing');

  assert.deepEqual(await h.service.review({
    approvalId: 'approval-1',
    approverId: 'admin-1',
    decision: 'approve',
  }), { status: 'not_pending' });
  assert.equal(attempts, 1);
});

test('does not leave a silently pending approval when no approver is notified', async () => {
  const h = await setup({ notifyResult: 0 });
  const result = await requestApproval(h);

  assert.equal(result.status, 'notification_failed');
  assert.equal(h.records.get('approval-1').status, 'notification_failed');
  assert.equal(h.calls.length, 0);
});

test('atomic pending claim prevents two approvers from executing concurrently', async () => {
  let finishExecution;
  const h = await setup({
    execute: () => new Promise((resolve) => { finishExecution = resolve; }),
  });
  await requestApproval(h);

  const firstReview = h.service.review({
    approvalId: 'approval-1',
    approverId: 'admin-1',
    decision: 'approve',
  });
  const competingReview = await h.service.review({
    approvalId: 'approval-1',
    approverId: 'admin-1',
    decision: 'approve',
  });

  assert.equal(competingReview.status, 'not_pending');
  assert.equal(h.calls.length, 1);
  finishExecution({ bookingId: 'booking-concurrent-safe' });
  assert.equal((await firstReview).status, 'approved');
});

test('does not execute an approval after its policy is removed', async () => {
  const h = await setup();
  await requestApproval(h);
  const updatedConfig = await readConfig();
  const updatedRuntime = createBusinessRuntime(updatedConfig);
  let executed = false;
  const updatedService = createHumanApprovalService({
    runtime: updatedRuntime,
    repository: h.repository,
    authorizedApproverIds: ['admin-1'],
    notifyApprovers: async () => 1,
    executors: { 'appointment.confirm': async () => { executed = true; return { bookingId: 'should-not-exist' }; } },
    idFactory: () => 'unused',
  });

  const result = await updatedService.review({
    approvalId: 'approval-1',
    approverId: 'admin-1',
    decision: 'approve',
  });

  assert.equal(result.status, 'stale');
  assert.equal(h.records.get('approval-1').status, 'stale');
  assert.equal(executed, false);
});

test('only the requesting customer can cancel a pending approval', async () => {
  const h = await setup();
  await requestApproval(h);
  const otherIdentity = businessIdentity('barbearia-classica', 'telegram', 'someone-else');

  assert.deepEqual(await h.service.cancel({ approvalId: 'approval-1', identity: otherIdentity }), { status: 'not_found' });
  assert.deepEqual(await h.service.cancel({ approvalId: 'approval-1', identity: h.identity }), {
    status: 'cancelled',
    approvalId: 'approval-1',
  });
  assert.equal(h.records.get('approval-1').status, 'cancelled');
  assert.equal((await h.service.review({
    approvalId: 'approval-1',
    approverId: 'admin-1',
    decision: 'approve',
  })).status, 'not_pending');
});

test('cannot cancel an approval after an approver has claimed it', async () => {
  const h = await setup();
  await requestApproval(h);
  await h.repository.claimPending('approval-1', 'admin-1');

  assert.deepEqual(await h.service.cancel({ approvalId: 'approval-1', identity: h.identity }), {
    status: 'cannot_cancel',
  });
});

test('does not retry an action when saving its successful result fails', async () => {
  const h = await setup();
  await requestApproval(h);
  const complete = h.repository.complete;
  h.repository.complete = async (...args) => {
    throw new Error('persistência temporariamente indisponível');
  };

  assert.deepEqual(await h.service.review({
    approvalId: 'approval-1',
    approverId: 'admin-1',
    decision: 'approve',
  }), { status: 'completion_failed', approvalId: 'approval-1' });
  assert.equal(h.records.get('approval-1').status, 'processing');
  assert.equal(h.calls.length, 1);

  assert.deepEqual(await h.service.review({
    approvalId: 'approval-1',
    approverId: 'admin-1',
    decision: 'approve',
  }), { status: 'not_pending' });
  assert.equal(h.calls.length, 1);
  h.repository.complete = complete;
});
