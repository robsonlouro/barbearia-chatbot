export const SERVICES = [
  { id: 'corte', name: 'Corte masculino', duration: 45, price: 40, aliases: ['corte', 'cabelo', 'corte masculino'] },
  { id: 'barba', name: 'Barba', duration: 30, price: 30, aliases: ['barba', 'aparar barba'] },
  { id: 'corte-barba', name: 'Corte + barba', duration: 75, price: 65, aliases: ['corte e barba', 'corte + barba', 'combo'] },
  { id: 'sobrancelha', name: 'Sobrancelha', duration: 15, price: 15, aliases: ['sobrancelha', 'sobrancelhas'] },
];

export function findService(text) {
  const normalized = text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  return SERVICES.map((service) => ({
    service,
    matchLength: Math.max(0, ...service.aliases
      .map((alias) => alias.normalize('NFD').replace(/[\u0300-\u036f]/g, ''))
      .filter((alias) => normalized.includes(alias))
      .map((alias) => alias.length)),
  }))
    .filter((candidate) => candidate.matchLength > 0)
    .sort((a, b) => b.matchLength - a.matchLength)[0]?.service;
}
