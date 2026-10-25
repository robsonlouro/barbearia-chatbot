import { normalizeIdentity } from './identity.js';

const allowedStatuses = new Set(['awaiting_customer_confirmation', 'confirmed']);

function requireScopedIdentity(value) {
  const identity = normalizeIdentity(value);
  if (!identity.businessId) throw new Error('Pedido pendente precisa de identidade com businessId.');
  return identity;
}

function requireDraft(draft, identity) {
  if (!draft || typeof draft !== 'object' || Array.isArray(draft)) {
    throw new Error('Rascunho de pedido inválido.');
  }
  if (typeof draft.draftId !== 'string' || draft.draftId.trim() === '') {
    throw new Error('Rascunho de pedido precisa de draftId.');
  }
  if (draft.businessId !== identity.businessId) {
    throw new Error('Rascunho de pedido pertence a outro negócio.');
  }
  if (!Number.isInteger(draft.configVersion) || draft.configVersion < 1) {
    throw new Error('Rascunho de pedido precisa de configVersion válida.');
  }
  if (!allowedStatuses.has(draft.status)) {
    throw new Error('Estado do rascunho de pedido inválido.');
  }
}

/**
 * Stores one pending order draft inside the business-scoped conversation state.
 * The supplied session repository remains responsible for durable storage.
 */
export function createPendingOrderStore({ getSession, saveSession }) {
  if (typeof getSession !== 'function' || typeof saveSession !== 'function') {
    throw new Error('Dependências do repositório de pedidos pendentes inválidas.');
  }

  async function get(identityValue) {
    const identity = requireScopedIdentity(identityValue);
    const session = await getSession(identity);
    const draft = session?.pendingOrder;
    if (!draft) return null;
    requireDraft(draft, identity);
    return structuredClone(draft);
  }

  async function save(identityValue, draftValue) {
    const identity = requireScopedIdentity(identityValue);
    requireDraft(draftValue, identity);
    const draft = structuredClone(draftValue);
    const session = await getSession(identity);
    const existing = session?.pendingOrder;
    if (existing && existing.draftId !== draft.draftId &&
        existing.status === 'awaiting_customer_confirmation') {
      throw new Error('Já existe um pedido aguardando confirmação nesta conversa.');
    }
    await saveSession(identity, { ...session, businessId: identity.businessId, pendingOrder: draft });
  }

  async function clear(identityValue, draftId) {
    const identity = requireScopedIdentity(identityValue);
    if (typeof draftId !== 'string' || draftId.trim() === '') {
      throw new Error('draftId deve ser informado para limpar o pedido pendente.');
    }
    const session = await getSession(identity);
    if (session?.pendingOrder?.draftId !== draftId) return false;
    const { pendingOrder, ...rest } = session;
    await saveSession(identity, rest);
    return true;
  }

  return Object.freeze({ get, save, clear });
}
