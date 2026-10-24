import OpenAI from 'openai';
import { DateTime } from 'luxon';
import { config } from './config.js';
import { SERVICES, formatCurrency } from './services.js';
import { BUSINESS } from './business.js';
import { parseDate, formatDate, formatTime } from './date.js';
import { getAvailableSlots, isSlotAvailable, confirmBooking } from './booking.js';
import { getSession, saveSession, clearSession } from './store.js';

const toolCapabilityByName = {\n  consultar_horarios: 'availability.check',\n  selecionar_horario: 'appointment.prepare',\n  confirmar_agendamento: 'appointment.confirm',\n};\n\nconst tools = [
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
      description: 'Conclui o agendamento confirmado. Só use após confirmação explícita do cliente, como sim, confirmar ou pode marcar.',
      parameters: { type: 'object', additionalProperties: false, properties: {}, required: [] },
    },
  },
];\n\nconst enabledTools = tools.filter((tool) => BUSINESS.capabilities.includes(toolCapabilityByName[tool.function.name]));\n\nfunction serviceById(id) { return SERVICES.find((service) => service.id === id); }
function normalizeName(name) { return name || 'Cliente'; }
function isExplicitConfirmation(text) {
  const value = text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
  return /^(sim|s|confirmo|confirmar|pode marcar|pode agendar|pode confirmar|esta certo|tudo certo|ok|pode ser)([.! ]|$)/.test(value);
}

async function executeTool(name, args, { identity, customerName, session, userText }) {\n  const capability = toolCapabilityByName[name];\n  if (!capability || !BUSINESS.capabilities.includes(capability)) {\n    return { ok: false, message: 'Esta capacidade não está habilitada para este negócio.' };\n  }
  if (name === 'consultar_horarios') {
    const service = serviceById(args.service_id);
    const date = parseDate(args.date);
    if (!service || !date) return { ok: false, message: 'Serviço ou data inválidos.' };
    let availability;
    try { availability = await getAvailableSlots({ serviceId: service.id, date }); }
    catch (error) { return { ok: false, message: error.message }; }
    const slots = availability.slots;
    const available = slots.map((slot) => ({ start: slot.toISO(), time: formatTime(slot) }));
    await saveSession(identity, { ...session, step: 'slot', serviceId: service.id, date: date.toISODate(), availableSlots: available });
    return { ok: true, service: service.name, date: formatDate(date), resolvedDate: date.toISODate(), duration: service.duration, slots: available };
  }

  if (name === 'selecionar_horario') {
    const service = serviceById(args.service_id);
    const start = DateTime.fromISO(args.start, { zone: config.timezone });
    if (!service || !start.isValid) return { ok: false, message: 'Serviço ou horário inválidos.' };
    const date = start.startOf('day');
    if (!(await isSlotAvailable({ serviceId: service.id, start }))) return { ok: false, message: 'Esse horário não está mais disponível. Consulte os horários novamente.' };
    await saveSession(identity, { ...session, step: 'confirm', serviceId: service.id, pendingStart: start.toISO(), date: date.toISODate() });
    return { ok: true, service: service.name, date: formatDate(start), start: formatTime(start), end: formatTime(start.plus({ minutes: service.duration })), price: service.price };
  }

  if (name === 'confirmar_agendamento') {
    if (!isExplicitConfirmation(userText)) return { ok: false, message: 'A confirmação precisa ser explícita. Mostre o resumo e pergunte se o cliente confirma.' };
    const service = serviceById(session.serviceId);
    const start = DateTime.fromISO(session.pendingStart || '', { zone: config.timezone });
    if (!service || !start.isValid) return { ok: false, message: 'Não há um horário pendente para confirmar.' };
    let confirmed;
    try { confirmed = await confirmBooking({ serviceId: service.id, start, customerName: normalizeName(customerName), chatId: identity.externalId }); }
    catch (error) { return { ok: false, message: error.message || 'Não foi possível confirmar o agendamento.' }; }
    await clearSession(identity);
    return { ok: true, service: confirmed.service.name, date: formatDate(confirmed.start), time: formatTime(confirmed.start), eventId: confirmed.booking.id };
  }

  return { ok: false, message: 'Ferramenta desconhecida.' };
}

function systemPrompt(session) {
  const today = DateTime.now().setZone(config.timezone).toFormat('dd/LL/yyyy');
  const instructions = BUSINESS.assistant.instructions.map((instruction) => `- ${instruction}`).join('\n');
  const catalog = BUSINESS.catalog.services
    .map((service) => `${service.id}: ${service.name} (${service.durationMinutes} min, ${formatCurrency(service.price)})`)
    .join('; ');
  return `Você é o atendente virtual de ${BUSINESS.displayName}. Sua persona é ${BUSINESS.assistant.persona}. Responda em ${BUSINESS.locale}, de forma curta, simpática e natural. Hoje é ${today} e o fuso é ${BUSINESS.timezone}.

Objetivo desta conversa: ${BUSINESS.workflow.goal}. Informações que podem ser necessárias: ${BUSINESS.workflow.collect.join(', ')}.
Catálogo: ${catalog}.

Instruções deste negócio:
${instructions}

Regras do motor: consulte uma ferramenta antes de afirmar disponibilidade ou concluir uma ação. Não afirme que o negócio está fechado sem verificar a regra aplicável. Uma confirmação precisa ser explícita e vir da pessoa cliente; números de horário, como 17 ou 15:43, não são confirmação. Nunca diga que uma ação foi concluída sem receber o resultado positivo da ferramenta. Não chame selecionar_horario e confirmar_agendamento no mesmo turno. Use somente as capacidades disponíveis para esta conversa.

Estado atual da conversa: ${JSON.stringify(session)}`;
}

export async function answerWithAI({ identity, text, customerName, session }) {
  if (!config.openaiApiKey) throw new Error('OPENAI_API_KEY não configurada.');
  const client = new OpenAI({ apiKey: config.openaiApiKey });
  const messages = [
    { role: 'system', content: systemPrompt(session) },
    ...(session.history || []).slice(-10),
    { role: 'user', content: text },
  ];

  for (let round = 0; round < 4; round += 1) {
    const response = await client.chat.completions.create({
      model: config.openaiModel,
      messages,
      tools: enabledTools,
      tool_choice: enabledTools.length ? 'auto' : 'none',
      temperature: 0.2,
      max_tokens: 350,
    });
    const message = response.choices[0].message;
    messages.push(message);
    if (!message.tool_calls?.length) {
      const reply = message.content || 'Pode me informar o serviço e o dia que deseja agendar?';
      await saveSession(identity, { ...(await getSession(identity)), history: [...messages.slice(-12), { role: 'assistant', content: reply }], customerName });
      return reply;
    }
    for (const toolCall of message.tool_calls) {
      let args;
      try { args = JSON.parse(toolCall.function.arguments || '{}'); } catch { args = {}; }
      const result = await executeTool(toolCall.function.name, args, { identity, customerName, session, userText: text });
      messages.push({ role: 'tool', tool_call_id: toolCall.id, content: JSON.stringify(result) });
      session = { ...session, ...(result.ok && result.service ? { serviceName: result.service } : {}) };
    }
  }
  return 'Estou consultando a agenda. Pode me dizer novamente qual horário prefere?';
}
