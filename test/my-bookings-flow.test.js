import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

// Ponta a ponta do caminho de produção: calendar.js -> HTTP -> apps-script/Code.gs (agenda falsa).
const SCRIPT_SECRET = 'TROQUE-ESTE-SEGREDO-ANTES-DE-PUBLICAR';
const events = [];
let createdCount = 0;
const calendar = {
  createEvent(title, start, end, options) {
    const tags = {};
    const id = `evt-${(createdCount += 1)}`;
    const event = {
      title, start, end, description: options.description,
      getId: () => id, getTitle: () => title,
      getStartTime: () => start, getEndTime: () => end,
      setTag: (key, value) => { tags[key] = value; }, getTag: (key) => tags[key] ?? null,
      deleteEvent: () => { events.splice(events.indexOf(event), 1); },
    };
    events.push(event);
    return event;
  },
  getEvents: (from, to) => events.filter((event) => event.start < to && event.end > from),
  getEventById: (id) => events.find((event) => event.getId() === id) || null,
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

test("a customer cancels their own booking and cannot cancel another customer's booking", async () => {
  const { cancelCustomerBooking, BookingCancellationError } = await import('../src/calendar.js');
  const barba = SERVICES.find((service) => service.id === 'barba');
  const day = DateTime.now().setZone('America/Sao_Paulo').plus({ days: 2 }).set({ hour: 15, minute: 0, second: 0, millisecond: 0 });
  await createBooking({ service: barba, start: day, customerName: 'Caio', chatId: '444', customerTag: telegramCustomerTag('444') });
  const [caio] = await listUpcomingBookings(telegramCustomerTag('444'));

  await assert.rejects(cancelCustomerBooking(telegramCustomerTag('555'), caio.id), (error) => error instanceof BookingCancellationError && error.code === 'not_found');
  assert.equal((await listUpcomingBookings(telegramCustomerTag('444'))).length, 1);

  const cancelled = await cancelCustomerBooking(telegramCustomerTag('444'), caio.id);
  assert.equal(cancelled.serviceName, 'Barba');
  assert.equal(cancelled.start.toMillis(), day.toMillis());
  assert.deepEqual(await listUpcomingBookings(telegramCustomerTag('444')), []);
  await assert.rejects(cancelCustomerBooking(telegramCustomerTag('444'), caio.id), (error) => error.code === 'not_found');
});

// Modelo falso: cada passo recebe as mensagens e devolve a próxima resposta do "modelo".
function scriptedModel(steps) {
  const known = ['consultar_horarios', 'selecionar_horario', 'confirmar_agendamento', 'consultar_meus_agendamentos', 'preparar_cancelamento', 'confirmar_cancelamento'];
  let call = 0;
  return {
    chat: { completions: { create: async ({ messages, tools }) => {
      assert.deepEqual(tools.map((tool) => tool.function.name), known);
      const step = steps[call++];
      assert.ok(step, 'o modelo foi chamado mais vezes que o roteiro');
      return { choices: [{ message: step(messages) }] };
    } } },
  };
}
const toolCall = (name, args = {}) => ({ role: 'assistant', content: null, tool_calls: [{ id: `call-${name}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
const say = (content) => ({ role: 'assistant', content });
const lastToolResult = (messages) => JSON.parse(messages.at(-1).content);

test('cancels by conversation: prepare in one turn, confirm in the next', async () => {
  const { answerWithAI } = await import('../src/ai.js');
  const { getSession } = await import('../src/store.js');
  const chatId = '777';
  const day = DateTime.now().setZone('America/Sao_Paulo').plus({ days: 3 }).set({ hour: 18, minute: 0, second: 0, millisecond: 0 });
  await createBooking({ service: SERVICES.find((s) => s.id === 'sobrancelha'), start: day, customerName: 'Rob', chatId, customerTag: telegramCustomerTag(chatId) });
  await createBooking({ service: SERVICES.find((s) => s.id === 'corte'), start: day.plus({ days: 1 }).set({ hour: 10 }), customerName: 'Rob', chatId, customerTag: telegramCustomerTag(chatId) });
  const ask = (text, steps, effects = {}) => getSession(chatId).then((session) => answerWithAI({ chatId, text, customerName: 'Rob', session, effects, client: scriptedModel(steps) }));

  // Turno 1: pede para cancelar a sobrancelha; nada é apagado ainda.
  const effects = {};
  let prepared;
  await ask('quero cancelar a sobrancelha', [
    () => toolCall('consultar_meus_agendamentos'),
    (messages) => toolCall('preparar_cancelamento', { booking_id: lastToolResult(messages).bookings.find((b) => b.service === 'Sobrancelha').booking_id }),
    (messages) => { prepared = lastToolResult(messages); return say('Confirma o cancelamento?'); },
  ], effects);
  assert.equal(prepared.ok, true);
  assert.equal(prepared.booking.service, 'Sobrancelha');
  assert.ok(effects.cancelPrompt.eventId);
  assert.equal((await listUpcomingBookings(telegramCustomerTag(chatId))).length, 2);

  // Uma pergunta não confirma.
  let refused;
  await ask('pode cancelar?', [() => toolCall('confirmar_cancelamento'), (messages) => { refused = lastToolResult(messages); return say('Confirma?'); }]);
  assert.equal(refused.ok, false);
  assert.equal((await listUpcomingBookings(telegramCustomerTag(chatId))).length, 2);

  // Turno seguinte: confirmação por texto cancela só a sobrancelha.
  let done;
  await ask('confirmo, pode cancelar', [() => toolCall('confirmar_cancelamento'), (messages) => { done = lastToolResult(messages); return say('Cancelado.'); }]);
  assert.equal(done.ok, true);
  assert.equal(done.cancelled.service, 'Sobrancelha');
  const left = await listUpcomingBookings(telegramCustomerTag(chatId));
  assert.deepEqual(left.map((b) => b.serviceName), ['Corte masculino']);
  assert.equal((await getSession(chatId)).pendingCancellation, null);
});

test('does not cancel in the same turn it prepared, nor without preparing', async () => {
  const { answerWithAI } = await import('../src/ai.js');
  const { getSession } = await import('../src/store.js');
  const chatId = '888';
  const day = DateTime.now().setZone('America/Sao_Paulo').plus({ days: 4 }).set({ hour: 11, minute: 0, second: 0, millisecond: 0 });
  await createBooking({ service: SERVICES.find((s) => s.id === 'barba'), start: day, customerName: 'Rui', chatId, customerTag: telegramCustomerTag(chatId) });
  const ask = (text, steps) => getSession(chatId).then((session) => answerWithAI({ chatId, text, customerName: 'Rui', session, client: scriptedModel(steps) }));

  let result;
  await ask('cancela', [() => toolCall('confirmar_cancelamento'), (messages) => { result = lastToolResult(messages); return say('Qual?'); }]);
  assert.equal(result.ok, false);

  await ask('quero cancelar, pode cancelar', [
    () => toolCall('preparar_cancelamento'),
    () => toolCall('confirmar_cancelamento'),
    (messages) => { result = lastToolResult(messages); return say('Confirma?'); },
  ]);
  assert.equal(result.ok, false);
  assert.equal((await listUpcomingBookings(telegramCustomerTag(chatId))).length, 1);
});
