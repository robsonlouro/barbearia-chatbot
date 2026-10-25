import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createBusinessRuntime } from '../src/business-runtime.js';

const businessConfigPath = fileURLToPath(new URL('../businesses/barbearia-classica.v1.json', import.meta.url));
const readBusinessConfig = async () => JSON.parse(await readFile(businessConfigPath, 'utf8'));

test('creates isolated business runtimes in the same process', async () => {
  const barber = await readBusinessConfig();
  const pizzeria = structuredClone(barber);
  pizzeria.id = 'pizzaria-centro';
  pizzeria.displayName = 'Pizzaria Centro';
  pizzeria.locale = 'en-US';
  pizzeria.currency = 'USD';
  pizzeria.timezone = 'America/New_York';
  pizzeria.schedule = {
    openingTime: '11:00',
    closingTime: '23:00',
    slotIntervalMinutes: 15,
    closedWeekdays: [1],
  };
  pizzeria.messages.closedDay = 'Closed today.';
  pizzeria.catalog.services = [];
  pizzeria.catalog.products = [{ id: 'pizza', name: 'Pizza', price: 18, aliases: ['pizza'] }];
  pizzeria.workflow = { goal: 'general', collect: ['items', 'address'] };
  pizzeria.capabilities = ['human_handoff.request'];
  pizzeria.policies.staffApprovalCapabilities = [];

  const barberRuntime = createBusinessRuntime(barber);
  const pizzeriaRuntime = createBusinessRuntime(pizzeria);

  assert.equal(barberRuntime.businessId, 'barbearia-classica');
  assert.equal(pizzeriaRuntime.businessId, 'pizzaria-centro');
  assert.equal(barberRuntime.timezone, 'America/Sao_Paulo');
  assert.equal(pizzeriaRuntime.timezone, 'America/New_York');
  assert.equal(barberRuntime.schedule.slotIntervalMinutes, 30);
  assert.equal(pizzeriaRuntime.schedule.slotIntervalMinutes, 15);
  assert.deepEqual(pizzeriaRuntime.capabilities, ['human_handoff.request']);
  assert.equal(barberRuntime.findService('corte').id, 'corte');
  assert.equal(pizzeriaRuntime.findService('corte'), undefined);
  assert.equal(barberRuntime.findServiceById('pizza'), null);
  assert.equal(pizzeriaRuntime.findProduct('marguerita').id, 'pizza');
  assert.equal(barberRuntime.findProduct('marguerita'), undefined);
  assert.equal(pizzeriaRuntime.findProductById('pizza').price, 18);
  assert.equal(pizzeriaRuntime.isClosedWeekday(1), true);
  assert.equal(barberRuntime.isClosedWeekday(1), false);
  assert.ok(barberRuntime.formatCurrency(40).includes('40,00'));
  assert.ok(pizzeriaRuntime.formatCurrency(18).includes('18.00'));
  assert.notEqual(barberRuntime.services, pizzeriaRuntime.services);
});

test('runtime snapshots are immutable and detached from input configuration', async () => {
  const config = await readBusinessConfig();
  const runtime = createBusinessRuntime(config);
  config.displayName = 'Alterado fora do runtime';
  config.catalog.services[0].name = 'Outro serviço';

  assert.equal(runtime.business.displayName, 'Barbearia Clássica');
  assert.equal(runtime.services[0].name, 'Corte masculino');
  assert.throws(() => { runtime.business.displayName = 'Alterado'; }, TypeError);
  assert.throws(() => { runtime.services[0].name = 'Alterado'; }, TypeError);
});

test('rejects invalid business definitions before creating a runtime', async () => {
  const config = await readBusinessConfig();
  config.timezone = 'not/a-timezone';
  assert.throws(() => createBusinessRuntime(config), /Configuração do negócio inválida/);
});
