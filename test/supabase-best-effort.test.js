import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';

// Apps Script falso que sempre cria o evento.
const server = createServer((req, res) => {
  req.resume();
  req.on('end', () => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, id: 'evt-1', title: 'Corte' }));
  });
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
test.after(() => new Promise((resolve) => server.close(resolve)));

process.env.TELEGRAM_BOT_TOKEN ||= 'test-token';
process.env.GOOGLE_APPS_SCRIPT_URL = `http://127.0.0.1:${server.address().port}/`;
process.env.GOOGLE_APPS_SCRIPT_SECRET = 'segredo-de-teste';
// Supabase configurado, mas inalcançável: a gravação auxiliar falha.
process.env.SUPABASE_URL = 'http://127.0.0.1:9';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'chave-de-teste';

const { DateTime } = await import('luxon');
const { createBooking } = await import('../src/calendar.js');
const { SERVICES } = await import('../src/services.js');

test('a booking created in the calendar succeeds even if Supabase fails', async () => {
  const errors = [];
  const original = console.error;
  console.error = (...args) => errors.push(args.join(' '));
  try {
    const booking = await createBooking({
      service: SERVICES[0],
      start: DateTime.now().plus({ days: 1 }).set({ hour: 10, minute: 0 }),
      customerName: 'Cliente',
      chatId: '1',
    });
    assert.equal(booking.id, 'evt-1');
  } finally {
    console.error = original;
  }
  assert.ok(errors.some((line) => line.includes('Supabase')), 'a falha precisa ficar no log');
});
