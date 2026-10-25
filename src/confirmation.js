export function isExplicitConfirmation(text) {
  if (typeof text !== 'string') return false;
  const value = text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
  return /^(sim|s|confirmo|confirmar|pode marcar|pode agendar|pode confirmar|esta certo|tudo certo|ok|pode ser)([.! ]|$)/.test(value);
}

export function isSafeAppointmentConfirmation({ text, pendingStart, selectionPreparedThisTurn = false }) {
  return Boolean(pendingStart) &&
    !selectionPreparedThisTurn &&
    isExplicitConfirmation(text);
}
