import fs from 'node:fs';
import path from 'node:path';

const directory = path.resolve('.data');
const file = path.join(directory, 'sessions.json');
fs.mkdirSync(directory, { recursive: true });

function read() {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; }
}
function write(data) { fs.writeFileSync(file, JSON.stringify(data, null, 2)); }

export function getSession(chatId) { return read()[String(chatId)] || { step: 'service' }; }
export function saveSession(chatId, session) {
  const data = read(); data[String(chatId)] = { ...session, updatedAt: new Date().toISOString() }; write(data);
}
export function clearSession(chatId) { const data = read(); delete data[String(chatId)]; write(data); }
