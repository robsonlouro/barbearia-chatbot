import { randomUUID } from 'node:crypto';
import { isExplicitConfirmation } from './confirmation.js';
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

/**
 * Orchestrates customer-confirmed orders without choosing a concrete commerce vendor.
 * The adapter must honor the supplied idempotency key.
 */
export function createOrderWorkflow({ runtime, orderAdapter, idFactory = randomUUID, now = () => new Date() }) {
  if (typeof orderAdapter?.createOrder !== 'function') {
    throw new Error('Adaptador de pedidos inválido: createOrder.');
  }
  if (typeof idFactory !== 'function') throw new Error('idFactory deve ser uma função.');

  const drafts = createOrderDraftService({ runtime });

  function assertCurrentDraft(draftId, draft) {
    if (!draft || typeof draft !== 'object' || draft.draftId !== draftId) {
      throw new Error('Rascunho do pedido inválido.');
    }
    if (draft.businessId !== runtime.businessId || draft.configVersion !== runtime.configVersion) {
      throw new Error('O rascunho pertence a outro negócio ou a uma versão antiga da configuração.');
    }
    if (draft.status !== 'awaiting_customer_confirmation') {
      throw new Error('O rascunho não está aguardando confirmação do cliente.');
    }
  }

  function prepareOrder({ items, turnId }) {
    const preparedTurnId = requireText(turnId, 'turnId');
    const draftId = requireText(idFactory(), 'draftId');
    const prepared = drafts.prepareOrder({ items });
    const createdAt = now();
    if (!(createdAt instanceof Date) || Number.isNaN(createdAt.getTime())) {
      throw new Error('now deve retornar uma data válida.');
    }
    return Object.freeze({
      ...prepared,
      draftId,
      preparedTurnId,
      createdAt: createdAt.toISOString(),
      presented: false,
      status: 'awaiting_customer_confirmation',
    });
  }

  function markPresented({ draftId, draft }) {
    assertCurrentDraft(draftId, draft);
    if (draft.presented) return draft;
    return Object.freeze({ ...draft, presented: true, presentedAt: now().toISOString() });
  }

  async function confirmOrder({ draftId, draft, confirmationText, turnId }) {
    assertCurrentDraft(draftId, draft);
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
    }, { idempotencyKey: draftId });

    return Object.freeze({ status: 'confirmed', draftId, order });
  }

  return Object.freeze({ prepareOrder, markPresented, confirmOrder });
}
