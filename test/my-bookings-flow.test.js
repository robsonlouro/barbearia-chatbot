import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

// Ponta a ponta do caminho de produção: calendar.js -> HTTP -> apps-script/Code.gs (agenda falsa).
const SCRIPT_SECRET = 'TROQUE-ESTE-SEGREDO-ANTES-DE-PUBLICAR';
const events = [];
const calendar = {
  createEvent(title, start, end, options) {
    const tags = {};
    const event = {
      title, start, end, description: options.description,
      getId: () => `evt-${events.length}`, getTitle: () => title,
      getStartTime: () => start, getEndTime: () => end,
      setTag: (key, value) => { tags[key] = value; }, getTag: (key) => tags[key] ?? null,
    };
    events.push(event);
    return event;
  },
  getEvents: (from, to) => events.filter((event) => event.start < to && event.end > from),
};
const script = { CalendarApp: { getDefaultCalendar: () => calendar, getCalendarById: () => calendar }, ContentService: { MimeType: { JSON: 'json' }, createTextOutput: (text) => ({ text, setMimeType() { return this; } }) } };
vm.createContext(script);
vm.runInContext(await readFile(new URL('../apps-script/Code.gs', import.meta.url), 'utf8'), script);

const server = createServer((req, res) => {
  let body = '';
  req.on('data', (chunk) => { body += chunk; });
  req.on('end', () => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(script.doPost({ postData: { contents: body } }).text);
  });
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

process.env.TELEGRAM_BOT_TOKEN ||= 'test-token';
process.env.GOOGLE_APPS_SCRIPT_URL = `http://127.0.0.1:${server.address().port}/`;
process.env.GOOGLE_APPS_SCRIPT_SECRET = SCRIPT_SECRET;
process.env.CUSTOMER_TAG_SECRET = 'chave_de_teste_para_etiquetas_0123456789';
delete process.env.SUPABASE_URL;
const { DateTime } = await import('luxon');
const { createBooking, listUpcomingBookings } = await import('../src/calendar.js');
const { telegramCustomerTag } = await import('../src/telegram-customer-tag.js');
const { SERVICES } = await import('../src/services.js');

test.after(() => new Promise((resolve) => server.close(resolve)));

test('a booking made for one customer is listed for them only, without exposing the chat id', async () => {
  const corte = SERVICES.find((service) => service.id === 'corte');
  const tomorrow = DateTime.now().setZone('America/Sao_Paulo').plus({ days: 1 }).set({ hour: 10, minute: 0, second: 0, millisecond: 0 });
  await createBooking({ service: corte, start: tomorrow, customerName: 'Ana', chatId: '111', customerTag: telegramCustomerTag('111') });
  await createBooking({ service: corte, start: tomorrow.plus({ hours: 2 }), customerName: 'Bia', chatId: '222', customerTag: telegramCustomerTag('222') });

  const ana = await listUpcomingBookings(telegramCustomerTag('111'));
  assert.equal(ana.length, 1);
  assert.equal(ana[0].serviceName, 'Corte masculino');
  assert.equal(ana[0].start.toMillis(), tomorrow.toMillis());
  assert.deepEqual(await listUpcomingBookings(telegramCustomerTag('333')), []);
  assert.ok(events.every((event) => !event.description.includes('111') && !event.description.includes('222')));
});
