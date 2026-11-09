import test from 'node:test';
import assert from 'node:assert/strict';

// src/config.js exige o token ao ser importado; o teste não fala com o Telegram.
process.env.TELEGRAM_BOT_TOKEN ||= 'test-token';
const { answerWithAI } = await import('../src/ai.js');
const { businessIdentity } = await import('../src/identity.js');

// Mesmas regras que fazem a API de chat recusar a requisição com erro 400.
function assertValidToolSequence(messages) {
  messages.forEach((message, index) => {
    if (message.role === 'tool') {
      let previous = index - 1;
      while (previous >= 0 && messages[previous].role === 'tool') previous -= 1;
      assert.ok(
        messages[previous]?.tool_calls?.some((call) => call.id === message.tool_call_id),
        `mensagem tool sem tool_calls correspondente na posição ${index}`,
      );
    }
    if (message.tool_calls?.length) {
      const answered = [];
      for (let next = index + 1; messages[next]?.role === 'tool'; next += 1) answered.push(messages[next].tool_call_id);
      for (const call of message.tool_calls) {
        assert.ok(answered.includes(call.id), `tool_call ${call.id} sem resposta na posição ${index}`);
      }
    }
  });
}

function fakeModel(toolRoundsForTurn) {
  const requests = [];
  let callId = 0;
  const client = {
    chat: {
      completions: {
        create: async ({ messages }) => {
          assertValidToolSequence(messages);
          requests.push(messages);
          const lastUser = messages.findLastIndex((message) => message.role === 'user');
          const toolResults = messages.slice(lastUser).filter((message) => message.role === 'tool').length;
          if (toolResults < toolRoundsForTurn()) {
            callId += 1;
            // Data inválida: a ferramenta responde sem consultar a agenda externa.
            return { choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: `call-${callId}`, type: 'function', function: { name: 'consultar_horarios', arguments: '{"service_id":"corte","date":"30/02"}' } }] } }] };
          }
          return { choices: [{ message: { role: 'assistant', content: `resposta ${requests.length}` } }] };
        },
      },
    },
  };
  return { client, requests };
}

function memorySessionStore(initial = {}) {
  const sessions = new Map(Object.entries(initial));
  const key = (identity) => `${identity.businessId}:${identity.channel}:${identity.externalId}`;
  return {
    sessions,
    key,
    getSession: async (identity) => structuredClone(sessions.get(key(identity)) || { step: 'service' }),
    saveSession: async (identity, session) => { sessions.set(key(identity), structuredClone(session)); },
    clearSession: async (identity) => { sessions.delete(key(identity)); },
  };
}

const identity = businessIdentity('barbearia-classica', 'telegram', '123');

test('keeps a valid model request across many turns with tool calls', async () => {
  const store = memorySessionStore();
  let turn = 0;
  // Padrão que quebrava o histórico antigo: turnos com 2, 1 e 0 rodadas de ferramenta.
  const plan = [2, 1, 0, 3, 1, 2, 0, 1, 3, 2, 1, 0, 2, 3, 1];
  const model = fakeModel(() => plan[turn]);

  for (turn = 0; turn < plan.length; turn += 1) {
    const session = await store.getSession(identity);
    await answerWithAI({ identity, text: `mensagem ${turn}`, customerName: 'Cliente', session, modelClient: model.client, sessionStore: store });
  }

  const history = store.sessions.get(store.key(identity)).history;
  assert.ok(history.length <= 12);
  assert.ok(history.every((message) => ['user', 'assistant'].includes(message.role) && typeof message.content === 'string'));
  assert.equal(history[0].role, 'user');
  assert.deepEqual(history.at(-2), { role: 'user', content: `mensagem ${plan.length - 1}` });
});

test('recovers a session saved with the previous corrupted history format', async () => {
  const store = memorySessionStore();
  await store.saveSession(identity, {
    step: 'slot',
    history: [
      { role: 'tool', tool_call_id: 'perdido', content: '{"ok":false}' },
      { role: 'assistant', content: 'resposta duplicada' },
      { role: 'system', content: 'prompt antigo' },
    ],
  });
  const model = fakeModel(() => 0);

  const reply = await answerWithAI({ identity, text: 'oi', customerName: 'Cliente', session: await store.getSession(identity), modelClient: model.client, sessionStore: store });

  assert.equal(reply, 'resposta 1');
  assert.deepEqual(store.sessions.get(store.key(identity)).history, [
    { role: 'user', content: 'oi' },
    { role: 'assistant', content: 'resposta 1' },
  ]);
});

test('does not repeat the conversation history inside the system prompt', async () => {
  const store = memorySessionStore();
  await store.saveSession(identity, {
    step: 'service',
    history: [{ role: 'user', content: 'texto-do-historico' }, { role: 'assistant', content: 'ok' }],
  });
  const model = fakeModel(() => 0);

  await answerWithAI({ identity, text: 'nova', customerName: 'Cliente', session: await store.getSession(identity), modelClient: model.client, sessionStore: store });

  const [systemMessage] = model.requests[0];
  assert.equal(systemMessage.role, 'system');
  assert.equal(systemMessage.content.includes('texto-do-historico'), false);
});
