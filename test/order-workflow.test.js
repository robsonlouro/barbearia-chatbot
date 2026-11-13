import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { businessIdentity } from '../src/identity.js';
import { createBusinessRuntime } from '../src/business-runtime.js';
import { createOrderWorkflow } from '../src/order-workflow.js';

const configPath = fileURLToPath(new URL('../businesses/barbearia-classica.v1.json', import.meta.url));
const readConfig = async () => JSON.parse(await readFile(configPath, 'utf8'));

async function makeRuntime() {
  const config = await readConfig();
  config.id = 'pizzaria-centro';
  config.displayName = 'Pizzaria Centro';
  config.workflow = { goal: 'general', collect: ['products'] };
  config.catalog.products = [{ id: 'pizza', name: 'Pizza', price: 42.5, aliases: ['pizza'] }];
  config.capabilities = ['human_handoff.request'];
  return createBusinessRuntime(config);
}

function createHarness({ createOrder, failConfirmedSave = false } = {}) {
  const calls = [];
  const sessions = new Map();
  const identity = businessIdentity('pizzaria-centro', 'telegram', 'customer-1');
  const keyFor = (value) => JSON.stringify([value.businessId, value.channel, value.externalId]);
  let failSave = failConfirmedSave;
  const draftStore = {
    async get(value) {
      return structuredClone(sessions.get(keyFor(value)) || null);
    },
    async save(value, draft) {
      if (draft.status === 'confirmed' && failSave) {
        failSave = false;
        throw new Error('draft persistence unavailable');
      }
      sessions.set(keyFor(value), structuredClone(draft));
    },
    async clear(value, draftId) {
      const key = keyFor(value);
      if (sessions.get(key)?.draftId !== draftId) return false;
      sessions.delete(key);
      return true;
    },
  };
  const createWorkflow = (runtime) => createOrderWorkflow({
    runtime,
    draftStore,
    idFactory: () => 'draft-abc',
    now: () => new Date('2026-10-24T12:00:00.000Z'),
    orderAdapter: {
      async createOrder(order, options) {
        calls.push({ order, options });
        return createOrder ? createOrder(order, options) : { externalId: 'order-123' };
      },
    },
  });
  const runtimePromise = makeRuntime();
  const workflowPromise = runtimePromise.then(createWorkflow);
  return { calls, identity, draftStore, workflowPromise, runtimePromise, createWorkflow };
}

async function prepareAndPresent(workflow, identity) {
  const draft = await workflow.prepareOrder({
    identity,
    items: [{ productId: 'pizza', quantity: 2 }],
    turnId: 'telegram-message-10',
  });
  const presented = await workflow.markPresented({ identity, draftId: draft.draftId });
  return { draft, presented };
}

test('requires a displayed draft and a later explicit customer confirmation', async () => {
  const { calls, identity, workflowPromise } = createHarness();
  const workflow = await workflowPromise;
  const draft = await workflow.prepareOrder({
    identity,
    items: [{ productId: 'pizza', quantity: 2 }],
    turnId: 'telegram-message-10',
  });

  assert.equal((await workflow.confirmOrder({
    identity,
    confirmationText: 'sim',
    turnId: 'telegram-message-10',
  })).status, 'confirmation_required_in_later_turn');

  assert.equal((await workflow.confirmOrder({
    identity,
    confirmationText: 'sim',
    turnId: 'telegram-message-11',
  })).status, 'draft_not_presented');

  await workflow.markPresented({ identity, draftId: draft.draftId });
  assert.equal((await workflow.confirmOrder({
    identity,
    confirmationText: 'talvez',
    turnId: 'telegram-message-11',
  })).status, 'explicit_confirmation_required');

  assert.equal(calls.length, 0);
});

test('recalculates trusted prices after a workflow is recreated', async () => {
  const { calls, identity, workflowPromise, runtimePromise, createWorkflow } = createHarness();
  const originalWorkflow = await workflowPromise;
  const { draft, presented } = await prepareAndPresent(originalWorkflow, identity);
  assert.equal(presented.presented, true);

  // A new workflow instance loads the same persisted draft after a process restart.
  const workflowAfterRestart = createWorkflow(await runtimePromise);
  const result = await workflowAfterRestart.confirmOrder({
    identity,
    confirmationText: 'Confirmo',
    turnId: 'telegram-message-11',
  });

  assert.equal(result.status, 'confirmed');
  assert.deepEqual(calls[0], {
    order: {
      businessId: 'pizzaria-centro',
      configVersion: 1,
      currency: 'BRL',
      items: [{ productId: 'pizza', name: 'Pizza', quantity: 2, unitPrice: 42.5, lineTotal: 85 }],
      total: 85,
    },
    options: { idempotencyKey: draft.draftId },
  });
});

test('rejects modified drafts and identities scoped to another business', async () => {
  const { calls, identity, draftStore, workflowPromise } = createHarness();
  const workflow = await workflowPromise;
  const { draft, presented } = await prepareAndPresent(workflow, identity);
  await draftStore.save(identity, { ...presented, total: 0 });

  await assert.rejects(() => workflow.confirmOrder({
    identity,
    confirmationText: 'sim',
    turnId: 'telegram-message-11',
  }), /rascunho foi alterado/);

  await assert.rejects(() => workflow.confirmOrder({
    identity: businessIdentity('barbearia-classica', 'telegram', 'customer-1'),
    confirmationText: 'sim',
    turnId: 'telegram-message-11',
  }), /outro negócio/);

  assert.equal(calls.length, 0);
});

test('returns persisted success without repeating the adapter call', async () => {
  const { calls, identity, workflowPromise } = createHarness();
  const workflow = await workflowPromise;
  await prepareAndPresent(workflow, identity);
  const input = { identity, confirmationText: 'sim', turnId: 'telegram-message-11' };

  const first = await workflow.confirmOrder(input);
  const retry = await workflow.confirmOrder(input);

  assert.equal(first.status, 'confirmed');
  assert.equal(retry.status, 'already_confirmed');
  assert.equal(calls.length, 1);
});

test('reuses the idempotency key if the adapter succeeds but saving completion fails', async () => {
  const records = new Map();
  const { calls, identity, workflowPromise } = createHarness({
    failConfirmedSave: true,
    createOrder: (order, { idempotencyKey }) => {
      if (!records.has(idempotencyKey)) records.set(idempotencyKey, { id: 'order-123', order });
      return records.get(idempotencyKey);
    },
  });
  const workflow = await workflowPromise;
  await prepareAndPresent(workflow, identity);
  const input = { identity, confirmationText: 'sim', turnId: 'telegram-message-11' };

  await assert.rejects(() => workflow.confirmOrder(input), /draft persistence unavailable/);
  const retry = await workflow.confirmOrder(input);

  assert.equal(retry.status, 'confirmed');
  assert.equal(calls.length, 2);
  assert.deepEqual(calls.map(({ options }) => options.idempotencyKey), ['draft-abc', 'draft-abc']);
  assert.equal(records.size, 1);
});

test('cancels only an unconfirmed pending order', async () => {
  const { identity, workflowPromise } = createHarness();
  const workflow = await workflowPromise;
  const { draft } = await prepareAndPresent(workflow, identity);

  assert.deepEqual(await workflow.cancelOrder({ identity, draftId: draft.draftId }), { status: 'cancelled' });
  assert.equal(await workflow.confirmOrder({
    identity,
    confirmationText: 'sim',
    turnId: 'telegram-message-11',
  }).then((result) => result.status), 'draft_not_found');
});
