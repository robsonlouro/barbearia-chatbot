import OpenAI from 'openai';
import { DateTime } from 'luxon';
import { randomUUID } from 'node:crypto';
import { config } from './config.js';
import { SERVICES } from './services.js';
import { isExplicitConfirmation, isExplicitCancellation } from './confirmation.js';
import { parseDate, formatDate, formatTime } from './date.js';
import { listBusyEvents, buildSlots, createBooking, listUpcomingBookings } from './calendar.js';
import { activeCancellation, rememberPendingCancellation, cancelBookingFor, cancellationFailureText } from './cancellation.js';
import { telegramCustomerTag } from './telegram-customer-tag.js';
import { getSession, saveSession, clearSession } from './store.js';
import { safeError } from './log-safety.js';
import { plainText } from './plain-text.js';
import { dateMentionsNote } from './date-mentions.js';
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
          date: { type: 'string', description: 'Se o cliente falou um dia da semana ("sexta", "sexta que vem", "próxima sexta"), hoje ou amanhã, passe exatamente o que ele disse: o sistema resolve a data. Use DD/MM ou DD/MM/AAAA só quando o cliente disser a data.' },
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
      name: 'preparar_cancelamento',
      description: 'Use quando a pessoa cliente quiser cancelar ou desmarcar um agendamento já marcado. Não cancela nada: prepara o pedido para ela confirmar. Informe booking_id quando souber qual agendamento é.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          booking_id: { type: 'string', description: 'O booking_id retornado por consultar_meus_agendamentos. Omita se não souber qual é.' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'confirmar_cancelamento',
      description: 'Cancela o agendamento preparado por preparar_cancelamento em um turno anterior. Só use quando a pessoa responder claramente que confirma, como sim, confirmo ou pode cancelar.',
      parameters: { type: 'object', additionalProperties: false, properties: {}, required: [] },
    },
  },
];

const describeBooking = (booking) => ({ service: booking.serviceName, date: formatDate(booking.start), start: formatTime(booking.start), end: formatTime(booking.end) });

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
    // Uma proposta nova substitui um pedido de cancelamento: "sim" passa a valer para ela.
    await saveSession(chatId, { ...(await getSession(chatId)), step: 'confirm', serviceId: service.id, pendingStart: start.toISO(), date: date.toISODate(), confirmationKey: randomUUID(), pendingCancellation: null });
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
      bookings: bookings.map((booking) => ({ booking_id: booking.id, ...describeBooking(booking) })),
      message: bookings.length ? undefined : 'Nenhum agendamento futuro encontrado para esta pessoa.',
    };
  }

  if (name === 'preparar_cancelamento') {
    const tag = telegramCustomerTag(chatId);
    if (!tag) return { ok: false, message: 'O cancelamento não está disponível agora. Peça para a pessoa falar com a barbearia.' };
    const bookings = await listUpcomingBookings(tag);
    if (!bookings.length) return { ok: false, message: 'A pessoa não tem agendamentos futuros. Diga isso; não há nada para cancelar.' };
    let booking = null;
    if (args.booking_id) {
      booking = bookings.find((item) => item.id === args.booking_id);
      if (!booking) return { ok: false, message: 'Esse booking_id não está entre os agendamentos futuros da pessoa. Use consultar_meus_agendamentos para obter o booking_id certo.' };
    } else if (bookings.length === 1) {
      [booking] = bookings;
    } else {
      // Vários agendamentos e nenhum escolhido: o bot mostra a lista com botões.
      effects.showCancelOptions = true;
      return { ok: true, needsChoice: true, bookings: bookings.map((item) => ({ booking_id: item.id, ...describeBooking(item) })), message: 'Pergunte qual agendamento a pessoa quer cancelar. Logo após a sua resposta, o bot mostra a lista com um botão de cancelar em cada um. Não diga que algo foi cancelado.' };
    }
    await rememberPendingCancellation(chatId, booking.id);
    effects.cancelPrompt = { eventId: booking.id };
    return { ok: true, booking: describeBooking(booking), message: 'Mostre o agendamento e pergunte se a pessoa confirma o cancelamento. Sua resposta vai com os botões "Sim, cancelar" e "Manter"; ela também pode responder por escrito. Nada foi cancelado ainda.' };
  }

  if (name === 'confirmar_cancelamento') {
    // Só vale um pedido preparado em turno anterior e uma resposta afirmativa explícita.
    const pending = activeCancellation(session);
    if (!pending) return { ok: false, message: 'Não há cancelamento preparado. Use preparar_cancelamento e pergunte se a pessoa confirma.' };
    if (!isExplicitCancellation(userText)) return { ok: false, message: 'A confirmação precisa ser explícita. Pergunte se a pessoa confirma o cancelamento.' };
    const result = await cancelBookingFor(chatId, pending.eventId);
    if (!result.ok) return { ok: false, message: cancellationFailureText(result.reason) };
    return { ok: true, cancelled: describeBooking(result.cancelled), message: 'Agendamento cancelado na agenda. Confirme isso para a pessoa.' };
  }

  return { ok: false, message: 'Ferramenta desconhecida.' };
}

// Modelos erram aritmética de datas ("próxima sexta" virou 10/11, uma terça).
// O prompt traz os próximos dias já resolvidos, com o dia da semana.
export function upcomingDaysTable(now = DateTime.now().setZone(config.timezone), days = 14) {
  const start = now.startOf('day');
  return Array.from({ length: days }, (_, i) => {
    const day = start.plus({ days: i });
    const label = i === 0 ? ' (hoje)' : i === 1 ? ' (amanhã)' : '';
    return `${day.setLocale('pt-BR').toFormat('cccc dd/LL/yyyy')}${label}`;
  }).join('; ');
}

function systemPrompt(session) {
  const now = DateTime.now().setZone(config.timezone);
  const today = now.setLocale('pt-BR').toFormat('cccc, dd/LL/yyyy');
  // O histórico já é enviado como mensagens; repeti-lo no estado duplicaria tokens.
  const { history: _history, ...state } = session || {};
  return `Você é o atendente virtual de uma barbearia brasileira. Responda sempre em português do Brasil, de forma curta, simpática e natural, em texto simples: sem Markdown, asteriscos, sublinhados ou #. Hoje é ${today} e o fuso é ${config.timezone}.

Próximos dias: ${upcomingDaysTable(now)}. Nunca calcule datas de cabeça: para dia da semana, use esta lista; "sexta", "nesta sexta", "próxima sexta" e "sexta que vem" significam a mesma coisa: a primeira sexta da lista depois de hoje (vale para qualquer dia da semana). Se a expressão for ambígua, como "semana que vem", "sexta da semana que vem", "a outra sexta" ou "daqui a 15 dias", pergunte a data exata antes de consultar horários. Ao citar uma data, diga sempre o dia da semana junto, como aparece na lista.

Serviços e durações: ${SERVICES.map((service) => `${service.id}: ${service.name} (${service.duration} min, R$ ${service.price})`).join('; ')}.

Conduza o cliente até o agendamento. Se faltar serviço, pergunte qual serviço. Se faltar data, pergunte o dia. Entenda hoje, amanhã, segunda, terça-feira e outras expressões de dia da semana; quando a expressão for ambígua, peça a data exata. Quando tiver serviço e data, use consultar_horarios antes de falar sobre disponibilidade. Se o cliente informar um horário, use selecionar_horario. Depois de selecionar, mostre o resumo e peça confirmação explícita. Nunca chame selecionar_horario e confirmar_agendamento no mesmo turno. Depois de selecionar_horario, o resumo é enviado com os botões "Confirmar agendamento" e "Escolher outro"; diga que o cliente pode tocar no botão ou responder por escrito. Só use confirmar_agendamento em um turno posterior em que o texto do cliente seja claramente afirmativo, como sim, confirmo ou pode marcar; números de horário como 17 ou 15:43 nunca são confirmação. Nunca diga que não há horários, que a barbearia está fechada ou que um agendamento foi feito sem receber esse resultado de uma ferramenta. Não avance para o próximo serviço antes de confirmar o serviço atual. Se o cliente pedir serviços em dias diferentes, trate cada serviço como um agendamento separado, começando pelo primeiro, e deixe claro que nada foi confirmado ainda. Se perguntarem pelos próprios agendamentos, use consultar_meus_agendamentos e mostre apenas os futuros; não invente agendamentos. Se a pessoa quiser cancelar ou desmarcar um horário já marcado, use preparar_cancelamento (com o booking_id quando ela indicar qual, consultando os agendamentos antes se precisar); nunca peça confirmação de cancelamento sem ter chamado preparar_cancelamento. No turno seguinte, se ela confirmar (sim, confirmo, pode cancelar), use confirmar_cancelamento. Só diga que algo foi cancelado quando confirmar_cancelamento retornar ok. Se ela só quiser desistir do agendamento em andamento, diga que nada foi marcado.

Estado atual da conversa: ${JSON.stringify(state)}`;
}

// effects recebe pedidos da IA para o canal (por exemplo, mostrar os botões de cancelar).
// client permite testar o fluxo com um modelo falso.
export async function answerWithAI({ chatId, text, customerName, session, effects = {}, client = null }) {
  if (!client && !config.openaiApiKey) throw new Error('OPENAI_API_KEY não configurada.');
  client ||= new OpenAI({ apiKey: config.openaiApiKey });
  const history = sanitizeHistory(session.history);
  const messages = [
    { role: 'system', content: systemPrompt(session) },
    ...history,
    { role: 'user', content: text },
  ];
  // Datas citadas pelo cliente chegam resolvidas; o modelo não faz a conta.
  const dateNote = dateMentionsNote(text);
  if (dateNote) messages.push({ role: 'system', content: dateNote });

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
      const reply = plainText(message.content) || 'Pode me informar o serviço e o dia que deseja agendar?';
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
        result = toolCall.function.name === 'confirmar_cancelamento'
          // A agenda pode ter apagado o evento antes da falha: não afirme nem negue.
          ? { ok: false, message: 'Não consegui confirmar o cancelamento agora. Peça desculpas e oriente a conferir em /meusagendamentos em instantes; não diga que foi cancelado.' }
          : { ok: false, message: 'Não foi possível consultar a agenda agora. Peça desculpas e sugira tentar novamente em instantes; não invente horários.' };
      }
      messages.push({ role: 'tool', tool_call_id: toolCall.id, content: JSON.stringify(result) });
      session = { ...session, ...(result.ok && result.service ? { serviceName: result.service } : {}) };
    }
  }
  return 'Desculpe, me enrolei aqui. Pode me dizer de novo o que você precisa?';
}
