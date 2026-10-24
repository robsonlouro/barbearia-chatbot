import { fileURLToPath } from 'node:url';
import { loadBusinessConfig } from './business-config.js';
import { createBusinessRuntime } from './business-runtime.js';

const defaultConfigPath = fileURLToPath(new URL('../businesses/barbearia-classica.v1.json', import.meta.url));

export function loadBusinessRuntime(filePath = process.env.BUSINESS_CONFIG_PATH || defaultConfigPath) {
  return createBusinessRuntime(loadBusinessConfig(filePath));
}

// Compatibilidade temporária para os handlers que ainda operam com um negócio por processo.
export const defaultBusinessRuntime = loadBusinessRuntime();
export const BUSINESS = defaultBusinessRuntime.business;
