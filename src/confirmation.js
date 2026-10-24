export function isExplicitConfirmation(text) {
  const value = text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
  return /^(sim|s|confirmo|confirmar|pode marcar|pode agendar|pode confirmar|esta certo|tudo certo|ok|pode ser)([.! ]|$)/.test(value);
}
