import fs from 'node:fs';
import path from 'node:path';
import { supabase } from './db.js';
import { BUSINESS } from './business.js';
import { businessIdentity, normalizeIdentity, identityKey } from './identity.js';
import { createSupabaseSessionStore } from './supabase-session-store.js';

const directory = path.resolve('.data');
const file = path.join(directory, 'sessions.json');
fs.mkdirSync(directory, { recursive: true });
const supabaseStore = supabase ? createSupabaseSessionStore(supabase) : null;

function readLocal() {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; }
}
function writeLocal(data) { fs.writeFileSync(file, JSON.stringify(data, null, 2)); }

function scopedIdentity(value) {
  const identity = normalizeIdentity(value);
  return identity.businessId
    ? identity
    : businessIdentity(BUSINESS.id, identity.channel, identity.externalId);
}

function legacyLocalKeys(identity) {
  if (identity.businessId !== 'barbearia-classica') return [];
  const legacy = [`${identity.channel}:${identity.externalId}`];
  // Historical local Telegram sessions were also stored under the raw chat ID.
  if (identity.channel === 'telegram') legacy.push(identity.externalId);
  return legacy;
}

export async function getSession(value) {
  const identity = scopedIdentity(value);
  if (supabaseStore) return supabaseStore.getSession(identity);

  const data = readLocal();
  const key = identityKey(identity);
  const legacySession = legacyLocalKeys(identity).map((legacyKey) => data[legacyKey]).find(Boolean);
  const session = data[key] || legacySession;
  return session ? { ...session, businessId: identity.businessId } : { step: 'service', businessId: identity.businessId };
}

export async function saveSession(value, session) {
  const identity = scopedIdentity(value);
  if (supabaseStore) return supabaseStore.saveSession(identity, session);

  const data = readLocal();
  const key = identityKey(identity);
  data[key] = { ...session, businessId: identity.businessId, updatedAt: new Date().toISOString() };
  for (const legacyKey of legacyLocalKeys(identity)) delete data[legacyKey];
  writeLocal(data);
}

export async function clearSession(value) {
  const identity = scopedIdentity(value);
  if (supabaseStore) return supabaseStore.clearSession(identity);

  const data = readLocal();
  delete data[identityKey(identity)];
  for (const legacyKey of legacyLocalKeys(identity)) delete data[legacyKey];
  writeLocal(data);
}
