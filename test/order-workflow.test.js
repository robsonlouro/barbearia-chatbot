import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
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

function createHarness({ createOrder } = {}) {
  const calls = [];
  const runtimePromise = makeRuntime();
  const workflowPromise = runtimePromise.then((runtime) => createOrderWorkflow({
    runtime,
    idFactory: () => 'draft-abc',
    now: () => new Date('2026-10-24T12:00:00.000Z'),
    orderAdapter: {
      async createOrder(order, options) {
        calls.push({ order, options });
        return createOrder ? createOrder(order, options) : { externalId: 'order-123' };
      },
    },
  }));
  return { calls, workflowPromise };
}

async function prepareAndPresent(workflow) {
  const draft = workflow.prepareOrder({
    items: [{ productId: 'pizza', quantity: 2 }],
    turnId: 'telegram-message-10',
  });
  const presented = workflow.markPresented({ draftId: draft.draftId, draft });
  return { draft, presented };
}

test('requires a displayed draft and a later explicit customer confirmation', async () => {
  const { calls, workflowPromise } = createHarness();
  const workflow = await workflowPromise;
  const { draft, presented } = await prepareAndPresent(workflow);

  assert.equal((await workflow.confirmOrder({
    draftId: draft.draftId,
    draft,
    confirmationText: 'sim',
    turnId: 'telegram-message-10',
  })).status, 'confirmation_required_in_later_turn');

  assert.equal((await workflow.confirmOrder({
    draftId: draft.draftId,
    draft,
    confirmationText: 'sim',
    turnId: 'telegram-message-11',
  })).status, 'draft_not_presented');

  assert.equal((await workflow.confirmOrder({
    draftId: presented.draftId,
    draft: presented,
    confirmationText: 'talvez',
    turnId: 'telegram-message-11',
  })).status, 'explicit_confirmation_required');

  assert.equal(calls.length, 0);
});

test('recalculates trusted prices and uses the draft ID as the adapter idempotency key', async () => {
  const { calls, workflowPromise } = createHarness();
  const workflow = await workflowPromise;
  const { draft, presented } = await prepareAndPresent(workflow);

  const result = await workflow.confirmOrder({
    draftId: presented.draftId,
    draft: presented,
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

test('rejects a modified draft or draft scoped to another business', async () => {
  const { calls, workflowPromise } = createHarness();
  const workflow = await workflowPromise;
  const { draft, presented } = await prepareAndPresent(workflow);

  await assert.rejects(() => workflow.confirmOrder({
    draftId: presented.draftId,
    draft: { ...presented, total: 0 },
    confirmationText: 'sim',
    turnId: 'telegram-message-11',
  }), /rascunho foi alterado/);

  await assert.rejects(() => workflow.confirmOrder({
    draftId: presented.draftId,
    draft: { ...presented, businessId: 'barbearia-classica' },
    confirmationText: 'sim',
    turnId: 'telegram-message-11',
  }), /outro negócio/);

  assert.equal(calls.length, 0);
});

test('reuses one idempotency key when a successful adapter call must be retried', async () => {
  const records = new Map();
  const { calls, workflowPromise } = createHarness({
    createOrder: (order, { idempotencyKey }) => {
      if (!records.has(idempotencyKey)) records.set(idempotencyKey, { id: 'order-123', order });
      return records.get(idempotencyKey);
    },
  });
  const workflow = await workflowPromise;
  const { draft, presented } = await prepareAndPresent(workflow);
  const input = {
    draftId: presented.draftId,
    draft: presented,
    confirmationText: 'sim',
    turnId: 'telegram-message-11',
  };

  const first = await workflow.confirmOrder(input);
  const retry = await workflow.confirmOrder(input);

  assert.equal(calls.length, 2);
  assert.deepEqual(calls.map(({ options }) => options.idempotencyKey), ['draft-abc', 'draft-abc']);
  assert.deepEqual(retry.order, first.order);
  assert.equal(records.size, 1);
});

test('propagates adapter failures without claiming the order was created', async () => {
  const { calls, workflowPromise } = createHarness({
    createOrder() {
      throw new Error('commerce service unavailable');
    },
  });
  const workflow = await workflowPromise;
  const { draft, presented } = await prepareAndPresent(workflow);

  await assert.rejects(() => workflow.confirmOrder({
    draftId: presented.draftId,
    draft: presented,
    confirmationText: 'sim',
    turnId: 'telegram-message-11',
  }), /commerce service unavailable/);

  assert.equal(calls.length, 1);
  assert.equal(draft.status, 'awaiting_customer_confirmation');
});
