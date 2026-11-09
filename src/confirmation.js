// A mensagem inteira precisa ser uma confirmação: "sim mas prefiro às 15h"
// começa com "sim", mas não autoriza a ação proposta.
const CONFIRMATION_PHRASES = [
  'sim', 's', 'confirmo', 'confirmar', 'confirmado', 'pode marcar', 'pode agendar',
  'pode confirmar', 'esta certo', 'ta certo', 'tudo certo', 'ok', 'pode ser',
];
// Cortesias aceitas junto da confirmação, nunca sozinhas.
const COURTESY_PHRASES = ['por favor', 'obrigado', 'obrigada'];

const phrasePattern = (phrases) => phrases.map((phrase) => phrase.replace(/ /g, '\\s+')).join('|');
const CONFIRMATION_PATTERN = new RegExp(
  `^(?:(?:${phrasePattern(COURTESY_PHRASES)})\\s+)*(?:${phrasePattern(CONFIRMATION_PHRASES)})` +
  `(?:\\s+(?:${phrasePattern([...CONFIRMATION_PHRASES, ...COURTESY_PHRASES])}))*$`,
);

export function isExplicitConfirmation(text) {
  if (typeof text !== 'string') return false;
  const value = text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    // Pontuação e emojis não mudam o sentido; letras e números continuam valendo.
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return CONFIRMATION_PATTERN.test(value);
}

export function isSafeAppointmentConfirmation({ text, pendingStart, selectionPreparedThisTurn = false }) {
  return Boolean(pendingStart) &&
    !selectionPreparedThisTurn &&
    isExplicitConfirmation(text);
}
