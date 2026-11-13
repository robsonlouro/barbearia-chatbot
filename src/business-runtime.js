import { validateBusinessConfig } from './business-config.js';

function deepFreeze(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

function normalize(value) {
  return value.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

export function createBusinessRuntime(definition) {
  const issues = validateBusinessConfig(definition);
  if (issues.length) {
    throw new Error('Configuração do negócio inválida:\n- ' + issues.join('\n- '));
  }

  const business = deepFreeze(JSON.parse(JSON.stringify(definition)));
  const services = deepFreeze(business.catalog.services.map((service) => ({
    ...service,
    duration: service.durationMinutes,
  })));
  const products = business.catalog.products;

  function findCatalogItem(text, items) {
    const normalizedText = normalize(text);
    return items.map((item) => ({
      item,
      matchLength: Math.max(0, ...(item.aliases || [])
        .map(normalize)
        .filter((alias) => normalizedText.includes(alias))
        .map((alias) => alias.length)),
    }))
      .filter((candidate) => candidate.matchLength > 0)
      .sort((a, b) => b.matchLength - a.matchLength)[0]?.item;
  }

  function formatCurrency(value) {
    return new Intl.NumberFormat(business.locale, {
      style: 'currency',
      currency: business.currency,
    }).format(value);
  }

  return Object.freeze({
    business,
    businessId: business.id,
    configVersion: business.version,
    locale: business.locale,
    timezone: business.timezone,
    schedule: business.schedule,
    capabilities: business.capabilities,
    services,
    products,
    findService(text) {
      return findCatalogItem(text, services);
    },
    findServiceById(serviceId) {
      return services.find((service) => service.id === serviceId) || null;
    },
    findProduct(text) {
      return findCatalogItem(text, products);
    },
    findProductById(productId) {
      return products.find((product) => product.id === productId) || null;
    },
    formatCurrency,
    isClosedWeekday(weekday) {
      return business.schedule.closedWeekdays.includes(weekday);
    },
  });
}
