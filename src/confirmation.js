// A mensagem inteira precisa ser uma confirmação: "sim mas prefiro às 15h"
// começa com "sim", mas não autoriza a ação proposta.
// Respostas afirmativas reais de clientes entram aqui; "pode sim" foi recusado em produção.
const CONFIRMATION_PHRASES = [
  'sim', 's', 'confirmo', 'confirmar', 'confirmado', 'confirma', 'pode marcar', 'pode agendar',
  'pode confirmar', 'pode sim', 'pode', 'esta certo', 'ta certo', 'tudo certo', 'certo', 'ok', 'okay',
  'pode ser', 'claro', 'claro que sim', 'com certeza', 'isso', 'isso mesmo', 'perfeito', 'fechado',
  'beleza', 'combinado',
];
// Cortesias aceitas junto da confirmação, nunca sozinhas.
const COURTESY_PHRASES = ['por favor', 'obrigado', 'obrigada'];

const phrasePattern = (phrases) => phrases.map((phrase) => phrase.replace(/ /g, '\\s+')).join('|');
const CONFIRMATION_PATTERN = new RegExp(
  `^(?:(?:${phrasePattern(COURTESY_PHRASES)})\\s+)*(?:${phrasePattern(CONFIRMATION_PHRASES)})` +
  `(?:\\s+(?:${phrasePattern([...CONFIRMATION_PHRASES, ...COURTESY_PHRASES])}))*$`,
);

// Respostas a "Confirma o cancelamento?" que só fazem sentido nesse contexto.
// Usadas apenas para cancelar; "pode cancelar" nunca confirma um agendamento.
const CANCELLATION_PHRASES = [
  'cancela', 'cancelar', 'cancele', 'pode cancelar', 'quero cancelar', 'eu quero cancelar',
  'desmarca', 'desmarcar', 'desmarque', 'pode desmarcar', 'quero desmarcar', 'eu quero desmarcar',
];
const CANCELLATION_PATTERN = new RegExp(
  `^(?:(?:${phrasePattern(COURTESY_PHRASES)})\\s+)*(?:${phrasePattern([...CONFIRMATION_PHRASES, ...CANCELLATION_PHRASES])})` +
  `(?:\\s+(?:${phrasePattern([...CONFIRMATION_PHRASES, ...CANCELLATION_PHRASES, ...COURTESY_PHRASES])}))*$`,
);

function normalizeAnswer(text) {
  if (typeof text !== 'string') return null;
  // "Pode ser às 17?" ou "está certo?" são perguntas, não autorização.
  if (text.includes('?')) return null;
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    // Pontuação e emojis não mudam o sentido; letras e números continuam valendo.
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isExplicitConfirmation(text) {
  const value = normalizeAnswer(text);
  return value !== null && CONFIRMATION_PATTERN.test(value);
}

// Respostas negativas a "Confirma o cancelamento?".
const KEEP_PHRASES = [
  'nao', 'n', 'manter', 'pode manter', 'mantem', 'mantenha', 'mantem sim', 'deixa', 'pode deixar', 'deixa quieto', 'deixa assim',
  'nao cancela', 'nao cancele', 'nao precisa', 'nao quero', 'nao quero cancelar', 'desisti', 'esquece',
];
const KEEP_PATTERN = new RegExp(
  `^(?:(?:${phrasePattern(COURTESY_PHRASES)})\\s+)*(?:${phrasePattern(KEEP_PHRASES)})` +
  `(?:\\s+(?:${phrasePattern([...KEEP_PHRASES, ...COURTESY_PHRASES])}))*$`,
);

export function isExplicitKeep(text) {
  const value = normalizeAnswer(text);
  return value !== null && KEEP_PATTERN.test(value);
}

export function isExplicitCancellation(text) {
  const value = normalizeAnswer(text);
  return value !== null && CANCELLATION_PATTERN.test(value);
}

export function isSafeAppointmentConfirmation({ text, pendingStart, selectionPreparedThisTurn = false }) {
  return Boolean(pendingStart) &&
    !selectionPreparedThisTurn &&
    isExplicitConfirmation(text);
}
