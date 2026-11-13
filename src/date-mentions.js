import { parseDate, formatDate } from './date.js';
import { defaultBusinessRuntime } from './business.js';

// Em 12/11/2026 (quinta) o modelo respondeu "A próxima sexta é dia 20/11" sem
// consultar nada, puxado pelo histórico. Regras no prompt não bastaram: as datas
// citadas pelo cliente são resolvidas aqui e entregues prontas ao modelo.
const WEEKDAY = String.raw`(?:segunda|terca|quarta|quinta|sexta|sabado|domingo)(?:[- ]feira)?`;
const AMBIGUOUS = [
  new RegExp(String.raw`\b${WEEKDAY}\s+da\s+(?:outra\s+semana|semana\s+que\s+vem|proxima\s+semana)\b`, 'g'),
  new RegExp(String.raw`\b(?:a|na|no|o)\s+outr[ao]\s+${WEEKDAY}\b`, 'g'),
  /\b(?:semana que vem|proxima semana|outra semana)\b/g,
  /\bdaqui a (?:\d+|um|uma|dois|duas|tres) (?:dias?|semanas?)\b/g,
];
const SIMPLE = new RegExp(
  String.raw`\b(?:(?:na|no|nesta|nessa|neste|nesse|esta|essa|este|esse|proxima|proximo)\s+)*${WEEKDAY}(?:\s+(?:que vem|agora))?\b|\b(?:hoje|amanha)\b`,
  'g',
);

const normalize = (text) => text.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

export function dateMentions(text, runtime = defaultBusinessRuntime, options = {}) {
  if (typeof text !== 'string') return { resolved: [], ambiguous: [] };
  let value = normalize(text);
  const ambiguous = [];
  for (const pattern of AMBIGUOUS) {
    value = value.replace(pattern, (match) => { ambiguous.push(match); return ' '; });
  }
  const resolved = [];
  for (const [expression] of value.matchAll(SIMPLE)) {
    const date = parseDate(expression, runtime, options);
    if (date && !resolved.some((item) => item.date.equals(date))) resolved.push({ expression, date });
  }
  return { resolved, ambiguous };
}

// Nota de sistema para o turno atual; null quando a mensagem não cita datas.
export function dateMentionsNote(text, runtime = defaultBusinessRuntime, options = {}) {
  const { resolved, ambiguous } = dateMentions(text, runtime, options);
  if (!resolved.length && !ambiguous.length) return null;
  const lines = ['Datas da última mensagem do cliente, já resolvidas pelo sistema. Use exatamente estas, mesmo que o histórico diga outra coisa:'];
  for (const { expression, date } of resolved) lines.push(`- "${expression}" = ${formatDate(date, runtime)}`);
  for (const expression of ambiguous) lines.push(`- "${expression}" é ambíguo: pergunte a data exata (dia e mês) antes de consultar horários.`);
  return lines.join('\n');
}
