import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadBusinessRegistry } from '../src/business-registry-loader.js';

const sourceConfigPath = fileURLToPath(new URL('../businesses/barbearia-classica.v1.json', import.meta.url));
const sourceRoutesPath = fileURLToPath(new URL('../businesses/channel-routes.v1.json', import.meta.url));

test('loads route-pinned business config and resolves its runtime', () => {
  const registry = loadBusinessRegistry({
    routeConfigPath: sourceRoutesPath,
    businessesDirectory: fileURLToPath(new URL('../businesses/', import.meta.url)),
  });

  const runtime = registry.resolve('telegram', 'telegram-primary');
  assert.equal(runtime.businessId, 'barbearia-classica');
  assert.equal(runtime.configVersion, 1);
  assert.equal(registry.resolve('instagram', 'telegram-primary'), null);
});

test('rejects invalid business IDs before using them in a file path', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'business-routes-'));
  try {
    const routesPath = join(directory, 'routes.json');
    await writeFile(routesPath, JSON.stringify({
      version: 1,
      routes: [{ channel: 'telegram', channelAccountId: 'bot', businessId: '../secret', businessVersion: 1 }],
    }));
    assert.throws(
      () => loadBusinessRegistry({ routeConfigPath: routesPath, businessesDirectory: directory }),
      /businessId inválido/,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('rejects a business file whose identity or version differs from the route pin', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'business-config-version-'));
  try {
    const businessesDirectory = join(directory, 'businesses');
    await mkdir(businessesDirectory);
    const definition = JSON.parse(await readFile(sourceConfigPath, 'utf8'));
    definition.version = 2;
    await writeFile(join(businessesDirectory, 'barbearia-classica.v1.json'), JSON.stringify(definition));
    const routesPath = join(directory, 'routes.json');
    await writeFile(routesPath, JSON.stringify({
      version: 1,
      routes: [{
        channel: 'telegram',
        channelAccountId: 'bot',
        businessId: 'barbearia-classica',
        businessVersion: 1,
      }],
    }));

    assert.throws(
      () => loadBusinessRegistry({ routeConfigPath: routesPath, businessesDirectory }),
      /não corresponde à rota/,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('rejects a route file that pins one business to multiple versions', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'business-multiple-versions-'));
  try {
    const routesPath = join(directory, 'routes.json');
    await writeFile(routesPath, JSON.stringify({
      version: 1,
      routes: [
        { channel: 'telegram', channelAccountId: 'bot-a', businessId: 'barbearia-classica', businessVersion: 1 },
        { channel: 'web', channelAccountId: 'widget-a', businessId: 'barbearia-classica', businessVersion: 2 },
      ],
    }));

    assert.throws(
      () => loadBusinessRegistry({ routeConfigPath: routesPath, businessesDirectory: directory }),
      /mais de uma versão/,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
