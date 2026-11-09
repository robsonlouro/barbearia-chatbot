import OpenAI from 'openai';
import { DateTime } from 'luxon';
import { randomUUID } from 'node:crypto';
import { config } from './config.js';
import { SERVICES } from './services.js';
import { isExplicitConfirmation } from './confirmation.js';
import { parseDate, formatDate, formatTime } from './date.js';
import { listBusyEvents, buildSlots, createBooking, listUpcomingBookings } from './calendar.js';
import { telegramCustomerTag } from './telegram-customer-tag.js';
import { getSession, saveSession, clearSession } from './store.js';
import { safeError } from './log-safety.js';
import { appendTurn, sanitizeHistory } from './conversation-history.js';

const tools = [
  {
    type: 'function',
    function: {
      name: 'consultar_horarios',
      description: 'Consulta horários livres para um serviço em uma data. Use quando já houver serviço e data suficientes.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          service_id: { type: 'string', enum: SERVICES.map((service) => service.id) },
          date: { type: 'string', description: 'Data em DD/MM, DD/MM/AAAA, hoje ou amanhã.' },
        },
        required: ['service_id', 'date'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'selecionar_horario',
      description: 'Seleciona um horário disponível e prepara uma confirmação. Nunca confirme sem o cliente dizer claramente que quer confirmar.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          service_id: { type: 'string', enum: SERVICES.map((service) => service.id) },
          start: { type: 'string', description: 'Use exatamente o ISO 8601 retornado por consultar_horarios.' },
        },
        required: ['service_id', 'start'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'confirmar_agendamento',
      description: 'Cria o evento no Google Calendar. Só use após confirmação explícita do cliente, como sim, confirmar ou pode marcar.',
      parameters: { type: 'object', additionalProperties: false, properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'consultar_meus_agendamentos',
      description: 'Lista os agendamentos futuros da pessoa cliente desta conversa. Use quando ela perguntar pelos próprios agendamentos.',
      parameters: { type: 'object', additionalProperties: false, properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'oferecer_cancelamento',
      description: 'Use quando a pessoa cliente quiser cancelar ou desmarcar um agendamento já marcado. Não cancela nada: o bot mostra os agendamentos com botões de cancelar logo após a sua resposta.',
      parameters: { type: 'object', additionalProperties: false, properties: {}, required: [] },
    },
  },
];

function serviceById(id) { return SERVICES.find((service) => service.id === id); }
function normalizeName(name) { return name || 'Cliente do Telegram'; }

async function executeTool(name, args, { chatId, customerName, session, userText, effects }) {
  if (name === 'consultar_horarios') {
    const service = serviceById(args.service_id);
    const date = parseDate(args.date);
    if (!service || !date) return { ok: false, message: 'Serviço ou data inválidos.' };
    if (date < DateTime.now().setZone(config.timezone).startOf('day')) return { ok: false, message: 'A data já passou.' };
    if (date.weekday === 7) return { ok: false, message: 'A barbearia não abre aos domingos.' };
    const busy = await listBusyEvents(date);
    const slots = buildSlots(date, service.duration, busy);
    const available = slots.map((slot) => ({ start: slot.toISO(), time: formatTime(slot) }));
    await saveSession(chatId, { ...session, step: 'slot', serviceId: service.id, date: date.toISODate(), availableSlots: available });
    return { ok: true, service: service.name, date: formatDate(date), resolvedDate: date.toISODate(), duration: service.duration, slots: available };
  }

  if (name === 'selecionar_horario') {
    const service = serviceById(args.service_id);
    const start = DateTime.fromISO(args.start, { zone: config.timezone });
    if (!service || !start.isValid) return { ok: false, message: 'Serviço ou horário inválidos.' };
    const date = start.startOf('day');
    const busy = await listBusyEvents(date);
    const validSlots = buildSlots(date, service.duration, busy).map((slot) => slot.toISO());
    if (!validSlots.includes(start.toISO())) {
      // Se o horário está ocupado pelo próprio cliente, diga isso em vez de "indisponível".
      const tag = telegramCustomerTag(chatId);
      const own = tag ? await listUpcomingBookings(tag).catch(() => []) : [];
      const sameSlot = own.find((booking) => booking.start.toMillis() === start.toMillis());
      if (sameSlot) return { ok: false, alreadyBookedByCustomer: true, message: `A pessoa cliente já tem ${sameSlot.serviceName} marcado neste horário (${formatDate(sameSlot.start)} às ${formatTime(sameSlot.start)}). Não marque de novo.` };
      return { ok: false, message: 'Esse horário não está mais disponível. Consulte os horários novamente.' };
    }
    await saveSession(chatId, { ...session, step: 'confirm', serviceId: service.id, pendingStart: start.toISO(), date: date.toISODate(), confirmationKey: randomUUID() });
    return { ok: true, service: service.name, date: formatDate(start), start: formatTime(start), end: formatTime(start.plus({ minutes: service.duration })), price: service.price };
  }

  if (name === 'confirmar_agendamento') {
    if (!isExplicitConfirmation(userText)) return { ok: false, message: 'A confirmação precisa ser explícita. Mostre o resumo e pergunte se o cliente confirma.' };
    const service = serviceById(session.serviceId);
    const start = DateTime.fromISO(session.pendingStart || '', { zone: config.timezone });
    if (!service || !start.isValid) return { ok: false, message: 'Não há um horário pendente para confirmar.' };
    const busy = await listBusyEvents(start.startOf('day'));
    const stillAvailable = buildSlots(start.startOf('day'), service.duration, busy).some((slot) => slot.toISO() === start.toISO());
    if (!stillAvailable) return { ok: false, message: 'Esse horário acabou de ser ocupado. Vou precisar consultar os horários novamente.' };
    const booking = await createBooking({ service, start, customerName: normalizeName(customerName), chatId, customerTag: telegramCustomerTag(chatId) });
    await clearSession(chatId);
    return { ok: true, service: service.name, date: formatDate(start), time: formatTime(start), eventId: booking.id };
  }

  if (name === 'consultar_meus_agendamentos') {
    const tag = telegramCustomerTag(chatId);
    if (!tag) return { ok: false, message: 'A consulta de agendamentos não está disponível agora. Não invente agendamentos.' };
    const bookings = await listUpcomingBookings(tag);
    return {
      ok: true,
      bookings: bookings.map((booking) => ({ service: booking.serviceName, date: formatDate(booking.start), start: formatTime(booking.start), end: formatTime(booking.end) })),
      message: bookings.length ? undefined : 'Nenhum agendamento futuro encontrado para esta pessoa.',
    };
  }

  if (name === 'oferecer_cancelamento') {
    // O cancelamento em si só acontece pelo botão "Sim, cancelar", nunca pela IA.
    if (!telegramCustomerTag(chatId)) return { ok: false, message: 'O cancelamento não está disponível agora. Peça para a pessoa falar com a barbearia.' };
    effects.showCancelOptions = true;
    return { ok: true, message: 'Logo após a sua resposta, o bot mostrará os agendamentos futuros com um botão de cancelar em cada um. Diga em uma frase curta para tocar no horário que quer desmarcar. Não diga que algo foi cancelado e não liste os horários.' };
  }

  return { ok: false, message: 'Ferramenta desconhecida.' };
}

function systemPrompt(session) {
  const today = DateTime.now().setZone(config.timezone).toFormat('dd/LL/yyyy');
  // O histórico já é enviado como mensagens; repeti-lo no estado duplicaria tokens.
  const { history: _history, ...state } = session || {};
  return `Você é o atendente virtual de uma barbearia brasileira. Responda sempre em português do Brasil, de forma curta, simpática e natural. Hoje é ${today} e o fuso é ${config.timezone}.

Serviços e durações: ${SERVICES.map((service) => `${service.id}: ${service.name} (${service.duration} min, R$ ${service.price})`).join('; ')}.

Conduza o cliente até o agendamento. Se faltar serviço, pergunte qual serviço. Se faltar data, pergunte o dia. Entenda hoje, amanhã, segunda, terça-feira e outras expressões de dia da semana; quando a expressão for ambígua, peça a data exata. Quando tiver serviço e data, use consultar_horarios antes de falar sobre disponibilidade. Se o cliente informar um horário, use selecionar_horario. Depois de selecionar, mostre o resumo e peça confirmação explícita. Nunca chame selecionar_horario e confirmar_agendamento no mesmo turno. Depois de selecionar_horario, o resumo é enviado com os botões "Confirmar agendamento" e "Escolher outro"; diga que o cliente pode tocar no botão ou responder por escrito. Só use confirmar_agendamento em um turno posterior em que o texto do cliente seja claramente afirmativo, como sim, confirmo ou pode marcar; números de horário como 17 ou 15:43 nunca são confirmação. Nunca diga que não há horários, que a barbearia está fechada ou que um agendamento foi feito sem receber esse resultado de uma ferramenta. Não avance para o próximo serviço antes de confirmar o serviço atual. Se o cliente pedir serviços em dias diferentes, trate cada serviço como um agendamento separado, começando pelo primeiro, e deixe claro que nada foi confirmado ainda. Se perguntarem pelos próprios agendamentos, use consultar_meus_agendamentos e mostre apenas os futuros; não invente agendamentos. Se a pessoa quiser cancelar ou desmarcar um horário já marcado, use oferecer_cancelamento; você nunca cancela sozinho e nunca diz que algo foi cancelado. Se ela só quiser desistir do agendamento em andamento, diga que nada foi marcado.

Estado atual da conversa: ${JSON.stringify(state)}`;
}

// effects recebe pedidos da IA para o canal (por exemplo, mostrar os botões de cancelar).
export async function answerWithAI({ chatId, text, customerName, session, effects = {} }) {
  if (!config.openaiApiKey) throw new Error('OPENAI_API_KEY não configurada.');
  const client = new OpenAI({ apiKey: config.openaiApiKey });
  const history = sanitizeHistory(session.history);
  const messages = [
    { role: 'system', content: systemPrompt(session) },
    ...history,
    { role: 'user', content: text },
  ];

  for (let round = 0; round < 4; round += 1) {
    const response = await client.chat.completions.create({
      model: config.openaiModel,
      messages,
      tools,
      tool_choice: 'auto',
      temperature: 0.2,
      max_tokens: 350,
    });
    const message = response.choices[0].message;
    messages.push(message);
    if (!message.tool_calls?.length) {
      const reply = message.content || 'Pode me informar o serviço e o dia que deseja agendar?';
      await saveSession(chatId, { ...(await getSession(chatId)), history: appendTurn(history, { user: text, assistant: reply }), customerName });
      return reply;
    }
    for (const toolCall of message.tool_calls) {
      let args;
      try { args = JSON.parse(toolCall.function.arguments || '{}'); } catch { args = {}; }
      let result;
      try {
        result = await executeTool(toolCall.function.name, args, { chatId, customerName, session, userText: text, effects });
      } catch (error) {
        // Consultas sem efeito externo viram resposta da ferramenta; a confirmação
        // continua propagando, porque a reserva pode ter sido criada antes da falha.
        if (toolCall.function.name === 'confirmar_agendamento') throw error;
        console.error(`Falha na ferramenta ${toolCall.function.name}:`, safeError(error));
        result = { ok: false, message: 'Não foi possível consultar a agenda agora. Peça desculpas e sugira tentar novamente em instantes; não invente horários.' };
      }
      messages.push({ role: 'tool', tool_call_id: toolCall.id, content: JSON.stringify(result) });
      session = { ...session, ...(result.ok && result.service ? { serviceName: result.service } : {}) };
    }
  }
  return 'Estou consultando a agenda. Pode me dizer novamente qual horário prefere?';
}
