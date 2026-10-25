import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { loadBusinessConfig, validateBusinessConfig } from '../src/business-config.js';

const businessConfigPath = fileURLToPath(new URL('../businesses/barbearia-classica.v1.json', import.meta.url));
const readBusinessConfig = async () => JSON.parse(await readFile(businessConfigPath, 'utf8'));

test('accepts the versioned barbershop configuration', async () => {
  const config = await readBusinessConfig();
  assert.deepEqual(validateBusinessConfig(config), []);
  assert.equal(loadBusinessConfig(businessConfigPath).id, 'barbearia-classica');
});

test('rejects duplicate catalog item IDs', async () => {
  const config = await readBusinessConfig();
  config.catalog.services.push({ ...config.catalog.services[0] });
  assert.ok(validateBusinessConfig(config).some((issue) => issue.includes('id está duplicado')));
});

test('rejects unsupported capabilities', async () => {
  const config = await readBusinessConfig();
  config.capabilities.push('calendar.delete_everything');
  assert.ok(validateBusinessConfig(config).some((issue) => issue.includes('capacidade não suportada')));
});

test('rejects invalid time zones and service durations', async () => {
  const config = await readBusinessConfig();
  config.timezone = 'Mars/Olympus';
  config.catalog.services[0].durationMinutes = 0;
  const issues = validateBusinessConfig(config);
  assert.ok(issues.some((issue) => issue.includes('fuso horário reconhecido')));
  assert.ok(issues.some((issue) => issue.includes('durationMinutes')));
});

test('rejects a workflow that lacks its required capability', async () => {
  const config = await readBusinessConfig();
  config.capabilities = config.capabilities.filter((name) => name !== 'appointment.confirm');
  assert.ok(validateBusinessConfig(config).some((issue) => issue.includes('requer a capacidade appointment.confirm')));
});

test('rejects invalid business schedule values', async () => {
  const config = await readBusinessConfig();
  config.schedule.openingTime = '25:00';
  config.schedule.closedWeekdays = [7, 7];
  const issues = validateBusinessConfig(config);
  assert.ok(issues.some((issue) => issue.includes('openingTime')));
  assert.ok(issues.some((issue) => issue.includes('closedWeekdays')));
});

test('rejects malformed JSON configuration when loading from disk', async () => {
  const { mkdtemp, writeFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const directory = await mkdtemp(join(tmpdir(), 'business-config-'));
  const file = join(directory, 'invalid.json');
  try {
    await writeFile(file, '{ invalid json');
    assert.throws(() => loadBusinessConfig(file), /Não foi possível ler a configuração/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('rejects order workflows until order capabilities are implemented', async () => {
  const config = await readBusinessConfig();
  config.workflow.goal = 'order';
  config.workflow.collect = ['products', 'deliveryAddress'];
  config.capabilities = ['order.prepare', 'order.confirm'];
  config.catalog.products = [{ id: 'pizza', name: 'Pizza', price: 50 }];

  const issues = validateBusinessConfig(config);
  assert.ok(issues.some((issue) => issue.includes('workflow.goal=order ainda não está habilitado')));
});

test('does not allow appointment config to disable explicit customer confirmation', async () => {
  const config = await readBusinessConfig();
  config.policies.requireCustomerConfirmation = false;

  const issues = validateBusinessConfig(config);
  assert.ok(issues.some((issue) => issue.includes('requireCustomerConfirmation deve ser true')));
});
