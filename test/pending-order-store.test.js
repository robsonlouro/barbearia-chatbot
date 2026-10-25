import test from 'node:test';
import assert from 'node:assert/strict';
import { businessIdentity } from '../src/identity.js';
import { createPendingOrderStore } from '../src/pending-order-store.js';

function setup() {
  const sessions = new Map();
  const keyFor = (identity) => JSON.stringify([identity.businessId, identity.channel, identity.externalId]);
  const store = createPendingOrderStore({
    async getSession(identity) {
      return structuredClone(sessions.get(keyFor(identity)) || { step: 'service' });
    },
    async saveSession(identity, session) {
      sessions.set(keyFor(identity), structuredClone(session));
    },
  });
  return { store, sessions, keyFor };
}

function draft(businessId, draftId, status = 'awaiting_customer_confirmation') {
  return {
    businessId,
    configVersion: 1,
    draftId,
    status,
    items: [{ productId: 'pizza', quantity: 1 }],
  };
}

test('persists pending drafts inside a business-scoped session', async () => {
  const { store, sessions, keyFor } = setup();
  const barber = businessIdentity('barbearia-classica', 'telegram', 'same-contact');
  const pizza = businessIdentity('pizzaria-centro', 'telegram', 'same-contact');

  await store.save(pizza, draft(pizza.businessId, 'draft-pizza'));
  assert.equal((await store.get(pizza)).draftId, 'draft-pizza');
  assert.equal(await store.get(barber), null);
  assert.equal(sessions.get(keyFor(pizza)).step, 'service');
});

test('requires a matching business identity and prevents replacing an active draft', async () => {
  const { store } = setup();
  const pizza = businessIdentity('pizzaria-centro', 'instagram', 'user-1');

  await assert.rejects(() => store.save(pizza, draft('barbearia-classica', 'wrong-business')), /outro negócio/);
  await store.save(pizza, draft(pizza.businessId, 'draft-1'));
  await assert.rejects(() => store.save(pizza, draft(pizza.businessId, 'draft-2')), /Já existe um pedido/);
  await assert.rejects(() => store.get({ channel: 'telegram', externalId: 'user-1' }), /identidade com businessId/);
});

test('returns detached state and clears only the matching draft', async () => {
  const { store } = setup();
  const identity = businessIdentity('pizzaria-centro', 'web', 'user-2');
  await store.save(identity, draft(identity.businessId, 'draft-1'));

  const loaded = await store.get(identity);
  loaded.status = 'confirmed';
  assert.equal((await store.get(identity)).status, 'awaiting_customer_confirmation');
  assert.equal(await store.clear(identity, 'wrong-id'), false);
  assert.equal(await store.clear(identity, 'draft-1'), true);
  assert.equal(await store.get(identity), null);
});
