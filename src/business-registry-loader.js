import fs from 'node:fs';
import path from 'node:path';
import { loadBusinessConfig } from './business-config.js';
import { createBusinessRuntime } from './business-runtime.js';
import { createBusinessRegistry } from './business-registry.js';

const businessIdPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function readJson(filePath, label) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (error) {
    throw new Error(`Não foi possível ler ${label}: ${error.message}`, { cause: error });
  }
}

/**
 * Loads immutable business runtimes referenced by a versioned channel-route file.
 * The route file and business definitions are configuration inputs; this function
 * never reads credentials or connects to a channel provider.
 */
export function loadBusinessRegistry({ routeConfigPath, businessesDirectory }) {
  if (typeof routeConfigPath !== 'string' || routeConfigPath.trim() === '') {
    throw new Error('routeConfigPath deve ser informado.');
  }
  if (typeof businessesDirectory !== 'string' || businessesDirectory.trim() === '') {
    throw new Error('businessesDirectory deve ser informado.');
  }

  const routeConfig = readJson(routeConfigPath, 'a configuração de rotas');
  if (!routeConfig || typeof routeConfig !== 'object' || Array.isArray(routeConfig)) {
    throw new Error('A configuração de rotas deve ser um objeto.');
  }
  if (!Number.isInteger(routeConfig.version) || routeConfig.version < 1) {
    throw new Error('routeConfig.version deve ser um inteiro maior que zero.');
  }
  if (!Array.isArray(routeConfig.routes)) {
    throw new Error('routeConfig.routes deve ser uma lista.');
  }

  // Validate every pin before touching the filesystem so a broken file cannot
  // hide a more fundamental conflict in the route definition.
  const businessVersions = new Map();
  for (const [index, route] of routeConfig.routes.entries()) {
    if (!route || typeof route !== 'object' || Array.isArray(route)) {
      throw new Error(`routeConfig.routes[${index}] deve ser um objeto.`);
    }
    const { businessId, businessVersion } = route;
    if (typeof businessId !== 'string' || !businessIdPattern.test(businessId)) {
      throw new Error(`routeConfig.routes[${index}].businessId inválido.`);
    }
    if (!Number.isInteger(businessVersion) || businessVersion < 1) {
      throw new Error(`routeConfig.routes[${index}].businessVersion deve ser um inteiro maior que zero.`);
    }
    const pinnedVersion = businessVersions.get(businessId);
    if (pinnedVersion !== undefined && pinnedVersion !== businessVersion) {
      throw new Error(`O negócio ${businessId} referencia mais de uma versão na mesma configuração de rotas.`);
    }
    businessVersions.set(businessId, businessVersion);
  }

  const runtimesByVersion = new Map();
  for (const [businessId, businessVersion] of businessVersions) {
    const runtimeKey = `${businessId}@${businessVersion}`;
    const configPath = path.join(businessesDirectory, `${businessId}.v${businessVersion}.json`);
    const definition = loadBusinessConfig(configPath);
    if (definition.id !== businessId || definition.version !== businessVersion) {
      throw new Error(`A definição carregada não corresponde à rota ${businessId}@${businessVersion}.`);
    }
    runtimesByVersion.set(runtimeKey, createBusinessRuntime(definition));
  }

  return createBusinessRegistry({
    runtimes: [...runtimesByVersion.values()],
    routeConfig,
  });
}
