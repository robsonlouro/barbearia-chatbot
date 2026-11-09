import { InlineKeyboard } from 'grammy';

// Tocar no botão é a confirmação explícita. O botão leva a chave da proposta
// apresentada: um toque num resumo antigo não confirma o horário de outra proposta.
const CONFIRM_PREFIX = 'confirm:yes:';

export function confirmationKeyboard(confirmationKey) {
  if (typeof confirmationKey !== 'string' || confirmationKey.trim() === '') {
    throw new Error('confirmationKey é obrigatório para montar os botões de confirmação.');
  }
  // O Telegram limita callback_data a 64 bytes; um UUID ocupa 36.
  return new InlineKeyboard()
    .text('Confirmar agendamento', `${CONFIRM_PREFIX}${confirmationKey}`)
    .text('Escolher outro', 'confirm:no');
}

export const CONFIRM_CALLBACK_PATTERN = /^confirm:yes(?::(.+))?$/;

// Proposta aguardando o cliente: vale para o fluxo guiado (start) e para a IA (pendingStart).
export function pendingProposal(session) {
  if (!session || session.step !== 'confirm' || session.pendingApprovalId) return null;
  const start = session.pendingStart || session.start;
  if (!start || !session.confirmationKey) return null;
  return { start, confirmationKey: session.confirmationKey, serviceId: session.serviceId };
}

export function isCurrentProposal(session, confirmationKey) {
  const proposal = pendingProposal(session);
  return Boolean(proposal && confirmationKey && proposal.confirmationKey === confirmationKey);
}
