import { fileURLToPath } from 'node:url';
import { loadBusinessConfig } from './business-config.js';

const defaultConfigPath = fileURLToPath(new URL('../businesses/barbearia-classica.v1.json', import.meta.url));
export const BUSINESS = loadBusinessConfig(process.env.BUSINESS_CONFIG_PATH || defaultConfigPath);
