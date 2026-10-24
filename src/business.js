import { fileURLToPath } from 'node:url';
import { loadBusinessConfig } from './business-config.js';
import { createBusinessRuntime } from './business-runtime.js';

const defaultConfigPath = fileURLToPath(new URL('../businesses/barbearia-classica.v1.json', import.meta.url));

function applyLegacyEnvironmentOverrides(definition) {
  return {
    ...definition,
    displayName: process.env.BUSINESS_NAME || definition.displayName,
    timezone: process.env.TIMEZONE || definition.timezone,
    schedule: {
      ...definition.schedule,
      openingTime: process.env.OPENING_TIME || definition.schedule.openingTime,
      closingTime: process.env.CLOSING_TIME || definition.schedule.closingTime,
      slotIntervalMinutes: Number(process.env.SLOT_INTERVAL_MINUTES || definition.schedule.slotIntervalMinutes),
    },
  };
}

export function loadBusinessRuntime(filePath = process.env.BUSINESS_CONFIG_PATH || defaultConfigPath) {
  const definition = loadBusinessConfig(filePath);
  return createBusinessRuntime(applyLegacyEnvironmentOverrides(definition));
}

// Compatibilidade temporária para os handlers que ainda operam com um negócio por processo.
export const defaultBusinessRuntime = loadBusinessRuntime();
export const BUSINESS = defaultBusinessRuntime.business;
