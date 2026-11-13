import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

// Ponta a ponta do cancelamento: IA (modelo falso) -> calendar.js -> HTTP -> apps-script/Code.gs.
const events = [];
let created = 0;
const calendar = {
  createEvent(title, start, end, options) {
    const tags = {};
    const id = `evt-${(created += 1)}`;
    const event = {
      title, start, end, description: options.description,
      getId: () => id, getTitle: () => title, getStartTime: () => start, getEndTime: () => end,
      setTag: (key, value) => { tags[key] = value; }, getTag: (key) => tags[key] ?? null,
      deleteEvent: () => { events.splice(events.indexOf(event), 1); },
    };
    events.push(event);
    return event;
  },
  getEvents: (from, to) => events.filter((event) => event.start < to && event.end > from),
  getEventById: (id) => events.find((event) => event.getId() === id) || null,
};
const script = {
  CalendarApp: { getDefaultCalendar: () => calendar, getCalendarById: () => calendar },
  ContentService: { MimeType: { JSON: 'json' }, createTextOutput: (text) => ({ text, setMimeType() { return this; } }) },
};
vm.createContext(script);
vm.runInContext(await readFile(new URL('../apps-script/Code.gs', import.meta.url), 'utf8'), script);
// Simula o Apps Script recusando o segredo, como em 12/11/2026.
let appsScriptDown = false;
const server = createServer((req, res) => {
  let body = '';
  req.on('data', (chunk) => { body += chunk; });
  req.on('end', () => {
    res.writeHead(200, { 'content-type': 'application/json' });
    if (appsScriptDown) return res.end(JSON.stringify({ ok: false, error: 'unauthorized' }));
    res.end(script.doPost({ postData: { contents: body } }).text);
  });
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
test.after(() => new Promise((resolve) => server.close(resolve)));

process.env.TELEGRAM_BOT_TOKEN ||= 'test-token';
process.env.GOOGLE_APPS_SCRIPT_URL = `http://127.0.0.1:${server.address().port}/`;
process.env.GOOGLE_APPS_SCRIPT_SECRET = 'TROQUE-ESTE-SEGREDO-ANTES-DE-PUBLICAR';
process.env.CUSTOMER_TAG_SECRET = 'chave_de_teste_para_etiquetas_0123456789';
delete process.env.SUPABASE_URL;
const { DateTime } = await import('luxon');
const { answerWithAI } = await import('../src/ai.js');
const { businessIdentity } = await import('../src/identity.js');
const { defaultBusinessRuntime: runtime } = await import('../src/business.js');
const { createBookingService } = await import('../src/booking-service.js');
const { createCancellationService } = await import('../src/cancellation.js');
const calendarAdapter = await import('../src/calendar.js');
const { customerTag } = await import('../src/customer-tag.js');

const bookingService = createBookingService({ runtime, calendar: calendarAdapter });
const tagFor = (identity) => customerTag(identity, process.env.CUSTOMER_TAG_SECRET);

function memorySessionStore() {
  const sessions = new Map();
  const key = (identity) => `${identity.businessId}:${identity.channel}:${identity.externalId}`;
  return {
    getSession: async (identity) => structuredClone(sessions.get(key(identity)) || { step: 'service' }),
    saveSession: async (identity, session) => { sessions.set(key(identity), structuredClone(session)); },
    clearSession: async (identity) => { sessions.delete(key(identity)); },
  };
}

// Modelo falso: cada passo recebe as mensagens e devolve a próxima resposta do "modelo".
function scriptedModel(steps) {
  let call = 0;
  return {
    chat: {
      completions: {
        create: async ({ messages }) => {
          const step = steps[call++];
          assert.ok(step, 'o modelo foi chamado mais vezes que o roteiro');
          return { choices: [{ message: step(messages) }] };
        },
      },
    },
  };
}
let callId = 0;
const toolCall = (name, args = {}) => ({ role: 'assistant', content: null, tool_calls: [{ id: `call-${(callId += 1)}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
const say = (content) => ({ role: 'assistant', content });
const lastToolResult = (messages) => JSON.parse(messages.at(-1).content);

async function book(identity, serviceId, start) {
  const service = runtime.findServiceById(serviceId);
  await calendarAdapter.createBooking({ service, start, customerName: 'Cliente', chatId: identity.externalId, customerTag: tagFor(identity) }, runtime);
}
const future = (days, hour) => DateTime.now().setZone(runtime.timezone).plus({ days }).set({ hour, minute: 0, second: 0, millisecond: 0 });
const upcoming = (identity) => bookingService.listUpcomingBookings({ customerTag: tagFor(identity) });

test('prepares by conversation and cancels on a typed yes without the model', async () => {
  const sessions = memorySessionStore();
  const identity = businessIdentity(runtime.businessId, 'telegram', '777');
  const cancellation = createCancellationService({ runtime, bookingService, sessionStore: sessions, customerTagFor: tagFor });
  await book(identity, 'sobrancelha', future(3, 18));
  await book(identity, 'corte', future(4, 10));

  const effects = {};
  let prepared;
  await answerWithAI({
    identity, text: 'quero cancelar a sobrancelha', customerName: 'Rob', session: await sessions.getSession(identity), businessRuntime: runtime, sessionStore: sessions, effects,
    modelClient: scriptedModel([
      () => toolCall('consultar_meus_agendamentos'),
      (messages) => toolCall('preparar_cancelamento', { booking_id: lastToolResult(messages).bookings.find((b) => b.service === 'Sobrancelha').booking_id }),
      (messages) => { prepared = lastToolResult(messages); return say('Confirma o cancelamento?'); },
    ]),
  });
  assert.equal(prepared.ok, true);
  assert.equal(prepared.booking.service, 'Sobrancelha');
  assert.ok(effects.cancelPrompt.eventId);
  assert.equal((await upcoming(identity)).length, 2);

  // Pergunta não confirma e segue para a IA.
  assert.equal(await cancellation.answerPending({ identity, text: 'pode cancelar?', session: await sessions.getSession(identity) }), null);

  const reply = await cancellation.answerPending({ identity, text: 'sim, confirmo', session: await sessions.getSession(identity) });
  assert.match(reply, /Agendamento cancelado/);
  assert.deepEqual((await upcoming(identity)).map((b) => b.serviceName), ['Corte masculino']);
  const session = await sessions.getSession(identity);
  assert.equal(session.pendingCancellation, null);
  assert.equal(session.history.at(-1).content, reply);
});

test('does not cancel in the same turn it prepared, nor a booking of another customer', async () => {
  const sessions = memorySessionStore();
  const owner = businessIdentity(runtime.businessId, 'telegram', '888');
  const other = businessIdentity(runtime.businessId, 'telegram', '999');
  const cancellation = createCancellationService({ runtime, bookingService, sessionStore: sessions, customerTagFor: tagFor });
  await book(owner, 'barba', future(5, 11));
  const [booking] = await upcoming(owner);

  let result;
  await answerWithAI({
    identity: owner, text: 'quero cancelar, pode cancelar', customerName: 'Rui', session: await sessions.getSession(owner), businessRuntime: runtime, sessionStore: sessions,
    modelClient: scriptedModel([
      () => toolCall('preparar_cancelamento'),
      () => toolCall('confirmar_cancelamento'),
      (messages) => { result = lastToolResult(messages); return say('Confirma?'); },
    ]),
  });
  assert.equal(result.ok, false);
  assert.equal((await upcoming(owner)).length, 1);

  // Outra pessoa com o ID do evento em mãos (botão forjado) não cancela.
  assert.deepEqual(await cancellation.cancel(other, booking.id), { ok: false, reason: 'not_found' });
  assert.equal((await upcoming(owner)).length, 1);

  // "Não" mantém.
  await cancellation.remember(owner, booking.id);
  assert.match(await cancellation.answerPending({ identity: owner, text: 'não, pode manter', session: await sessions.getSession(owner) }), /continua marcado/);
  assert.equal((await upcoming(owner)).length, 1);
});

test('a new booking proposal replaces a pending cancellation', async () => {
  const sessions = memorySessionStore();
  const identity = businessIdentity(runtime.businessId, 'telegram', '1010');
  const cancellation = createCancellationService({ runtime, bookingService, sessionStore: sessions, customerTagFor: tagFor });
  await book(identity, 'barba', future(6, 9));
  const [booking] = await upcoming(identity);
  await cancellation.remember(identity, booking.id);

  let day = future(7, 0).startOf('day');
  if (day.weekday === 7) day = day.plus({ days: 1 });
  await answerWithAI({
    identity, text: 'na verdade quero marcar sobrancelha', customerName: 'Ana', session: await sessions.getSession(identity), businessRuntime: runtime, sessionStore: sessions,
    modelClient: scriptedModel([
      () => toolCall('consultar_horarios', { service_id: 'sobrancelha', date: day.toFormat('dd/LL/yyyy') }),
      (messages) => toolCall('selecionar_horario', { service_id: 'sobrancelha', start: lastToolResult(messages).slots[0].start }),
      () => say('Confirma?'),
    ]),
  });
  assert.equal((await sessions.getSession(identity)).pendingCancellation, null);
  assert.equal(await cancellation.answerPending({ identity, text: 'sim', session: await sessions.getSession(identity) }), null);
  assert.equal((await upcoming(identity)).length, 1);
});

test('replies from the model reach the customer without Markdown', async () => {
  const sessions = memorySessionStore();
  const identity = businessIdentity(runtime.businessId, 'telegram', '1515');
  const reply = await answerWithAI({
    identity, text: 'oi', customerName: 'Lia', session: await sessions.getSession(identity), businessRuntime: runtime, sessionStore: sessions,
    modelClient: scriptedModel([() => say('**Olá!** Qual serviço você quer?')]),
  });
  assert.equal(reply, 'Olá! Qual serviço você quer?');
  assert.equal((await sessions.getSession(identity)).history.at(-1).content, 'Olá! Qual serviço você quer?');
});

// Em 10/11 o modelo respondeu "foi confirmado" a um "sim, confirmo" digitado sem gravar nada.
// A resposta digitada agora é decidida pelo sistema, pelo mesmo caminho do botão.
const { createAppointmentConfirmationService } = await import('../src/appointment-confirmation.js');
const { createProposalConfirmation } = await import('../src/proposal-confirmation.js');
// Como em produção: o Code.gs atual não grava a chave idempotente.
function proposalConfirmationFor(sessions) {
  return createProposalConfirmation({
    runtime,
    appointmentConfirmation: createAppointmentConfirmationService({ runtime, bookingService, calendarSupportsIdempotency: false, inFlight: new Set() }),
    sessionStore: sessions,
    customerTagFor: tagFor,
  });
}
async function propose(sessions, identity, serviceId, daysAhead, slotIndex = 2) {
  let day = future(daysAhead, 0).startOf('day');
  if (day.weekday === 7) day = day.plus({ days: 1 });
  let chosen;
  await answerWithAI({
    identity, text: `quero ${serviceId}`, customerName: 'Rui', session: await sessions.getSession(identity), businessRuntime: runtime, sessionStore: sessions,
    modelClient: scriptedModel([
      () => toolCall('consultar_horarios', { service_id: serviceId, date: day.toFormat('dd/LL/yyyy') }),
      (messages) => { chosen = lastToolResult(messages).slots[slotIndex].start; return toolCall('selecionar_horario', { service_id: serviceId, start: chosen }); },
      () => say('Confirma?'),
    ]),
  });
  return chosen;
}

test('a typed yes to a pending proposal books it without asking the model', async () => {
  const sessions = memorySessionStore();
  const identity = businessIdentity(runtime.businessId, 'telegram', '1111');
  const proposals = proposalConfirmationFor(sessions);
  const chosen = await propose(sessions, identity, 'barba', 8);
  const ask = async (text) => proposals.answerTyped({ identity, text, session: await sessions.getSession(identity), customerName: 'Rui' });

  // Sem confirmação clara, nada é decidido aqui: a mensagem segue para a IA.
  for (const text of ['sim, mas prefiro às 15h', 'pode ser às 10?', 'quero mudar', '10:30']) {
    assert.equal(await ask(text), null, text);
  }
  assert.deepEqual(await upcoming(identity), []);

  assert.match(await ask('sim, confirmo'), /Agendamento confirmado!\n\nBarba\n/);
  const booked = await upcoming(identity);
  assert.equal(booked.length, 1);
  assert.equal(booked[0].start.toMillis(), DateTime.fromISO(chosen).toMillis());
  // A proposta foi consumida: outro "sim" não cria um segundo evento.
  assert.equal(await ask('sim'), null);
  assert.equal((await upcoming(identity)).length, 1);
});

test('a typed yes does nothing while a staff approval is pending', async () => {
  const sessions = memorySessionStore();
  const identity = businessIdentity(runtime.businessId, 'telegram', '1212');
  await propose(sessions, identity, 'corte', 9);
  await sessions.saveSession(identity, { ...(await sessions.getSession(identity)), pendingApprovalId: 'apr-1' });
  assert.equal(await proposalConfirmationFor(sessions).answerTyped({ identity, text: 'sim', session: await sessions.getSession(identity) }), null);
  assert.deepEqual(await upcoming(identity), []);
});

test('two simultaneous confirmations create a single booking', async () => {
  const sessions = memorySessionStore();
  const identity = businessIdentity(runtime.businessId, 'telegram', '1414');
  const proposals = proposalConfirmationFor(sessions);
  await propose(sessions, identity, 'barba', 10, 4);
  const session = await sessions.getSession(identity);
  const replies = await Promise.all([
    proposals.answerTyped({ identity, text: 'sim', session }),
    proposals.answerTyped({ identity, text: 'sim', session }),
  ]);
  assert.equal(replies.filter((reply) => /Agendamento confirmado/.test(reply)).length, 1);
  assert.equal(replies.filter((reply) => /Já estou confirmando/.test(reply)).length, 1);
  assert.equal((await upcoming(identity)).length, 1);
});

test('the model receives the dates of the message already resolved, even against the history', async () => {
  const { parseDate } = await import('../src/date.js');
  const sessions = memorySessionStore();
  const identity = businessIdentity(runtime.businessId, 'telegram', '1616');
  // Histórico de outra conversa em que "sexta que vem" virou outra data.
  await sessions.saveSession(identity, { step: 'service', history: [
    { role: 'user', content: 'sobrancelha na sexta que vem' },
    { role: 'assistant', content: 'Sexta-feira, 20/11/2026, às 11:00.' },
  ] });
  let seen;
  await answerWithAI({
    identity, text: 'quero marcar um corte na sexta que vem', customerName: 'Lia', session: await sessions.getSession(identity), businessRuntime: runtime, sessionStore: sessions,
    modelClient: scriptedModel([(messages) => { seen = [...messages]; return say('Para qual horário?'); }]),
  });
  const note = seen.at(-1);
  assert.equal(note.role, 'system');
  assert.ok(note.content.includes(parseDate('sexta que vem', runtime).toFormat('dd/LL/yyyy')), note.content);
  assert.equal(seen.at(-2).content, 'quero marcar um corte na sexta que vem');
  assert.ok((await sessions.getSession(identity)).history.every((message) => message.role !== 'system'));
});

// Em 12/11 o modelo propôs com "Agendei seu corte..." e, com a agenda fora, prometeu "Um momento".
test('a proposal tells the model nothing is booked yet and to ask', async () => {
  const sessions = memorySessionStore();
  const identity = businessIdentity(runtime.businessId, 'telegram', '1616');
  let day = future(7, 0).startOf('day');
  if (day.weekday === 7) day = day.plus({ days: 1 });
  let proposal;
  let systemPrompt;
  await answerWithAI({
    identity, text: 'quero marcar um corte', customerName: 'Rui', session: await sessions.getSession(identity), businessRuntime: runtime, sessionStore: sessions,
    modelClient: scriptedModel([
      (messages) => { systemPrompt = messages[0].content; return toolCall('consultar_horarios', { service_id: 'corte', date: day.toFormat('dd/LL/yyyy') }); },
      (messages) => toolCall('selecionar_horario', { service_id: 'corte', start: lastToolResult(messages).slots[0].start }),
      (messages) => { proposal = lastToolResult(messages); return say('Posso agendar?'); },
    ]),
  });
  assert.equal(proposal.ok, true);
  assert.match(proposal.message, /Nada foi agendado ainda/);
  assert.ok(systemPrompt.includes('("Posso agendar...?")'));
  assert.match(systemPrompt, /nunca diga "um momento"/);
});

test('a calendar failure becomes a tool result instead of breaking the conversation', async () => {
  const sessions = memorySessionStore();
  const identity = businessIdentity(runtime.businessId, 'telegram', '1717');
  let day = future(7, 0).startOf('day');
  if (day.weekday === 7) day = day.plus({ days: 1 });
  const results = [];
  const logged = [];
  const originalError = console.error;
  console.error = (...args) => logged.push(args.join(' '));
  appsScriptDown = true;
  try {
    const reply = await answerWithAI({
      identity, text: 'quais meus agendamentos e horários de corte?', customerName: 'Rui', session: await sessions.getSession(identity), businessRuntime: runtime, sessionStore: sessions,
      modelClient: scriptedModel([
        () => toolCall('consultar_meus_agendamentos'),
        (messages) => { results.push(lastToolResult(messages)); return toolCall('consultar_horarios', { service_id: 'corte', date: day.toFormat('dd/LL/yyyy') }); },
        (messages) => { results.push(lastToolResult(messages)); return say('Desculpe, tente de novo em alguns minutos.'); },
      ]),
    });
    assert.equal(reply, 'Desculpe, tente de novo em alguns minutos.');
  } finally {
    appsScriptDown = false;
    console.error = originalError;
  }
  assert.equal(results.length, 2);
  for (const result of results) {
    assert.equal(result.ok, false);
    assert.equal(result.systemFailure, true);
    assert.match(result.message, /Não diga "um momento"/);
    assert.doesNotMatch(result.message, /unauthorized/);
  }
  assert.ok(logged.some((line) => line.includes('Falha na ferramenta consultar_meus_agendamentos')));
  assert.ok(logged.some((line) => line.includes('Falha na ferramenta consultar_horarios')));
});
