import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createBusinessRuntime } from '../src/business-runtime.js';
import { createOrderDraftService } from '../src/order-draft.js';

const configPath = fileURLToPath(new URL('../businesses/barbearia-classica.v1.json', import.meta.url));
const readBusinessConfig = async () => JSON.parse(await readFile(configPath, 'utf8'));

async function createPizzeriaRuntime() {
  const config = await readBusinessConfig();
  config.id = 'pizzaria-centro';
  config.displayName = 'Pizzaria Centro';
  config.workflow = { goal: 'general', collect: ['products'] };
  config.catalog.products = [
    { id: 'pizza-marguerita', name: 'Pizza Marguerita', price: 42.5, aliases: ['marguerita'] },
    { id: 'refrigerante', name: 'Refrigerante', price: 7, aliases: ['refri', 'refrigerante'] },
  ];
  config.capabilities = ['human_handoff.request'];
  return createBusinessRuntime(config);
}

test('prepares a frozen order draft using trusted catalog prices', async () => {
  const runtime = await createPizzeriaRuntime();
  const orders = createOrderDraftService({ runtime });
  const draft = orders.prepareOrder({
    items: [
      { productId: 'pizza-marguerita', quantity: 2 },
      { productId: 'refrigerante', quantity: 1 },
    ],
  });

  assert.equal(draft.businessId, 'pizzaria-centro');
  assert.equal(draft.configVersion, 1);
  assert.equal(draft.currency, 'BRL');
  assert.deepEqual(draft.items.map(({ productId, quantity, unitPrice, lineTotal }) => ({
    productId, quantity, unitPrice, lineTotal,
  })), [
    { productId: 'pizza-marguerita', quantity: 2, unitPrice: 42.5, lineTotal: 85 },
    { productId: 'refrigerante', quantity: 1, unitPrice: 7, lineTotal: 7 },
  ]);
  assert.equal(draft.total, 92);
  assert.equal(Object.isFrozen(draft), true);
  assert.equal(Object.isFrozen(draft.items), true);
  assert.equal(Object.isFrozen(draft.items[0]), true);
});

test('rejects empty orders, unknown products, and invalid quantities', async () => {
  const orders = createOrderDraftService({ runtime: await createPizzeriaRuntime() });

  assert.throws(() => orders.prepareOrder({ items: [] }), /ao menos um produto/);
  assert.throws(() => orders.prepareOrder({ items: [{ productId: 'missing', quantity: 1 }] }), /Produto não encontrado/);
  assert.throws(() => orders.prepareOrder({ items: [{ productId: 'pizza-marguerita', quantity: 0 }] }), /quantity deve ser/);
  assert.throws(() => orders.prepareOrder({ items: [{ productId: 'pizza-marguerita', quantity: 100 }] }), /quantity deve ser/);
});

test('does not accept a model-supplied price or unsupported line fields', async () => {
  const orders = createOrderDraftService({ runtime: await createPizzeriaRuntime() });

  assert.throws(
    () => orders.prepareOrder({ items: [{ productId: 'pizza-marguerita', quantity: 1, unitPrice: 0 }] }),
    /campos não permitidos/,
  );
});

test('does not mix catalog entries from the barbershop runtime', async () => {
  const barber = createBusinessRuntime(await readBusinessConfig());
  const orders = createOrderDraftService({ runtime: barber });

  assert.throws(
    () => orders.prepareOrder({ items: [{ productId: 'pizza-marguerita', quantity: 1 }] }),
    /Produto não encontrado/,
  );
});
