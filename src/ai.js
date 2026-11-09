import { isSafeAppointmentConfirmation } from './confirmation.js';
import { createAppointmentConfirmationService } from './appointment-confirmation.js';
import OpenAI from 'openai';
import { DateTime } from 'luxon';
import { randomUUID } from 'node:crypto';
import { config } from './config.js';
import { defaultBusinessRuntime } from './business.js';
import { createBookingService } from './booking-service.js';
import { listBusyEvents, buildSlots, createBooking, listCustomerBookings } from './calendar.js';
import { customerTag as deriveCustomerTag } from './customer-tag.js';
import { parseDate, formatDate, formatTime } from './date.js';
import { appendTurn, sanitizeHistory } from './conversation-history.js';
import * as defaultSessionStore from './store.js';

const toolCapabilityByName = {
  consultar_horarios: 'availability.check',
  selecionar_horario: 'appointment.prepare',
  confirmar_agendamento: 'appointment.confirm',
  consultar_meus_agendamentos: 'appointment.list',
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
];
  return tools.filter((tool) => runtime.capabilities.includes(toolCapabilityByName[tool.function.name]));
}

function normalizeName(name) { return name || 'Cliente'; }

async function executeTool(name, args, { identity, customerName, session, userText, runtime, bookingService, appointmentConfirmation, sessions, customerTag = null, selectionPreparedThisTurn = false }) {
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
    catch (error) { return { ok: false, message: error.message }; }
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
    await saveSession(identity, { ...session, businessId: runtime.businessId, configVersion: runtime.configVersion, step: 'confirm', serviceId: service.id, pendingStart: start.toISO(), date: date.toISODate(), confirmationKey: randomUUID() });
    return { ok: true, service: service.name, date: formatDate(start, runtime), start: formatTime(start), end: formatTime(start.plus({ minutes: service.duration })), price: service.price, currency: runtime.business.currency };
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
      bookings: bookings.map((booking) => ({ service: booking.serviceName, date: formatDate(booking.start, runtime), start: formatTime(booking.start), end: formatTime(booking.end) })),
      message: bookings.length ? undefined : 'Nenhum agendamento futuro encontrado para esta pessoa.',
    };
  }

  return { ok: false, message: 'Ferramenta desconhecida.' };
}
function systemPrompt(session, runtime) {
  const business = runtime.business;
  const today = DateTime.now().setZone(runtime.timezone).toFormat('dd/LL/yyyy');
  // O histórico já é enviado como mensagens; repeti-lo no estado duplicaria tokens.
  const { history: _history, ...state } = session || {};
  const instructions = business.assistant.instructions.map((instruction) => `- ${instruction}`).join('\n');
  const catalog = business.catalog.services
    .map((service) => `${service.id}: ${service.name} (${service.durationMinutes} min, ${runtime.formatCurrency(service.price)})`)
    .join('; ');
  return `Você é o atendente virtual de ${business.displayName}. Sua persona é ${business.assistant.persona}. Responda em ${business.locale}, de forma curta, simpática e natural. Hoje é ${today} e o fuso é ${runtime.timezone}.

Objetivo desta conversa: ${business.workflow.goal}. Informações que podem ser necessárias: ${business.workflow.collect.join(', ')}.
Catálogo: ${catalog}.

Instruções deste negócio:
${instructions}

Regras do motor: consulte uma ferramenta antes de afirmar disponibilidade ou concluir uma ação. Se a política exigir aprovação humana, informe que a solicitação aguarda a equipe e nunca diga que o agendamento está confirmado antes do resultado aprovado. Não afirme que o negócio está fechado sem verificar a regra aplicável. Uma confirmação precisa ser explícita e vir da pessoa cliente; números de horário, como 17 ou 15:43, não são confirmação. Nunca diga que uma ação foi concluída sem receber o resultado positivo da ferramenta. Não chame selecionar_horario e confirmar_agendamento no mesmo turno. Depois de selecionar_horario, o resumo é enviado com os botões "Confirmar agendamento" e "Escolher outro"; diga que o cliente pode tocar no botão ou responder por escrito. Use somente as capacidades disponíveis para esta conversa.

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
    },
  });
  const customerTag = deriveCustomerTag(identity, config.customerTagSecret);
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
    const message = response.choices[0].message;
    messages.push(message);
    if (!message.tool_calls?.length) {
      const reply = message.content || 'Pode me informar o serviço e o dia que deseja agendar?';
      await saveTurn(reply);
      return reply;
    }
    if (message.tool_calls.some((call) => call.function.name === 'selecionar_horario')) {
      selectionPreparedThisTurn = true;
    }
    for (const toolCall of message.tool_calls) {
      let args;
      try { args = JSON.parse(toolCall.function.arguments || '{}'); } catch { args = {}; }
      const result = await executeTool(toolCall.function.name, args, { identity, customerName, session, userText: text, runtime, bookingService, appointmentConfirmation, sessions, customerTag, selectionPreparedThisTurn });
      messages.push({ role: 'tool', tool_call_id: toolCall.id, content: JSON.stringify(result) });
      if (result.status === 'pending_approval') {
        const reply = 'Solicitei a aprovação da equipe para esse horário. O agendamento ainda não está confirmado; avisarei você quando houver uma decisão.';
        await saveTurn(reply);
        return reply;
      }
      session = { ...session, ...(result.ok && result.service ? { serviceName: result.service } : {}) };
    }
  }
  return 'Estou consultando a agenda. Pode me dizer novamente qual horário prefere?';
}
