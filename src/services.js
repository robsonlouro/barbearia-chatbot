import { defaultBusinessRuntime } from './business.js';

// Fachada temporária: os handlers atuais continuam usando estas funções enquanto
// as dependências de negócio são migradas para BusinessRuntime explicitamente.
export const SERVICES = defaultBusinessRuntime.services;
export const findService = defaultBusinessRuntime.findService;
export const formatCurrency = defaultBusinessRuntime.formatCurrency;
