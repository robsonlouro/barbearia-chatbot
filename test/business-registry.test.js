import test from 'node:test';
import assert from 'node:assert/strict';
import { createBusinessRegistry } from '../src/business-registry.js';

const barber = Object.freeze({ businessId: 'barbearia', configVersion: 1 });
const pizzeria = Object.freeze({ businessId: 'pizzaria', configVersion: 1 });
const runtimes = [barber, pizzeria];
const routeConfig = {
  version: 1,
  routes: [
    { channel: 'telegram', channelAccountId: 'bot-42', businessId: 'barbearia', businessVersion: 1 },
    { channel: 'instagram', channelAccountId: 'page-99', businessId: 'pizzaria', businessVersion: 1 },
    { channel: 'web', channelAccountId: 'site-widget-7', businessId: 'barbearia', businessVersion: 1 },
  ],
};

test('resolves channel accounts to independent business runtimes', () => {
  const registry = createBusinessRegistry({ runtimes, routeConfig });

  assert.equal(registry.version, 1);
  assert.equal(registry.resolve('telegram', 'bot-42'), barber);
  assert.equal(registry.resolve('instagram', 'page-99'), pizzeria);
  assert.equal(registry.resolve('web', 'site-widget-7'), barber);
  assert.equal(registry.resolve('TELEGRAM', 'bot-42'), barber);
});

test('does not fall back to another business for an unknown account', () => {
  const registry = createBusinessRegistry({ runtimes, routeConfig });

  assert.equal(registry.resolve('telegram', 'unknown-bot'), null);
  assert.equal(registry.resolve('instagram', 'bot-42'), null);
  assert.equal(registry.resolve(undefined, 'bot-42'), null);
});

test('rejects duplicate account routes after normalizing channel names', () => {
  const duplicateRoutes = {
    version: 1,
    routes: [
      { channel: 'telegram', channelAccountId: 'bot-42', businessId: 'barbearia', businessVersion: 1 },
      { channel: 'TELEGRAM', channelAccountId: 'bot-42', businessId: 'pizzaria', businessVersion: 1 },
    ],
  };

  assert.throws(
    () => createBusinessRegistry({ runtimes, routeConfig: duplicateRoutes }),
    /Rota duplicada/,
  );
});

test('rejects routes that reference a missing runtime or unsupported channel', () => {
  assert.throws(
    () => createBusinessRegistry({
      runtimes,
      routeConfig: {
        version: 1,
        routes: [{ channel: 'telegram', channelAccountId: 'bot-1', businessId: 'missing', businessVersion: 1 }],
      },
    }),
    /sem runtime/,
  );
  assert.throws(
    () => createBusinessRegistry({
      runtimes,
      routeConfig: {
        version: 1,
        routes: [{ channel: 'whatsapp', channelAccountId: 'account-1', businessId: 'barbearia', businessVersion: 1 }],
      },
    }),
    /Canal não suportado/,
  );
});

test('rejects a route pinned to a different business config version', () => {
  assert.throws(
    () => createBusinessRegistry({
      runtimes,
      routeConfig: {
        version: 1,
        routes: [{ channel: 'telegram', channelAccountId: 'bot-1', businessId: 'barbearia', businessVersion: 2 }],
      },
    }),
    /Versão de configuração incompatível/,
  );
});

test('validates and freezes the versioned route definition', () => {
  assert.throws(
    () => createBusinessRegistry({ runtimes, routeConfig: { version: 0, routes: [] } }),
    /version/,
  );
  assert.throws(
    () => createBusinessRegistry({
      runtimes,
      routeConfig: { version: 1, routes: [{ channel: 'telegram', channelAccountId: 'bot-1', businessId: 'barbearia' }] },
    }),
    /businessVersion/,
  );
  const registry = createBusinessRegistry({ runtimes, routeConfig });
  assert.equal(Object.isFrozen(registry.routes), true);
  assert.equal(Object.isFrozen(registry.routes[0]), true);
});
