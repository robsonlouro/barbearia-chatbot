import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';

process.env.TELEGRAM_BOT_TOKEN ||= 'test-token';
const { DateTime } = await import('luxon');
const { defaultBusinessRuntime: runtime } = await import('../src/business.js');
const { createCancellationService } = await import('../src/cancellation.js');
const { businessIdentity } = await import('../src/identity.js');
const {
  INSTAGRAM_PATH, cancelButtons, createInstagramChannelHandler, createInstagramResponder, parseTextCommand, proposalButtons, sameSecret,
} = await import('../src/instagram-channel.js');

const SECRET = 's'.repeat(32);
const quiet = { error: () => {} };
const start = DateTime.now().setZone(runtime.timezone).plus({ days: 2 }).set({ hour: 10, minute: 0, second: 0, millisecond: 0 });

function setup({ answer, bookings = [] } = {}) {
  const data = new Map();
  const key = (identity) => `${identity.businessId}:${identity.channel}:${identity.externalId}`;
  const sessions = {
    getSession: async (identity) => structuredClone(data.get(key(identity)) || { step: 'service' }),
    saveSession: async (identity, session) => { data.set(key(identity), structuredClone(session)); },
    clearSession: async (identity) => { data.delete(key(identity)); },
  };
  const cancelled = [];
  const bookingService = {
    listUpcomingBookings: async () => bookings,
    cancelBooking: async ({ eventId }) => { cancelled.push(eventId); return bookings.find((booking) => booking.id === eventId); },
  };
  const customerTagFor = () => 'tag-1';
  const cancellation = createCancellationService({ runtime, bookingService, sessionStore: sessions, customerTagFor, inFlight: new Set() });
  const confirmations = [];
  const proposalConfirmation = {
    confirm: async (input) => { confirmations.push(input); return { status: 'confirmed', reply: 'Agendamento confirmado!' }; },
    answerTyped: async ({ text, session }) => (text === 'sim' && session.confirmationKey ? 'Agendamento confirmado!' : null),
  };
  const asked = [];
  const respond = createInstagramResponder({
    runtime, sessions, bookingService, cancellation, proposalConfirmation, customerTagFor, aiEnabled: true, log: quiet,
    answer: answer ? answer(sessions) : (async (input) => { asked.push(input); return 'Resposta da IA'; }),
  });
  const identity = businessIdentity(runtime.businessId, 'instagram', '1789');
  return { respond, sessions, identity, asked, confirmations, cancelled };
}

const proposalAnswer = (sessions) => async ({ identity, session }) => {
  await sessions.saveSession(identity, { ...session, step: 'confirm', serviceId: runtime.services[0].id, pendingStart: start.toISO(), confirmationKey: 'k1' });
  return 'Confere: corte na quarta às 10:00?';
};

test('comandos digitados com ou sem barra; frase com comando no meio vai para a IA', () => {
  assert.equal(parseTextCommand('Meus agendamentos'), 'bookings');
  assert.equal(parseTextCommand('/meusagendamentos'), 'bookings');
  assert.equal(parseTextCommand('humano'), 'human');
  assert.equal(parseTextCommand('quero ver meus agendamentos amanhã'), null);
});

test('mensagem vai para a IA com identidade do canal instagram', async () => {
  const ctx = setup();
  const { replies } = await ctx.respond({ userId: '1789', text: 'quero cortar amanhã', messageId: 'm1' });
  assert.deepEqual(replies, [{ text: 'Resposta da IA', buttons: [] }]);
  assert.equal(ctx.asked[0].identity.channel, 'instagram');
  assert.equal(ctx.asked[0].customerName, 'Cliente Instagram');
});

test('proposta da IA volta com Confirmar e Escolher outro; títulos cabem no Instagram', async () => {
  const ctx = setup({ answer: proposalAnswer });
  const { replies } = await ctx.respond({ userId: '1789', text: 'corte quarta 10h' });
  assert.deepEqual(replies[0].buttons, proposalButtons('k1'));
  for (const button of [...proposalButtons('k1'), ...cancelButtons('e1')]) assert.ok([...button.title].length <= 20, button.title);
});

test('botão Confirmar só vale para a proposta atual', async () => {
  const ctx = setup();
  await ctx.sessions.saveSession(ctx.identity, { step: 'confirm', serviceId: runtime.services[0].id, pendingStart: start.toISO(), confirmationKey: 'k1' });
  const old = await ctx.respond({ userId: '1789', payload: 'confirm:yes:velha', text: 'Confirmar' });
  assert.match(old.replies[0].text, /não vale mais/);
  assert.equal(ctx.confirmations.length, 0);
  const ok = await ctx.respond({ userId: '1789', payload: 'confirm:yes:k1', text: 'Confirmar' });
  assert.equal(ok.replies[0].text, 'Agendamento confirmado!');
  assert.equal(ctx.confirmations[0].identity.channel, 'instagram');
});

test('"sim" digitado confirma antes da IA', async () => {
  const ctx = setup();
  await ctx.sessions.saveSession(ctx.identity, { step: 'confirm', pendingStart: start.toISO(), confirmationKey: 'k1' });
  const { replies } = await ctx.respond({ userId: '1789', text: 'sim' });
  assert.equal(replies[0].text, 'Agendamento confirmado!');
  assert.equal(ctx.asked.length, 0);
});

test('Escolher outro derruba a proposta', async () => {
  const ctx = setup();
  await ctx.sessions.saveSession(ctx.identity, { step: 'confirm', pendingStart: start.toISO(), confirmationKey: 'k1' });
  await ctx.respond({ userId: '1789', payload: 'confirm:no', text: 'Escolher outro' });
  assert.equal((await ctx.sessions.getSession(ctx.identity)).confirmationKey, null);
});

test('meus agendamentos lista com botões e cancela em dois passos', async () => {
  const booking = { id: 'evt-1', serviceName: 'Corte', start };
  const ctx = setup({ bookings: [booking] });
  const list = await ctx.respond({ userId: '1789', text: 'meus agendamentos' });
  assert.match(list.replies[0].text, /Seus próximos agendamentos/);
  assert.equal(list.replies[0].buttons[0].payload, 'cancel:ask:evt-1');
  assert.ok([...list.replies[0].buttons[0].title].length <= 20);
  const ask = await ctx.respond({ userId: '1789', payload: 'cancel:ask:evt-1', text: 'Cancelar' });
  assert.deepEqual(ask.replies[0].buttons, cancelButtons('evt-1'));
  assert.equal(ctx.cancelled.length, 0, 'perguntar não cancela');
  const done = await ctx.respond({ userId: '1789', payload: 'cancel:yes:evt-1', text: 'Sim, cancelar' });
  assert.match(done.replies[0].text, /Agendamento cancelado/);
  assert.doesNotMatch(done.replies[0].text, /\/start/, 'sem comando de barra no Instagram');
  assert.deepEqual(ctx.cancelled, ['evt-1']);
});

test('reenvio com o mesmo ID não responde de novo; atendimento humano orienta', async () => {
  const ctx = setup();
  await ctx.respond({ userId: '1789', text: 'oi', messageId: 'dup' });
  assert.deepEqual(await ctx.respond({ userId: '1789', text: 'oi', messageId: 'dup' }), { replies: [] });
  assert.match((await ctx.respond({ userId: '1789', text: 'humano' })).replies[0].text, /Falar conosco/);
  await ctx.sessions.saveSession(ctx.identity, { handoff: { active: true } });
  assert.match((await ctx.respond({ userId: '1789', text: 'oi' })).replies[0].text, /Falar conosco/);
  assert.equal(ctx.asked.length, 1);
});

test('começar mostra os serviços e limpa a conversa', async () => {
  const ctx = setup();
  await ctx.sessions.saveSession(ctx.identity, { step: 'confirm', confirmationKey: 'k1' });
  const { replies } = await ctx.respond({ userId: '1789', text: 'start' });
  assert.match(replies[0].text, new RegExp(runtime.services[0].name));
  assert.equal((await ctx.sessions.getSession(ctx.identity)).confirmationKey, undefined);
});

async function serve(handler) {
  const server = createServer((req, res) => (req.url === INSTAGRAM_PATH ? handler(req, res) : res.end()));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}${INSTAGRAM_PATH}`, close: () => new Promise((resolve) => server.close(resolve)) };
}

test('porta HTTP: só com o segredo da vitrine e com userId; sem segredo configurado recusa', async (t) => {
  const ctx = setup();
  const app = await serve(createInstagramChannelHandler({ respond: ctx.respond, secret: SECRET, log: quiet }));
  t.after(app.close);
  const post = (headers, body) => fetch(app.url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body });
  assert.equal((await post({}, JSON.stringify({ userId: '1', text: 'oi' }))).status, 401);
  assert.equal((await post({ 'x-vitrine-secret': SECRET }, '{quebrado')).status, 400);
  assert.equal((await post({ 'x-vitrine-secret': SECRET }, JSON.stringify({ text: 'oi' }))).status, 400);
  const ok = await post({ 'x-vitrine-secret': SECRET }, JSON.stringify({ userId: '1', text: 'oi' }));
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { replies: [{ text: 'Resposta da IA', buttons: [] }] });
  assert.equal(sameSecret('', null), false);
  const closed = await serve(createInstagramChannelHandler({ respond: ctx.respond, secret: null, log: quiet }));
  t.after(closed.close);
  assert.equal((await fetch(closed.url, { method: 'POST', headers: { 'x-vitrine-secret': '' }, body: '{"userId":"1"}' })).status, 401);
});
