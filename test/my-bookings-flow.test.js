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

// Sessões locais isoladas por execução: store.js grava em ./.data relativo ao diretório atual.
const { mkdtempSync } = await import('node:fs');
const { tmpdir } = await import('node:os');
const { join } = await import('node:path');
process.chdir(mkdtempSync(join(tmpdir(), 'barbearia-test-')));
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

// Conversa real de produção: a IA preparou o pedido, mas a cada "sim" preparava de novo.
// A resposta digitada agora é decidida pelo sistema, sem passar pela IA.
test('a typed yes to a prepared cancellation cancels without asking the model', async () => {
  const { answerWithAI } = await import('../src/ai.js');
  const { getSession } = await import('../src/store.js');
  const { answerPendingCancellation } = await import('../src/cancellation.js');
  const chatId = '999';
  const day = DateTime.now().setZone('America/Sao_Paulo').plus({ days: 5 }).set({ hour: 10, minute: 30, second: 0, millisecond: 0 });
  await createBooking({ service: SERVICES.find((s) => s.id === 'corte'), start: day, customerName: 'Rob', chatId, customerTag: telegramCustomerTag(chatId) });

  await answerWithAI({ chatId, text: 'quero cancelar', customerName: 'Rob', session: await getSession(chatId), client: scriptedModel([
    () => toolCall('preparar_cancelamento'),
    () => say('Você confirma o cancelamento?'),
  ]) });
  assert.ok((await getSession(chatId)).pendingCancellation);

  // Mensagens que não são sim/não seguem para a IA.
  assert.equal(await answerPendingCancellation({ chatId, text: 'qual o horário mesmo?', session: await getSession(chatId) }), null);

  const reply = await answerPendingCancellation({ chatId, text: 'sim, confirmo', session: await getSession(chatId) });
  assert.match(reply, /Agendamento cancelado/);
  assert.deepEqual(await listUpcomingBookings(telegramCustomerTag(chatId)), []);
  const session = await getSession(chatId);
  assert.equal(session.pendingCancellation, null);
  assert.equal(session.history.at(-1).content, reply);

  // Sem pedido pendente, "sim" não cancela nada e segue para a IA.
  assert.equal(await answerPendingCancellation({ chatId, text: 'sim', session }), null);
});

test('a typed no keeps the booking, and a new booking proposal replaces the request', async () => {
  const { answerWithAI } = await import('../src/ai.js');
  const { getSession } = await import('../src/store.js');
  const { answerPendingCancellation, rememberPendingCancellation } = await import('../src/cancellation.js');
  const chatId = '1010';
  const day = DateTime.now().setZone('America/Sao_Paulo').plus({ days: 6 }).set({ hour: 9, minute: 0, second: 0, millisecond: 0 });
  await createBooking({ service: SERVICES.find((s) => s.id === 'barba'), start: day, customerName: 'Ana', chatId, customerTag: telegramCustomerTag(chatId) });
  const [booking] = await listUpcomingBookings(telegramCustomerTag(chatId));

  await rememberPendingCancellation(chatId, booking.id);
  assert.match(await answerPendingCancellation({ chatId, text: 'não, pode manter', session: await getSession(chatId) }) ?? '', /continua marcado/);
  assert.equal((await listUpcomingBookings(telegramCustomerTag(chatId))).length, 1);

  // Depois de pedir para cancelar, a pessoa escolhe um horário novo: o "sim" seguinte é da proposta.
  await rememberPendingCancellation(chatId, booking.id);
  const slotDay = day.plus({ days: 1 }).startOf('day');
  await answerWithAI({ chatId, text: 'na verdade quero marcar sobrancelha', customerName: 'Ana', session: await getSession(chatId), client: scriptedModel([
    () => toolCall('consultar_horarios', { service_id: 'sobrancelha', date: slotDay.toFormat('dd/LL/yyyy') }),
    (messages) => toolCall('selecionar_horario', { service_id: 'sobrancelha', start: lastToolResult(messages).slots[0].start }),
    () => say('Confirma?'),
  ]) });
  assert.equal((await getSession(chatId)).pendingCancellation, null);
  assert.equal(await answerPendingCancellation({ chatId, text: 'sim', session: await getSession(chatId) }), null);
  assert.equal((await listUpcomingBookings(telegramCustomerTag(chatId))).length, 1);
});

// Em 10/11 o modelo respondeu "foi confirmado" a um "sim, confirmo" digitado sem gravar nada.
// A resposta digitada agora é decidida pelo sistema, sem o modelo, como o botão.
test('a typed yes to a pending proposal books it without asking the model', async () => {
  const { answerWithAI } = await import('../src/ai.js');
  const { getSession } = await import('../src/store.js');
  const { answerPendingBooking } = await import('../src/booking-confirmation.js');
  const chatId = '1111';
  let slotDay = DateTime.now().setZone('America/Sao_Paulo').plus({ days: 8 }).startOf('day');
  if (slotDay.weekday === 7) slotDay = slotDay.plus({ days: 1 });
  let chosen;
  await answerWithAI({ chatId, text: 'quero barba', customerName: 'Rui', session: await getSession(chatId), client: scriptedModel([
    () => toolCall('consultar_horarios', { service_id: 'barba', date: slotDay.toFormat('dd/LL/yyyy') }),
    (messages) => { chosen = lastToolResult(messages).slots[2].start; return toolCall('selecionar_horario', { service_id: 'barba', start: chosen }); },
    () => say('Confirma?'),
  ]) });
  const ask = async (text) => answerPendingBooking({ chatId, text, session: await getSession(chatId), customerName: 'Rui' });

  // Sem confirmação clara, nada é decidido aqui: a mensagem segue para a IA.
  for (const text of ['sim, mas prefiro às 15h', 'pode ser às 10?', 'quero mudar', '10:30']) {
    assert.equal(await ask(text), null, text);
  }
  assert.deepEqual(await listUpcomingBookings(telegramCustomerTag(chatId)), []);

  assert.match(await ask('sim, confirmo'), /Agendamento confirmado!\n\nBarba\n/);
  const booked = await listUpcomingBookings(telegramCustomerTag(chatId));
  assert.equal(booked.length, 1);
  assert.equal(booked[0].start.toISO(), DateTime.fromISO(chosen, { zone: 'America/Sao_Paulo' }).toISO());
  // A proposta foi consumida: outro "sim" não cria um segundo evento.
  assert.equal(await ask('sim'), null);
  assert.equal((await listUpcomingBookings(telegramCustomerTag(chatId))).length, 1);
});

test('a typed yes for a slot taken meanwhile books nothing and drops the proposal', async () => {
  const { getSession, saveSession } = await import('../src/store.js');
  const { answerPendingBooking } = await import('../src/booking-confirmation.js');
  const chatId = '1212';
  let start = DateTime.now().setZone('America/Sao_Paulo').plus({ days: 9 }).set({ hour: 14, minute: 0, second: 0, millisecond: 0 });
  if (start.weekday === 7) start = start.plus({ days: 1 });
  await saveSession(chatId, { step: 'confirm', serviceId: 'corte', pendingStart: start.toISO(), confirmationKey: 'chave-1212' });
  await createBooking({ service: SERVICES.find((s) => s.id === 'corte'), start, customerName: 'Outro', chatId: '1313', customerTag: telegramCustomerTag('1313') });

  assert.match(await answerPendingBooking({ chatId, text: 'confirmo', session: await getSession(chatId) }), /acabou de ser ocupado/);
  assert.deepEqual(await listUpcomingBookings(telegramCustomerTag(chatId)), []);
  assert.equal(await answerPendingBooking({ chatId, text: 'sim', session: await getSession(chatId) }), null);
});

test('two simultaneous confirmations create a single booking', async () => {
  const { getSession, saveSession } = await import('../src/store.js');
  const { answerPendingBooking } = await import('../src/booking-confirmation.js');
  const chatId = '1414';
  let start = DateTime.now().setZone('America/Sao_Paulo').plus({ days: 10 }).set({ hour: 16, minute: 0, second: 0, millisecond: 0 });
  if (start.weekday === 7) start = start.plus({ days: 1 });
  await saveSession(chatId, { step: 'confirm', serviceId: 'barba', pendingStart: start.toISO(), confirmationKey: 'chave-1414' });
  const session = await getSession(chatId);
  const replies = await Promise.all([
    answerPendingBooking({ chatId, text: 'sim', session }),
    answerPendingBooking({ chatId, text: 'sim', session }),
  ]);
  assert.equal(replies.filter((reply) => /Agendamento confirmado/.test(reply)).length, 1);
  assert.equal(replies.filter((reply) => /Já estou confirmando/.test(reply)).length, 1);
  assert.equal((await listUpcomingBookings(telegramCustomerTag(chatId))).length, 1);
});

test('replies from the model reach the customer without Markdown', async () => {
  const { answerWithAI } = await import('../src/ai.js');
  const { getSession } = await import('../src/store.js');
  const reply = await answerWithAI({ chatId: '1515', text: 'oi', customerName: 'Lia', session: await getSession('1515'), client: scriptedModel([
    () => say('**Olá!** Qual serviço você quer?'),
  ]) });
  assert.equal(reply, 'Olá! Qual serviço você quer?');
  assert.equal((await getSession('1515')).history.at(-1).content, 'Olá! Qual serviço você quer?');
});

test('the model receives the dates of the message already resolved, even against the history', async () => {
  const { answerWithAI } = await import('../src/ai.js');
  const { parseDate } = await import('../src/date.js');
  const { saveSession, getSession } = await import('../src/store.js');
  const chatId = '1616';
  // Histórico de outra conversa em que "sexta que vem" virou outra data.
  await saveSession(chatId, { step: 'service', history: [
    { role: 'user', content: 'sobrancelha na sexta que vem' },
    { role: 'assistant', content: 'Sexta-feira, 20/11/2026, às 11:00.' },
  ] });
  let seen;
  await answerWithAI({ chatId, text: 'quero marcar um corte na sexta que vem', customerName: 'Lia', session: await getSession(chatId), client: scriptedModel([
    (messages) => { seen = [...messages]; return say('Para qual horário?'); },
  ]) });
  const note = seen.at(-1);
  assert.equal(note.role, 'system');
  assert.ok(note.content.includes(parseDate('sexta que vem').toFormat('dd/LL/yyyy')), note.content);
  assert.equal(seen.at(-2).content, 'quero marcar um corte na sexta que vem');
  // A nota vale só para o turno: não vai para o histórico.
  assert.ok((await getSession(chatId)).history.every((message) => message.role !== 'system'));
});
