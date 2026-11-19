import { isSafeAppointmentConfirmation } from './confirmation.js';
import { createAppointmentConfirmationService } from './appointment-confirmation.js';
import OpenAI from 'openai';
import { officeBusy, officeUsage } from './office-telemetry.js';
import { DateTime } from 'luxon';
import { randomUUID } from 'node:crypto';
import { config } from './config.js';
import { defaultBusinessRuntime } from './business.js';
import { createBookingService } from './booking-service.js';
import { listBusyEvents, buildSlots, createBooking, listCustomerBookings, cancelCustomerBooking } from './calendar.js';
import { activeCancellation, createCancellationService } from './cancellation.js';
import { isExplicitCancellation } from './confirmation.js';
import { customerTag as deriveCustomerTag } from './customer-tag.js';
import { parseDate, formatDate, formatTime } from './date.js';
import { appendTurn, sanitizeHistory } from './conversation-history.js';
import { plainText } from './plain-text.js';
import { dateMentionsNote } from './date-mentions.js';
import { safeError } from './log-safety.js';

// O bot só fala quando a pessoa escreve: "um momento" ou "vou tentar de novo"
// deixam o cliente esperando uma mensagem que nunca chega (12/11/2026).
export const TOOL_FAILURE_MESSAGE = 'Falha técnica ao acessar a agenda. Peça desculpas e peça para a pessoa tentar de novo em alguns minutos. Não diga "um momento" nem que vai tentar de novo: você só volta a falar quando a pessoa escrever. Não invente horários.';
export const PROPOSAL_NOT_BOOKED_MESSAGE = 'Nada foi agendado ainda. Apresente o resumo como pergunta, por exemplo "Posso agendar corte masculino na sexta-feira, 20/11/2026, às 10:00?". Não use "agendei", "marquei" nem "está agendado" antes de confirmar_agendamento retornar ok.';
import * as defaultSessionStore from './store.js';

const toolCapabilityByName = {
  consultar_horarios: 'availability.check',
  selecionar_horario: 'appointment.prepare',
  confirmar_agendamento: 'appointment.confirm',
  consultar_meus_agendamentos: 'appointment.list',
  preparar_cancelamento: 'appointment.cancel',
  confirmar_cancelamento: 'appointment.cancel',
};

function createTools(runtime) {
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
          service_id: { type: 'string', enum: runtime.services.map((service) => service.id) },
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
          service_id: { type: 'string', enum: runtime.services.map((service) => service.id) },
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
      description: 'Conclui o agendamento confirmado. Só use após confirmação explícita do cliente, como sim, confirmar ou pode marcar.',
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
  return tools.filter((tool) => runtime.capabilities.includes(toolCapabilityByName[tool.function.name]));
}

function normalizeName(name) { return name || 'Cliente'; }

const describeBooking = (booking, runtime) => ({ service: booking.serviceName, date: formatDate(booking.start, runtime), start: formatTime(booking.start), end: formatTime(booking.end) });

async function executeTool(name, args, { identity, customerName, session, userText, runtime, bookingService, appointmentConfirmation, cancellation, effects = {}, sessions, customerTag = null, selectionPreparedThisTurn = false }) {
  const { saveSession, clearSession } = sessions;
  const capability = toolCapabilityByName[name];
  if (!capability || !runtime.capabilities.includes(capability)) {
    return { ok: false, message: 'Esta capacidade não está habilitada para este negócio.' };
  }
  if (name === 'consultar_horarios') {
    const service = runtime.findServiceById(args.service_id);
    const date = parseDate(args.date, runtime);
    if (!service || !date) return { ok: false, message: 'Serviço ou data inválidos.' };
    let availability;
    try { availability = await bookingService.getAvailableSlots({ serviceId: service.id, date }); }
    catch (error) {
      console.error('Falha na ferramenta consultar_horarios:', safeError(error));
      return { ok: false, systemFailure: true, message: TOOL_FAILURE_MESSAGE };
    }
    const slots = availability.slots;
    const available = slots.map((slot) => ({ start: slot.toISO(), time: formatTime(slot) }));
    await saveSession(identity, { ...session, businessId: runtime.businessId, configVersion: runtime.configVersion, step: 'slot', serviceId: service.id, date: date.toISODate(), availableSlots: available });
    return { ok: true, service: service.name, date: formatDate(date, runtime), resolvedDate: date.toISODate(), duration: service.duration, slots: available };
  }

  if (name === 'selecionar_horario') {
    const service = runtime.findServiceById(args.service_id);
    const start = DateTime.fromISO(args.start, { zone: runtime.timezone });
    if (!service || !start.isValid) return { ok: false, message: 'Serviço ou horário inválidos.' };
    const date = start.startOf('day');
    if (!(await bookingService.isSlotAvailable({ serviceId: service.id, start }))) {
      // Se o horário está ocupado pelo próprio cliente, diga isso em vez de "indisponível".
      const own = customerTag ? await bookingService.listUpcomingBookings({ customerTag }).catch(() => []) : [];
      const sameSlot = own.find((booking) => booking.start.toMillis() === start.toMillis());
      if (sameSlot) return { ok: false, alreadyBookedByCustomer: true, message: `A pessoa cliente já tem ${sameSlot.serviceName} marcado neste horário (${formatDate(sameSlot.start, runtime)} às ${formatTime(sameSlot.start)}). Não marque de novo.` };
      return { ok: false, message: 'Esse horário não está mais disponível. Consulte os horários novamente.' };
    }
    // Uma proposta nova substitui um pedido de cancelamento: "sim" passa a valer para ela.
    await saveSession(identity, { ...(await sessions.getSession(identity)), businessId: runtime.businessId, configVersion: runtime.configVersion, step: 'confirm', serviceId: service.id, pendingStart: start.toISO(), date: date.toISODate(), confirmationKey: randomUUID(), pendingCancellation: null });
    return { ok: true, service: service.name, date: formatDate(start, runtime), start: formatTime(start), end: formatTime(start.plus({ minutes: service.duration })), price: service.price, currency: runtime.business.currency, message: PROPOSAL_NOT_BOOKED_MESSAGE };
  }

  if (name === 'confirmar_agendamento') {
    if (!isSafeAppointmentConfirmation({ text: userText, pendingStart: session?.pendingStart, selectionPreparedThisTurn })) return { ok: false, message: 'Não confirme: mostre o resumo do horário preparado e aguarde a confirmação explícita do cliente em uma mensagem posterior.' };
    const service = runtime.findServiceById(session.serviceId);
    const start = DateTime.fromISO(session.pendingStart || '', { zone: runtime.timezone });
    if (!service || !start.isValid) return { ok: false, message: 'Não há um horário pendente para confirmar.' };
    let outcome;
    try {
      outcome = await appointmentConfirmation.confirm({
        identity,
        serviceId: service.id,
        start,
        customerName: normalizeName(customerName),
        idempotencyKey: session.confirmationKey,
        customerTag,
        onPending: ({ approvalId }) => saveSession(identity, {
          ...session,
          businessId: runtime.businessId,
          configVersion: runtime.configVersion,
          step: 'awaiting_staff',
          pendingApprovalId: approvalId,
          serviceId: service.id,
          pendingStart: start.toISO(),
        }),
      });
    } catch (error) {
      return { ok: false, message: error.message || 'Não foi possível confirmar o agendamento.' };
    }
    if (outcome.status === 'in_progress') {
      return { ok: false, message: 'Este agendamento já está sendo confirmado. Não confirme de novo; aguarde o resultado.' };
    }
    if (outcome.status === 'approval_unavailable') {
      return { ok: false, message: 'A política deste negócio exige aprovação da equipe, mas esse recurso não está disponível. Não confirme o agendamento.' };
    }
    if (outcome.status === 'notification_failed') {
      await saveSession(identity, { ...session, step: 'confirm', pendingApprovalId: null });
      return { ok: false, message: 'Não foi possível avisar a equipe. O agendamento ainda não foi confirmado.' };
    }
    if (outcome.status === 'pending') {
      return {
        ok: true,
        status: 'pending_approval',
        approvalId: outcome.approvalId,
        service: service.name,
        date: formatDate(start, runtime),
        time: formatTime(start),
      };
    }
    if (outcome.status !== 'confirmed') {
      return { ok: false, message: 'Não foi possível validar os dados do agendamento.' };
    }
    const confirmed = outcome.booking;
    await clearSession(identity);
    return { ok: true, service: confirmed.service.name, date: formatDate(confirmed.start, runtime), time: formatTime(confirmed.start), eventId: confirmed.booking.id };
  }

  if (name === 'consultar_meus_agendamentos') {
    if (!customerTag) return { ok: false, message: 'A consulta de agendamentos não está disponível agora. Não invente agendamentos.' };
    const bookings = await bookingService.listUpcomingBookings({ customerTag });
    return {
      ok: true,
      bookings: bookings.map((booking) => ({ booking_id: booking.id, ...describeBooking(booking, runtime) })),
      message: bookings.length ? undefined : 'Nenhum agendamento futuro encontrado para esta pessoa.',
    };
  }

  if (name === 'preparar_cancelamento') {
    if (!customerTag) return { ok: false, message: 'O cancelamento não está disponível agora. Peça para a pessoa falar com a equipe.' };
    const bookings = await bookingService.listUpcomingBookings({ customerTag });
    if (!bookings.length) return { ok: false, message: 'A pessoa não tem agendamentos futuros. Diga isso; não há nada para cancelar.' };
    let booking = null;
    if (args.booking_id) {
      booking = bookings.find((item) => item.id === args.booking_id);
      if (!booking) return { ok: false, message: 'Esse booking_id não está entre os agendamentos futuros da pessoa. Use consultar_meus_agendamentos para obter o booking_id certo.' };
    } else if (bookings.length === 1) {
      [booking] = bookings;
    } else {
      // Vários agendamentos e nenhum escolhido: o canal mostra a lista com botões.
      effects.showCancelOptions = true;
      return { ok: true, needsChoice: true, bookings: bookings.map((item) => ({ booking_id: item.id, ...describeBooking(item, runtime) })), message: 'Pergunte qual agendamento a pessoa quer cancelar. Logo após a sua resposta, a lista aparece com um botão de cancelar em cada um. Não diga que algo foi cancelado.' };
    }
    await cancellation.remember(identity, booking.id);
    effects.cancelPrompt = { eventId: booking.id };
    return { ok: true, booking: describeBooking(booking, runtime), message: 'Mostre o agendamento e pergunte se a pessoa confirma o cancelamento. Sua resposta vai com os botões "Sim, cancelar" e "Manter"; ela também pode responder por escrito. Nada foi cancelado ainda.' };
  }

  if (name === 'confirmar_cancelamento') {
    // Só vale um pedido preparado em turno anterior e uma resposta afirmativa explícita.
    const pending = activeCancellation(session);
    if (!pending) return { ok: false, message: 'Não há cancelamento preparado. Use preparar_cancelamento e pergunte se a pessoa confirma.' };
    if (!isExplicitCancellation(userText)) return { ok: false, message: 'A confirmação precisa ser explícita. Pergunte se a pessoa confirma o cancelamento.' };
    try {
      const result = await cancellation.cancel(identity, pending.eventId);
      if (!result.ok) return { ok: false, message: cancellation.failureText(result.reason) };
      return { ok: true, cancelled: describeBooking(result.cancelled, runtime), message: 'Agendamento cancelado na agenda. Confirme isso para a pessoa.' };
    } catch {
      // A agenda pode ter apagado o evento antes da falha: não afirme nem negue.
      return { ok: false, message: 'Não consegui confirmar o cancelamento agora. Peça desculpas e oriente a conferir em /meusagendamentos em instantes; não diga que foi cancelado.' };
    }
  }

  return { ok: false, message: 'Ferramenta desconhecida.' };
}

// Modelos erram aritmética de datas ("próxima sexta" virou 10/11, uma terça).
// O prompt traz os próximos dias já resolvidos, com o dia da semana.
export function upcomingDaysTable(runtime, now = DateTime.now(), days = 14) {
  const start = now.setZone(runtime.timezone).startOf('day');
  return Array.from({ length: days }, (_, i) => {
    const day = start.plus({ days: i });
    const label = i === 0 ? ' (hoje)' : i === 1 ? ' (amanhã)' : '';
    return `${day.setLocale(runtime.locale).toFormat('cccc dd/LL/yyyy')}${label}`;
  }).join('; ');
}
function systemPrompt(session, runtime) {
  const business = runtime.business;
  const now = DateTime.now().setZone(runtime.timezone);
  const today = now.setLocale(runtime.locale).toFormat('cccc, dd/LL/yyyy');
  // O histórico já é enviado como mensagens; repeti-lo no estado duplicaria tokens.
  const { history: _history, ...state } = session || {};
  const instructions = business.assistant.instructions.map((instruction) => `- ${instruction}`).join('\n');
  const catalog = business.catalog.services
    .map((service) => `${service.id}: ${service.name} (${service.durationMinutes} min, ${runtime.formatCurrency(service.price)})`)
    .join('; ');
  return `Você é o atendente virtual de ${business.displayName}. Sua persona é ${business.assistant.persona}. Responda em ${business.locale}, de forma curta, simpática e natural, em texto simples: sem Markdown, asteriscos, sublinhados ou #. Hoje é ${today} e o fuso é ${runtime.timezone}.

Próximos dias: ${upcomingDaysTable(runtime, now)}. Nunca calcule datas de cabeça: para dia da semana, use esta lista; "sexta", "nesta sexta", "próxima sexta" e "sexta que vem" significam a mesma coisa: a primeira sexta da lista depois de hoje (vale para qualquer dia da semana). Se a expressão for ambígua, como "semana que vem", "sexta da semana que vem", "a outra sexta" ou "daqui a 15 dias", pergunte a data exata antes de consultar horários. Ao citar uma data, diga sempre o dia da semana junto, como aparece na lista.

Objetivo desta conversa: ${business.workflow.goal}. Informações que podem ser necessárias: ${business.workflow.collect.join(', ')}.
Catálogo: ${catalog}.

Instruções deste negócio:
${instructions}

Regras do motor: consulte uma ferramenta antes de afirmar disponibilidade ou concluir uma ação. Se a política exigir aprovação humana, informe que a solicitação aguarda a equipe e nunca diga que o agendamento está confirmado antes do resultado aprovado. Não afirme que o negócio está fechado sem verificar a regra aplicável. Uma confirmação precisa ser explícita e vir da pessoa cliente; números de horário, como 17 ou 15:43, não são confirmação. Nunca diga que uma ação foi concluída sem receber o resultado positivo da ferramenta; antes de confirmar_agendamento retornar ok, apresente o horário como pergunta ("Posso agendar...?"), nunca como "agendei" ou "marquei". Você só fala quando a pessoa escreve: nunca diga "um momento", "vou verificar" ou "vou tentar de novo"; se uma ferramenta falhar, peça desculpas e peça para tentar de novo em alguns minutos. Não chame selecionar_horario e confirmar_agendamento no mesmo turno. Depois de selecionar_horario, o resumo é enviado com os botões "Confirmar agendamento" e "Escolher outro"; diga que o cliente pode tocar no botão ou responder por escrito. Para cancelar um agendamento já marcado, use preparar_cancelamento (com o booking_id quando a pessoa indicar qual) e nunca peça confirmação de cancelamento sem ter chamado essa ferramenta; só diga que algo foi cancelado quando confirmar_cancelamento retornar ok. Use somente as capacidades disponíveis para esta conversa.

Estado atual da conversa: ${JSON.stringify(state)}`;
}
export async function answerWithAI({
  identity,
  text,
  customerName,
  session,
  businessRuntime = defaultBusinessRuntime,
  humanApprovalService = null,
  modelClient = null,
  sessionStore = defaultSessionStore,
  // Pedidos da IA para o canal, como mostrar os botões de cancelar.
  effects = {},
}) {
  if (!modelClient && !config.openaiApiKey) throw new Error('OPENAI_API_KEY não configurada.');
  const runtime = businessRuntime;
  const sessions = sessionStore;
  const history = sanitizeHistory(session.history);

  async function saveTurn(reply) {
    const latest = await sessions.getSession(identity);
    await sessions.saveSession(identity, {
      ...latest,
      businessId: runtime.businessId,
      configVersion: runtime.configVersion,
      history: appendTurn(history, { user: text, assistant: reply }),
      customerName,
    });
  }
  const bookingService = createBookingService({
    runtime,
    calendar: {
      listBusyEvents: (day, context) => listBusyEvents(day, context),
      buildSlots: (day, duration, busyEvents, context) => buildSlots(day, duration, busyEvents, context),
      createBooking: (booking, context) => createBooking(booking, context),
      listCustomerBookings: (query, context) => listCustomerBookings(query, context),
      cancelCustomerBooking: (query, context) => cancelCustomerBooking(query, context),
    },
  });
  const customerTag = deriveCustomerTag(identity, config.customerTagSecret);
  const cancellation = createCancellationService({
    runtime,
    bookingService,
    sessionStore: sessions,
    customerTagFor: (value) => deriveCustomerTag(value, config.customerTagSecret),
  });
  const appointmentConfirmation = createAppointmentConfirmationService({
    runtime,
    bookingService,
    humanApprovalService,
    approvalAvailable: !config.appsScriptUrl || config.appsScriptIdempotencyEnabled,
    calendarSupportsIdempotency: !config.appsScriptUrl || config.appsScriptIdempotencyEnabled,
  });
  const tools = createTools(runtime);
  const client = modelClient || new OpenAI({ apiKey: config.openaiApiKey });
  const messages = [
    { role: 'system', content: systemPrompt(session, runtime) },
    ...history,
    { role: 'user', content: text },
  ];
  // Datas citadas pelo cliente chegam resolvidas; o modelo não faz a conta.
  const dateNote = dateMentionsNote(text, runtime);
  if (dateNote) messages.push({ role: 'system', content: dateNote });

  officeBusy();
  let selectionPreparedThisTurn = false;
  for (let round = 0; round < 4; round += 1) {
    const response = await client.chat.completions.create({
      model: config.openaiModel,
      messages,
      tools,
      tool_choice: tools.length ? 'auto' : 'none',
      temperature: 0.2,
      max_tokens: 350,
    });
    officeUsage(config.openaiModel, response.usage);
    const message = response.choices[0].message;
    messages.push(message);
    if (!message.tool_calls?.length) {
      const reply = plainText(message.content) || 'Pode me informar o serviço e o dia que deseja agendar?';
      await saveTurn(reply);
      return reply;
    }
    if (message.tool_calls.some((call) => call.function.name === 'selecionar_horario')) {
      selectionPreparedThisTurn = true;
    }
    for (const toolCall of message.tool_calls) {
      let args;
      try { args = JSON.parse(toolCall.function.arguments || '{}'); } catch { args = {}; }
      let result;
      try {
        result = await executeTool(toolCall.function.name, args, { identity, customerName, session, userText: text, runtime, bookingService, appointmentConfirmation, cancellation, effects, sessions, customerTag, selectionPreparedThisTurn });
      } catch (error) {
        // A confirmação continua propagando: a reserva pode ter sido criada antes da falha.
        if (toolCall.function.name === 'confirmar_agendamento') throw error;
        console.error(`Falha na ferramenta ${toolCall.function.name}:`, safeError(error));
        result = toolCall.function.name === 'confirmar_cancelamento'
          // A agenda pode ter apagado o evento antes da falha: não afirme nem negue.
          ? { ok: false, systemFailure: true, message: 'Não consegui confirmar o cancelamento agora. Peça desculpas e oriente a conferir em /meusagendamentos em alguns minutos; não diga que foi cancelado nem "um momento".' }
          : { ok: false, systemFailure: true, message: TOOL_FAILURE_MESSAGE };
      }
      messages.push({ role: 'tool', tool_call_id: toolCall.id, content: JSON.stringify(result) });
      if (result.status === 'pending_approval') {
        const reply = 'Solicitei a aprovação da equipe para esse horário. O agendamento ainda não está confirmado; avisarei você quando houver uma decisão.';
        await saveTurn(reply);
        return reply;
      }
      session = { ...session, ...(result.ok && result.service ? { serviceName: result.service } : {}) };
    }
  }
  return 'Desculpe, me enrolei aqui. Pode me dizer de novo o que você precisa?';
}
