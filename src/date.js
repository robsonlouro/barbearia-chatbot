import { DateTime } from 'luxon';
import { config } from './config.js';

export function parseDate(text) {
  const value = text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
  const now = DateTime.now().setZone(config.timezone).startOf('day');
  if (value === 'hoje') return now;
  if (value === 'amanha') return now.plus({ days: 1 });

  const weekdayNames = {
    domingo: 7,
    dom: 7,
    segunda: 1,
    'segunda-feira': 1,
    seg: 1,
    terca: 2,
    'terca-feira': 2,
    ter: 2,
    quarta: 3,
    'quarta-feira': 3,
    qua: 3,
    quinta: 4,
    'quinta-feira': 4,
    qui: 4,
    sexta: 5,
    'sexta-feira': 5,
    sex: 5,
    sabado: 6,
    'sabado-feira': 6,
    sab: 6,
  };
  // "na próxima sexta", "sexta que vem", "nesta sexta-feira": a próxima ocorrência do dia.
  const weekdayText = value
    .replace(/^(?:(?:na|no|em|nesta|nessa|neste|nesse|esta|essa|este|esse|a|o|proxima|proximo)\s+)+/, '')
    .replace(/\s+(?:que vem|agora)$/, '')
    .replace(/\s+(feira|feiras)$/, '');
  const weekday = weekdayNames[weekdayText];
  if (weekday) {
    const daysAhead = (weekday - now.weekday + 7) % 7 || 7;
    return now.plus({ days: daysAhead });
  }

  const match = value.match(/^(\d{1,2})[\/-](\d{1,2})(?:[\/-](\d{2,4}))?$/);
  if (!match) return null;
  let year = match[3] ? Number(match[3]) : now.year;
  if (year < 100) year += 2000;
  const result = DateTime.fromObject({ year, month: Number(match[2]), day: Number(match[1]) }, { zone: config.timezone });
  return result.isValid ? result.startOf('day') : null;
}
export function formatDate(date) { return date.setLocale('pt-BR').toFormat('cccc, dd/LL/yyyy'); }
export function formatTime(date) { return date.toFormat('HH:mm'); }
