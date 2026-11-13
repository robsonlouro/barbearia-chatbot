const supportedChannels = new Set(['telegram', 'instagram', 'web']);

function routeKey(channel, channelAccountId) {
  return JSON.stringify([channel, channelAccountId]);
}

function requireNonEmptyString(value, field) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(field + ' deve ser um texto não vazio.');
  }
  return value.trim();
}

export function createBusinessRegistry({ runtimes, routeConfig }) {
  if (!Array.isArray(runtimes)) throw new Error('runtimes deve ser uma lista.');
  if (!routeConfig || typeof routeConfig !== 'object' || Array.isArray(routeConfig)) {
    throw new Error('routeConfig deve ser um objeto versionado.');
  }
  if (!Number.isInteger(routeConfig.version) || routeConfig.version < 1) {
    throw new Error('routeConfig.version deve ser um inteiro maior que zero.');
  }
  if (!Array.isArray(routeConfig.routes)) throw new Error('routeConfig.routes deve ser uma lista.');

  const runtimeById = new Map();
  for (const runtime of runtimes) {
    const businessId = requireNonEmptyString(runtime?.businessId, 'runtime.businessId');
    if (runtimeById.has(businessId)) throw new Error('Runtime duplicado para o negócio: ' + businessId);
    runtimeById.set(businessId, runtime);
  }

  const runtimeByAccount = new Map();
  const normalizedRoutes = routeConfig.routes.map((route, index) => {
    if (!route || typeof route !== 'object' || Array.isArray(route)) {
      throw new Error('routeConfig.routes[' + index + '] deve ser um objeto.');
    }

    const channel = requireNonEmptyString(route.channel, 'route.channel').toLowerCase();
    if (!supportedChannels.has(channel)) {
      throw new Error('Canal não suportado na rota: ' + channel);
    }
    const channelAccountId = requireNonEmptyString(route.channelAccountId, 'route.channelAccountId');
    const businessId = requireNonEmptyString(route.businessId, 'route.businessId');
    if (!Number.isInteger(route.businessVersion) || route.businessVersion < 1) {
      throw new Error('route.businessVersion deve ser um inteiro maior que zero.');
    }
    const runtime = runtimeById.get(businessId);
    if (!runtime) throw new Error('A rota referencia um negócio sem runtime: ' + businessId);
    if (runtime.configVersion !== route.businessVersion) {
      throw new Error('Versão de configuração incompatível para o negócio: ' + businessId);
    }

    const key = routeKey(channel, channelAccountId);
    if (runtimeByAccount.has(key)) {
      throw new Error('Rota duplicada para a conta ' + channel + '/' + channelAccountId);
    }
    runtimeByAccount.set(key, runtime);
    return Object.freeze({ channel, channelAccountId, businessId, businessVersion: route.businessVersion });
  });

  const routes = Object.freeze(normalizedRoutes);
  return Object.freeze({
    version: routeConfig.version,
    routes,
    resolve(channel, channelAccountId) {
      if (typeof channel !== 'string' || typeof channelAccountId !== 'string') return null;
      return runtimeByAccount.get(routeKey(channel.trim().toLowerCase(), channelAccountId.trim())) || null;
    },
  });
}
