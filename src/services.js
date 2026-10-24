import { BUSINESS } from './business.js';

export const SERVICES = BUSINESS.catalog.services.map((service) => ({
  ...service,
  duration: service.durationMinutes,
}));

export function formatCurrency(value) {
  return new Intl.NumberFormat(BUSINESS.locale, {
    style: 'currency',
    currency: BUSINESS.currency,
  }).format(value);
}

export function findService(text) {
  const normalized = text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  return SERVICES.map((service) => ({
    service,
    matchLength: Math.max(0, ...(service.aliases || [])
      .map((alias) => alias.normalize('NFD').replace(/[\u0300-\u036f]/g, ''))
      .filter((alias) => normalized.includes(alias))
      .map((alias) => alias.length)),
  }))
    .filter((candidate) => candidate.matchLength > 0)
    .sort((a, b) => b.matchLength - a.matchLength)[0]?.service;
}
