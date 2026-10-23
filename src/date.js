import { DateTime } from 'luxon';
import { config } from './config.js';

export function parseDate(text) {
  const value = text.toLowerCase().trim();
  const now = DateTime.now().setZone(config.timezone).startOf('day');
  if (value === 'hoje') return now;
  if (value === 'amanha' || value === 'amanhã') return now.plus({ days: 1 });
  const match = value.match(/^(\d{1,2})[\/-](\d{1,2})(?:[\/-](\d{2,4}))?$/);
  if (!match) return null;
  let year = match[3] ? Number(match[3]) : now.year;
  if (year < 100) year += 2000;
  const result = DateTime.fromObject({ year, month: Number(match[2]), day: Number(match[1]) }, { zone: config.timezone });
  return result.isValid ? result.startOf('day') : null;
}
export function formatDate(date) { return date.setLocale('pt-BR').toFormat('cccc, dd/LL/yyyy'); }
export function formatTime(date) { return date.toFormat('HH:mm'); }
