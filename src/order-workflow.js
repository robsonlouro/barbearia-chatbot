import { randomUUID } from 'node:crypto';
import { isExplicitConfirmation } from './confirmation.js';
import { normalizeIdentity } from './identity.js';
import { createOrderDraftService } from './order-draft.js';

function requireText(value, field) {
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`${field} deve ser um texto não vazio.`);
  return value.trim();
}

function sameLines(left, right) {
  return JSON.stringify(left.map(({ productId, name, quantity, unitPrice, lineTotal }) => ({
    productId, name, quantity, unitPrice, lineTotal,
  }))) === JSON.stringify(right.map(({ productId, name, quantity, unitPrice, lineTotal }) => ({
    productId, name, quantity, unitPrice, lineTotal,
  })));
}

function toIsoDate(value) {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
    throw new Error('now deve retornar uma data válida.');
  }
  return value.toISOString();
}

/**
 * Orchestrates customer-confirmed orders without choosing a concrete commerce vendor.
 * The draft store is business-scoped; the adapter must honor the supplied idempotency key.
 */
export function createOrderWorkflow({ runtime, orderAdapter, draftStore, idFactory = randomUUID, now = () => new Date() }) {
  if (!runtime?.businessId) throw new Error('BusinessRuntime ausente.');
  if (typeof orderAdapter?.createOrder !== 'function') {
    throw new Error('Adaptador de pedidos inválido: createOrder.');
  }
  if (typeof draftStore?.get !== 'function' ||
      typeof draftStore?.save !== 'function' ||
      typeof draftStore?.clear !== 'function') {
    throw new Error('Repositório de pedidos pendentes inválido.');
  }
  if (typeof idFactory !== 'function') throw new Error('idFactory deve ser uma função.');

  const drafts = createOrderDraftService({ runtime });

  function requireIdentity(identityValue) {
    const identity = normalizeIdentity(identityValue);
    if (!identity.businessId) throw new Error('Identidade do pedido precisa de businessId.');
    if (identity.businessId !== runtime.businessId) {
      throw new Error('Identidade do pedido pertence a outro negócio.');
    }
    return identity;
  }

  function assertCurrentDraft(draft) {
    if (!draft || typeof draft !== 'object') throw new Error('Rascunho de pedido não encontrado.');
    if (draft.businessId !== runtime.businessId || draft.configVersion !== runtime.configVersion) {
      throw new Error('O rascunho pertence a outro negócio ou a uma versão antiga da configuração.');
    }
    if (draft.status !== 'awaiting_customer_confirmation') {
      throw new Error('O rascunho não está aguardando confirmação do cliente.');
    }
  }

  async function prepareOrder({ identity: identityValue, items, turnId }) {
    const identity = requireIdentity(identityValue);
    const preparedTurnId = requireText(turnId, 'turnId');
    const draftId = requireText(idFactory(), 'draftId');
    const prepared = drafts.prepareOrder({ items });
    const draft = Object.freeze({
      ...prepared,
      draftId,
      preparedTurnId,
      createdAt: toIsoDate(now()),
      presented: false,
      status: 'awaiting_customer_confirmation',
    });
    await draftStore.save(identity, draft);
    return draft;
  }

  async function markPresented({ identity: identityValue, draftId }) {
    const identity = requireIdentity(identityValue);
    const expectedId = requireText(draftId, 'draftId');
    const draft = await draftStore.get(identity);
    if (!draft || draft.draftId !== expectedId) return { status: 'draft_not_found' };
    assertCurrentDraft(draft);
    if (draft.presented) return draft;

    const presentedDraft = Object.freeze({
      ...draft,
      presented: true,
      presentedAt: toIsoDate(now()),
    });
    await draftStore.save(identity, presentedDraft);
    return presentedDraft;
  }

  async function confirmOrder({ identity: identityValue, confirmationText, turnId }) {
    const identity = requireIdentity(identityValue);
    const draft = await draftStore.get(identity);
    if (!draft) return { status: 'draft_not_found' };
    if (draft.businessId !== runtime.businessId || draft.configVersion !== runtime.configVersion) {
      throw new Error('O rascunho pertence a outro negócio ou a uma versão antiga da configuração.');
    }
    if (draft.status === 'confirmed') {
      return { status: 'already_confirmed', draftId: draft.draftId, order: draft.orderResult };
    }
    assertCurrentDraft(draft);

    const confirmationTurnId = requireText(turnId, 'turnId');
    if (confirmationTurnId === draft.preparedTurnId) {
      return { status: 'confirmation_required_in_later_turn' };
    }
    if (!draft.presented) return { status: 'draft_not_presented' };
    if (!isExplicitConfirmation(confirmationText)) return { status: 'explicit_confirmation_required' };

    // Rebuild all amounts from the active immutable catalog; never trust stored/model amounts.
    const verified = drafts.prepareOrder({
      items: draft.items.map(({ productId, quantity }) => ({ productId, quantity })),
    });
    if (verified.currency !== draft.currency ||
        verified.total !== draft.total ||
        !sameLines(verified.items, draft.items)) {
      throw new Error('O rascunho foi alterado ou os preços mudaram. Prepare um novo resumo antes de confirmar.');
    }

    const order = await orderAdapter.createOrder({
      businessId: verified.businessId,
      configVersion: verified.configVersion,
      currency: verified.currency,
      items: verified.items,
      total: verified.total,
    }, { idempotencyKey: draft.draftId });
    if (order === undefined || order === null) {
      throw new Error('O adaptador de pedidos não retornou uma confirmação válida.');
    }

    const confirmedDraft = Object.freeze({
      ...draft,
      status: 'confirmed',
      orderResult: order,
      confirmedAt: toIsoDate(now()),
    });
    await draftStore.save(identity, confirmedDraft);
    return Object.freeze({ status: 'confirmed', draftId: draft.draftId, order });
  }

  async function cancelOrder({ identity: identityValue, draftId }) {
    const identity = requireIdentity(identityValue);
    const draft = await draftStore.get(identity);
    if (!draft || draft.draftId !== draftId) return { status: 'draft_not_found' };
    if (draft.status === 'confirmed') return { status: 'already_confirmed' };
    await draftStore.clear(identity, draftId);
    return { status: 'cancelled' };
  }

  return Object.freeze({ prepareOrder, markPresented, confirmOrder, cancelOrder });
}
