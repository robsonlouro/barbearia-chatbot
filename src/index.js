import { Bot, InlineKeyboard } from 'grammy';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { DateTime } from 'luxon';
import { config } from './config.js';
import { createDemoLimit } from './demo-limit.js';
import { defaultBusinessRuntime } from './business.js';
import { createBookingService } from './booking-service.js';
import { listBusyEvents, buildSlots, createBooking, listCustomerBookings, cancelCustomerBooking } from './calendar.js';
import { createCancellationService } from './cancellation.js';
import { cancelListKeyboard, cancelConfirmKeyboard, cancellationErrorMessage, CANCEL_ASK_PATTERN, CANCEL_YES_PATTERN, CANCEL_KEEP } from './cancel-buttons.js';
import { customerTag } from './customer-tag.js';
import { getSession, saveSession, clearSession } from './store.js';
import { parseDate, formatDate, formatTime } from './date.js';

import { answerWithAI } from './ai.js';
import { businessIdentity } from './identity.js';
import { parseReplyCommand, parseResumeCommand } from './handoff.js';
import { createHandoffService, isHandoffActive } from './handoff-service.js';
import { supabase } from './db.js';
import { createSupabaseApprovalRepository } from './supabase-approval-repository.js';
import { createHumanApprovalService } from './human-approval-service.js';
import { createAppointmentConfirmationService } from './appointment-confirmation.js';
import { createProposalConfirmation } from './proposal-confirmation.js';
import { validateWebhookSecret, ignoreRepeatedUpdates, createTelegramWebhookHandler, catchHandlerErrors } from './webhook-security.js';
import { safeError } from './log-safety.js';
import { confirmationKeyboard, CONFIRM_CALLBACK_PATTERN, pendingProposal, isCurrentProposal } from './confirmation-buttons.js';
import { INSTAGRAM_PATH, createInstagramChannelHandler, createInstagramResponder } from './instagram-channel.js';
import { officeError } from './office-telemetry.js';

const bot = new Bot(config.telegramToken);
const demoLimit = createDemoLimit({ exempt: config.handoffAdminIds });
if (demoLimit.limit > 0) console.log(`Demonstração: até ${demoLimit.limit} mensagens por pessoa por dia.`);

// Antes de tudo: um erro em qualquer handler vira log seguro e aviso ao cliente (seção 11.47).
bot.use(catchHandlerErrors());
// Em seguida: uma reentrega do Telegram não executa os handlers de novo.
bot.use(ignoreRepeatedUpdates());
const businessRuntime = defaultBusinessRuntime;
const bookingService = createBookingService({
  runtime: businessRuntime,
  calendar: {
    listBusyEvents: (day, runtime) => listBusyEvents(day, runtime),
    buildSlots: (day, duration, busyEvents, runtime) => buildSlots(day, duration, busyEvents, runtime),
    createBooking: (booking, runtime) => createBooking(booking, runtime),
    listCustomerBookings: (query, runtime) => listCustomerBookings(query, runtime),
    cancelCustomerBooking: (query, runtime) => cancelCustomerBooking(query, runtime),
  },
});
const customerTagFor = (identity) => customerTag(identity, config.customerTagSecret);
const cancellation = createCancellationService({
  runtime: businessRuntime,
  bookingService,
  sessionStore: { getSession, saveSession },
  customerTagFor,
});
if (!config.customerTagSecret) {
  console.warn('CUSTOMER_TAG_SECRET ausente: agendamentos novos não serão listados em /meusagendamentos.');
}
const identityFor = (ctx) => businessIdentity(businessRuntime.businessId, 'telegram', ctx.chat.id);
const serviceKeyboard = () => new InlineKeyboard(businessRuntime.services.map((s) => [InlineKeyboard.text(`${s.name} · ${s.duration} min`, `service:${s.id}`)]));
const dateKeyboard = () => new InlineKeyboard().text('Hoje', 'date:hoje').text('Amanhã', 'date:amanha');
const isAdmin = (ctx) => config.handoffAdminIds.includes(String(ctx.from?.id));
const adminListConfigured = () => config.handoffAdminIds.length > 0;
const activeHandoff = isHandoffActive;

async function notifyAdmins(message) {
  const results = await Promise.allSettled(config.handoffAdminIds.map((id) => bot.api.sendMessage(id, message)));
  return results.filter((result) => result.status === 'fulfilled').length;
}

const handoffService = createHandoffService({
  getSession,
  saveSession,
  notifyAdmins,
  sendMessage: (chatId, message) => bot.api.sendMessage(chatId, message),
});

async function notifyApprovalAdmins({ approvalId, summary }) {
  const message = `📅 Aprovação de agendamento necessária
${businessRuntime.business.displayName}
${summary}

Aprovar: /aprovar ${approvalId}
Rejeitar: /rejeitar ${approvalId}`;
  const results = await Promise.allSettled(
    config.telegramApprovalAdminIds.map((id) => bot.api.sendMessage(id, message)),
  );
  return results.filter((result) => result.status === 'fulfilled').length;
}

const approvalRepository = supabase
  ? createSupabaseApprovalRepository(supabase, businessRuntime.businessId)
  : null;
const approvalInfrastructureReady = Boolean(
  approvalRepository && config.telegramApprovalAdminIds.length > 0,
);
const humanApprovalService = approvalInfrastructureReady
  ? createHumanApprovalService({
    runtime: businessRuntime,
    repository: approvalRepository,
    authorizedApproverIds: config.telegramApprovalAdminIds,
    notifyApprovers: notifyApprovalAdmins,
    executors: {
      'appointment.confirm': async (payload, context) => {
        if (config.appsScriptUrl && !config.appsScriptIdempotencyEnabled) {
          throw Object.assign(
            new Error('O Apps Script ainda não está certificado para idempotência.'),
            { safeToRetry: true },
          );
        }
        if (context.identity.channel !== 'telegram') {
          throw Object.assign(new Error('Este executor ainda aceita apenas solicitações Telegram.'), { safeToRetry: true });
        }
        const service = bookingService.findServiceById(payload.serviceId);
        const start = DateTime.fromISO(payload.start || '', { zone: businessRuntime.timezone });
        if (!service || !start.isValid) {
          throw Object.assign(new Error('Os dados da reserva não são mais válidos.'), { safeToRetry: true });
        }
        const confirmed = await bookingService.confirmBooking({
          serviceId: service.id,
          start,
          customerName: payload.customerName || 'Cliente',
          chatId: context.identity.externalId,
          idempotencyKey: context.idempotencyKey,
          customerTag: customerTagFor(context.identity),
        });
        return {
          bookingId: confirmed.booking.id,
          serviceId: confirmed.service.id,
          serviceName: confirmed.service.name,
          start: confirmed.start.toISO(),
          calendarEventId: confirmed.booking.id,
        };
      },
    },
  })
  : null;
const appointmentConfirmation = createAppointmentConfirmationService({
  runtime: businessRuntime,
  bookingService,
  humanApprovalService,
  approvalAvailable: !config.appsScriptUrl || config.appsScriptIdempotencyEnabled,
  calendarSupportsIdempotency: !config.appsScriptUrl || config.appsScriptIdempotencyEnabled,
});
const proposalConfirmation = createProposalConfirmation({
  runtime: businessRuntime,
  appointmentConfirmation,
  sessionStore: { getSession, saveSession, clearSession },
  customerTagFor,
  isApprovalStillPending: async (approvalId) => (await approvalRepository.get(approvalId))?.status === 'pending',
});

async function cancelPendingApproval(identity, session) {
  if (!session?.pendingApprovalId) return { status: 'none' };
  if (!humanApprovalService) return { status: 'unavailable' };
  try {
    return await humanApprovalService.cancel({ approvalId: session.pendingApprovalId, identity });
  } catch (error) {
    console.error('Falha ao cancelar aprovação pendente:', safeError(error));
    return { status: 'unavailable' };
  }
}

async function welcome(ctx) {
  const identity = identityFor(ctx);
  const session = await getSession(identity);
  if (activeHandoff(session)) {
    return ctx.reply('Seu atendimento está com uma pessoa da equipe. Ela responderá por aqui assim que possível.');
  }
  if (session.pendingApprovalId) {
    const cancelled = await cancelPendingApproval(identity, session);
    if (cancelled.status !== 'cancelled') {
      return ctx.reply('Seu agendamento está em análise pela equipe e não pode ser reiniciado agora. Para acompanhar, aguarde uma resposta; se necessário, use /cancelar.');
    }
  }
  await clearSession(identity);
  await ctx.reply(`Olá! Eu sou o assistente da ${businessRuntime.business.displayName}.\n\nQual serviço você deseja agendar?`, { reply_markup: serviceKeyboard() });
}

bot.command('start', welcome);

// Lista os agendamentos futuros; com a capacidade de cancelar, cada um ganha um botão.
async function showMyBookings(ctx, { emptyText = 'Você não tem agendamentos futuros. Para marcar, digite /start.' } = {}) {
  const tag = customerTagFor(identityFor(ctx));
  if (!tag) return ctx.reply('A consulta de agendamentos ainda não está disponível.');
  try {
    const bookings = await bookingService.listUpcomingBookings({ customerTag: tag });
    if (!bookings.length) return ctx.reply(emptyText);
    const lines = bookings.map((booking) => `• ${cancellation.bookingLine(booking)}`);
    const keyboard = businessRuntime.capabilities.includes('appointment.cancel') ? cancelListKeyboard(bookings) : null;
    const footer = keyboard ? ['', 'Para desmarcar, toque no horário abaixo.'] : [];
    return ctx.reply(['Seus próximos agendamentos:', '', ...lines, ...footer].join('\n'), keyboard ? { reply_markup: keyboard } : undefined);
  } catch (error) {
    console.error('Falha ao listar agendamentos do cliente:', safeError(error));
    return ctx.reply('Não consegui consultar seus agendamentos agora. Tente novamente em instantes.');
  }
}

bot.command('meusagendamentos', (ctx) => showMyBookings(ctx));

bot.callbackQuery(CANCEL_ASK_PATTERN, async (ctx) => {
  const identity = identityFor(ctx);
  const tag = customerTagFor(identity);
  try {
    // Relê a agenda: o botão pode ser de uma lista antiga.
    const booking = tag && (await bookingService.listUpcomingBookings({ customerTag: tag })).find((item) => item.id === ctx.match[1]);
    await ctx.answerCallbackQuery();
    if (!booking) return ctx.reply(cancellationErrorMessage('not_found'));
    // Permite responder "pode cancelar" por escrito em vez de tocar no botão.
    await cancellation.remember(identity, booking.id);
    return ctx.reply(`Cancelar este agendamento?\n\n${cancellation.bookingLine(booking)}`, { reply_markup: cancelConfirmKeyboard(booking.id) });
  } catch (error) {
    console.error('Falha ao preparar cancelamento:', safeError(error));
    await ctx.answerCallbackQuery();
    return ctx.reply('Não consegui consultar seus agendamentos agora. Tente novamente em instantes.');
  }
});

bot.callbackQuery(CANCEL_KEEP, async (ctx) => {
  await cancellation.forget(identityFor(ctx));
  await ctx.answerCallbackQuery({ text: 'Agendamento mantido.' });
  await ctx.editMessageText('Combinado, seu agendamento continua marcado.').catch(() => {});
});

bot.callbackQuery(CANCEL_YES_PATTERN, async (ctx) => {
  try {
    const result = await cancellation.cancel(identityFor(ctx), ctx.match[1]);
    if (result.reason === 'busy') return ctx.answerCallbackQuery({ text: cancellation.failureText('busy') });
    await ctx.answerCallbackQuery(result.ok ? { text: 'Agendamento cancelado.' } : undefined);
    if (!result.ok) return ctx.reply(cancellation.failureText(result.reason));
    const text = cancellation.cancelledText(result.cancelled);
    await ctx.editMessageText(text).catch(() => ctx.reply(text));
  } catch (error) {
    console.error('Falha ao cancelar agendamento:', safeError(error));
    await ctx.answerCallbackQuery({ text: 'Não foi possível cancelar agora.' });
    return ctx.reply('Não consegui cancelar agora. Tente novamente em instantes.');
  }
});

bot.command('humano', async (ctx) => {
  if (!adminListConfigured()) {
    return ctx.reply('O atendimento humano ainda não está configurado. Tente novamente mais tarde.');
  }
  const identity = identityFor(ctx);
  const customerName = [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(' ') || 'Cliente';
  const result = await handoffService.request({
    identity,
    notification: `🙋 Pedido de atendimento humano\nCliente: ${customerName}\nChat ID: ${ctx.chat.id}\n\nResponda usando:\n/responder ${ctx.chat.id} sua mensagem\n\nPara devolver o atendimento ao bot:\n/retomar ${ctx.chat.id}`,
  });
  if (result.status === 'already_active') {
    return ctx.reply('Seu atendimento já está encaminhado para a equipe. Ela responderá por aqui assim que possível.');
  }
  if (result.status === 'notification_failed') {
    return ctx.reply('Não consegui avisar a equipe agora. Tente novamente mais tarde ou entre em contato por outro canal.');
  }
  await ctx.reply('Encaminhei seu pedido para a equipe. Enquanto o atendimento humano estiver ativo, o assistente automático ficará em pausa.');
});

bot.command('cancelar', async (ctx) => {
  const identity = identityFor(ctx);
  const session = await getSession(identity);
  if (activeHandoff(session)) {
    return ctx.reply('Seu atendimento está com uma pessoa da equipe. Peça a ela para encerrar o atendimento humano antes de reiniciar o agendamento.');
  }
  if (session.pendingApprovalId) {
    const cancelled = await cancelPendingApproval(identity, session);
    if (cancelled.status !== 'cancelled') {
      return ctx.reply('A equipe já está analisando este agendamento ou não consegui consultar seu estado. Não consigo cancelar agora.');
    }
  }
  await clearSession(identity);
  // /cancelar interrompe o agendamento em andamento; desmarcar um horário já marcado é pelos botões.
  await ctx.reply('Pronto, interrompi o agendamento em andamento.');
  return showMyBookings(ctx, { emptyText: 'Você não tem agendamentos marcados. Quando quiser, digite /start.' });
});

// Comandos administrativos: os IDs autorizados ficam em TELEGRAM_HANDOFF_ADMIN_IDS.
bot.command('responder', async (ctx) => {
  if (!isAdmin(ctx)) return ctx.reply('Você não tem permissão para usar esse comando.');
  const parsed = parseReplyCommand(ctx.match);
  if (!parsed) return ctx.reply('Uso: /responder CHAT_ID mensagem');
  const { chatId, message } = parsed;
  const identity = businessIdentity(businessRuntime.businessId, 'telegram', chatId);
  try {
    const result = await handoffService.reply({ identity, chatId, message });
    if (result.status === 'inactive') return ctx.reply('Esse chat não está em atendimento humano ativo.');
    await ctx.reply(`Mensagem enviada para o chat ${chatId}.`);
  } catch (error) {
    console.error('Falha ao encaminhar resposta humana:', safeError(error));
    await ctx.reply('Não consegui enviar a mensagem. Confira o Chat ID e se o cliente já iniciou uma conversa com o bot.');
  }
});

bot.command('retomar', async (ctx) => {
  if (!isAdmin(ctx)) return ctx.reply('Você não tem permissão para usar esse comando.');
  const chatId = parseResumeCommand(ctx.match);
  if (!chatId) return ctx.reply('Uso: /retomar CHAT_ID');
  const identity = businessIdentity(businessRuntime.businessId, 'telegram', chatId);
  const result = await handoffService.resume({
    identity,
    chatId,
    notification: 'O atendimento automático foi retomado. Você pode continuar por aqui ou digitar /start para iniciar um novo agendamento.',
  });
  if (result.status === 'inactive') return ctx.reply('Esse chat não está em atendimento humano ativo.');
  if (result.status === 'resumed_not_notified') {
    console.error('Falha ao avisar cliente sobre retomada:', safeError(result.error));
    return ctx.reply(`Atendimento retomado no chat ${chatId}, mas não consegui avisar o cliente.`);
  }
  await ctx.reply(`Atendimento automático retomado no chat ${chatId}.`);
});

async function reviewApproval(ctx, decision) {
  if (!config.telegramApprovalAdminIds.includes(String(ctx.from?.id))) {
    return ctx.reply('Você não tem permissão para usar esse comando.');
  }
  if (!humanApprovalService || !approvalRepository) {
    return ctx.reply('O fluxo de aprovação não está disponível. Confira as configurações, as migrações e o adaptador de agenda.');
  }
  const approvalId = String(ctx.match || '').trim().split(/\s+/)[0];
  if (!approvalId) return ctx.reply(`Uso: /${decision === 'approve' ? 'aprovar' : 'rejeitar'} APPROVAL_ID`);

  try {
    const record = await approvalRepository.get(approvalId);
    if (!record || record.businessId !== businessRuntime.businessId) {
      return ctx.reply('Solicitação de aprovação não encontrada.');
    }
    if (record.channel !== 'telegram') {
      return ctx.reply('Esta solicitação pertence a outro canal e não pode ser revisada por este bot Telegram.');
    }

    const result = await humanApprovalService.review({
      approvalId,
      approverId: ctx.from.id,
      decision,
    });
    const identity = businessIdentity(record.businessId, record.channel, record.externalId);

    if (result.status === 'approved') {
      await clearSession(identity);
      const booking = result.result;
      const start = DateTime.fromISO(booking.start, { zone: businessRuntime.timezone });
      const customerMessage = start.isValid
        ? `Agendamento confirmado pela equipe!\n\n${booking.serviceName}\n${formatDate(start, businessRuntime)} às ${formatTime(start)}\n\nAté lá!`
        : 'Agendamento confirmado pela equipe. Até lá!';
      try {
        await bot.api.sendMessage(record.externalId, customerMessage);
        return ctx.reply(`Agendamento ${approvalId} aprovado e cliente avisado.`);
      } catch (error) {
        console.error('Agendamento aprovado, mas falhou o aviso ao cliente:', safeError(error));
        return ctx.reply(`Agendamento ${approvalId} aprovado, mas não consegui avisar o cliente.`);
      }
    }
    if (result.status === 'rejected' || result.status === 'stale') {
      await clearSession(identity);
      const message = result.status === 'rejected'
        ? 'A equipe não confirmou este agendamento. Digite /start para escolher outro horário.'
        : 'A configuração da agenda mudou e a solicitação expirou. Digite /start para consultar novamente.';
      try {
        await bot.api.sendMessage(record.externalId, message);
        return ctx.reply(result.status === 'rejected' ? 'Solicitação rejeitada; cliente avisado.' : 'Solicitação expirada; cliente avisado.');
      } catch (error) {
        console.error('Falha ao avisar cliente sobre resultado da aprovação:', safeError(error));
        return ctx.reply('Decisão registrada, mas não consegui avisar o cliente.');
      }
    }
    if (result.status === 'execution_failed') {
      return ctx.reply('A reserva não foi criada e o erro foi classificado como seguro para nova tentativa. A solicitação continua pendente.');
    }
    if (result.status === 'execution_uncertain' || result.status === 'completion_failed') {
      try {
        await bot.api.sendMessage(record.externalId, 'A equipe está verificando o resultado do agendamento. Não envie outra solicitação; avisaremos você assim que confirmarmos.');
      } catch (error) {
        console.error('Falha ao avisar cliente sobre reconciliação manual:', safeError(error));
      }
      return ctx.reply('Resultado externo incerto. A solicitação ficou bloqueada para evitar duplicidade; confira Google Calendar e Supabase antes de qualquer reconciliação.');
    }
    if (result.status === 'unauthorized') return ctx.reply('Você não tem permissão para usar esse comando.');
    return ctx.reply('Essa solicitação não está mais pendente e não foi executada novamente.');
  } catch (error) {
    console.error('Falha ao revisar aprovação humana:', safeError(error));
    return ctx.reply('Não consegui revisar a solicitação. Ela não deve ser reenviada até conferirmos seu estado.');
  }
}

bot.command('aprovar', (ctx) => reviewApproval(ctx, 'approve'));
bot.command('rejeitar', (ctx) => reviewApproval(ctx, 'reject'));

async function blockIfHandoff(ctx) {
  const session = await getSession(identityFor(ctx));
  if (!activeHandoff(session)) return false;
  await ctx.answerCallbackQuery({ text: 'Este atendimento está com uma pessoa da equipe.' });
  return true;
}

bot.callbackQuery(/^service:(.+)$/, async (ctx) => {
  if (await blockIfHandoff(ctx)) return;
  const service = businessRuntime.findServiceById(ctx.match[1]);
  if (!service) return ctx.answerCallbackQuery({ text: 'Serviço não encontrado.' });
  await saveSession(identityFor(ctx), { step: 'date', serviceId: service.id, customerName: [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(' ') });
  await ctx.answerCallbackQuery();
  await ctx.editMessageText(`Você escolheu *${service.name}* (${service.duration} min).\n\nPara qual dia?`, { parse_mode: 'Markdown', reply_markup: dateKeyboard() });
});

async function showSlots(ctx, date) {
  const session = await getSession(identityFor(ctx));
  if (activeHandoff(session)) return ctx.reply('Seu atendimento está com uma pessoa da equipe. Ela responderá por aqui assim que possível.');
  const service = businessRuntime.findServiceById(session.serviceId);
  if (!service) return welcome(ctx);
  if (!date || !date.isValid) return ctx.reply('Não entendi essa data. Use DD/MM ou os botões abaixo.', { reply_markup: dateKeyboard() });
  const dateError = bookingService.validateBookingDate(date);
  if (dateError) return ctx.reply(dateError);
  const { slots } = await bookingService.getAvailableSlots({ serviceId: service.id, date });
  if (!slots.length) return ctx.reply(`Não encontrei horários livres para ${formatDate(date, businessRuntime)}. Tente outra data.`);
  session.step = 'slot'; session.date = date.toISODate(); await saveSession(identityFor(ctx), session);
  const keyboard = new InlineKeyboard();
  for (let i = 0; i < slots.length; i += 2) {
    keyboard.row(...slots.slice(i, i + 2).map((slot) => InlineKeyboard.text(formatTime(slot), `slot:${slot.toISO()}`)));
  }
  await ctx.reply(`Horários disponíveis para *${formatDate(date, businessRuntime)}*:\n\nEscolha um horário:`, { parse_mode: 'Markdown', reply_markup: keyboard });
}

bot.callbackQuery(/^date:(.+)$/, async (ctx) => {
  if (await blockIfHandoff(ctx)) return;
  await ctx.answerCallbackQuery();
  try { await showSlots(ctx, parseDate(ctx.match[1], businessRuntime)); } catch (error) { console.error(safeError(error)); await ctx.reply('Não consegui consultar a agenda agora. Tente novamente em instantes.'); }
});

bot.callbackQuery(/^slot:(.+)$/, async (ctx) => {
  if (await blockIfHandoff(ctx)) return;
  const session = await getSession(identityFor(ctx));
  const service = businessRuntime.findServiceById(session.serviceId);
  const start = DateTime.fromISO(ctx.match[1], { zone: businessRuntime.timezone });
  if (!service || !start.isValid) return welcome(ctx);
  // Cada resumo apresentado ganha uma chave; repetições da mesma confirmação a reutilizam.
  session.step = 'confirm'; session.start = start.toISO(); session.confirmationKey = randomUUID();
  // Uma proposta nova substitui um pedido de cancelamento: "sim" passa a valer para ela.
  session.pendingCancellation = null;
  await saveSession(identityFor(ctx), session);
  const keyboard = confirmationKeyboard(session.confirmationKey);
  await ctx.answerCallbackQuery();
  await ctx.reply(`Confira seu agendamento:\n\n*${service.name}*\n${formatDate(start, businessRuntime)}\n${formatTime(start)} às ${formatTime(start.plus({ minutes: service.duration }))}\nValor: ${businessRuntime.formatCurrency(service.price)}`, { parse_mode: 'Markdown', reply_markup: keyboard });
});

bot.callbackQuery('confirm:no', async (ctx) => {
  if (await blockIfHandoff(ctx)) return;
  await ctx.answerCallbackQuery();
  const session = await getSession(identityFor(ctx));
  await showSlots(ctx, DateTime.fromISO(session.date, { zone: businessRuntime.timezone }));
});

bot.callbackQuery(CONFIRM_CALLBACK_PATTERN, async (ctx) => {
  if (await blockIfHandoff(ctx)) return;
  const identity = identityFor(ctx);
  const session = await getSession(identity);
  if (session.pendingApprovalId) {
    await ctx.answerCallbackQuery({ text: 'Este agendamento já aguarda análise.' });
    return ctx.reply('Seu agendamento já foi encaminhado para a equipe. Você pode cancelá-lo com /cancelar.');
  }
  // Um botão de um resumo antigo não confirma a proposta atual.
  if (!isCurrentProposal(session, ctx.match[1])) {
    await ctx.answerCallbackQuery({ text: 'Este resumo não vale mais.' });
    return ctx.reply('Esse resumo não vale mais. Escolha o horário de novo ou continue pela conversa.');
  }
  try {
    const result = await proposalConfirmation.confirm({ identity, session, customerName: ctx.from.first_name });
    await ctx.answerCallbackQuery(result.callbackText ? { text: result.callbackText } : undefined);
    if (result.reply) await ctx.reply(result.reply);
  } catch (error) {
    console.error('Falha ao confirmar ou solicitar aprovação:', safeError(error));
    await ctx.answerCallbackQuery({ text: 'Não foi possível confirmar agora.' });
    await ctx.reply('Tive um problema ao gravar o agendamento ou solicitar a aprovação. Ele não deve ser considerado confirmado.');
  }
});

bot.on('message:text', async (ctx) => {
  const text = ctx.message.text.trim();
  // Comandos não tratados acima não devem cair no fluxo de conversa da IA.
  if (text.startsWith('/')) return;
  // Demonstração: até DEMO_MESSAGE_LIMIT mensagens por pessoa por dia; depois, o contato (sem chamar a IA).
  if (!demoLimit.allow(`telegram:${ctx.from?.id}`, ctx.from?.id)) return ctx.reply(demoLimit.message);
  const identity = identityFor(ctx);
  const session = await getSession(identity);
  if (activeHandoff(session)) {
    const customerName = [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(' ') || 'Cliente';
    if (adminListConfigured()) {
      try {
        await notifyAdmins(`💬 Mensagem durante atendimento humano\nCliente: ${customerName}\nChat ID: ${ctx.chat.id}\nMensagem: ${text}\n\nResponder: /responder ${ctx.chat.id} sua mensagem`);
      } catch (error) {
        console.error('Falha ao notificar equipe sobre mensagem do cliente:', safeError(error));
      }
    }
    return; // Não executar IA nem fluxo guiado durante o handoff.
  }
  if (session.pendingApprovalId) {
    return ctx.reply('Seu agendamento está aguardando a equipe. Para cancelar enquanto ainda não foi analisado, use /cancelar.');
  }
  // "Sim"/"não" a um pedido de cancelamento é decidido aqui, como o botão; não passa pela IA.
  try {
    const answer = await cancellation.answerPending({ identity, text, session });
    if (answer) return ctx.reply(answer);
  } catch (error) {
    console.error('Falha ao cancelar agendamento:', safeError(error));
    return ctx.reply('Não consegui cancelar agora. Confira em /meusagendamentos em instantes.');
  }
  // "Sim, confirmo" a uma proposta pendente também é decidido aqui, como o botão "Confirmar".
  try {
    const answer = await proposalConfirmation.answerTyped({ identity, text, session, customerName: [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(' ') });
    if (answer) return ctx.reply(answer);
  } catch (error) {
    console.error('Falha ao confirmar ou solicitar aprovação:', safeError(error));
    return ctx.reply('Tive um problema ao gravar o agendamento ou solicitar a aprovação. Ele não deve ser considerado confirmado; confira em /meusagendamentos em instantes.');
  }
  if (config.openaiApiKey) {
    try {
      const effects = {};
      const reply = await answerWithAI({
        identity,
        text,
        customerName: [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(' '),
        session,
        businessRuntime,
        humanApprovalService,
        effects,
      });
      // Pedido de cancelamento preparado pela IA: a resposta já leva [Sim, cancelar] [Manter].
      // Proposta de agendamento: o cliente pode tocar no botão ou responder por texto.
      const proposal = pendingProposal(await getSession(identity));
      const markup = effects.cancelPrompt
        ? cancelConfirmKeyboard(effects.cancelPrompt.eventId)
        : proposal ? confirmationKeyboard(proposal.confirmationKey) : null;
      await ctx.reply(reply, markup ? { reply_markup: markup } : undefined);
      if (effects.showCancelOptions) await showMyBookings(ctx);
      return;
    } catch (error) {
      console.error('OpenAI error:', { status: error?.status, code: error?.code, type: error?.type });
      await ctx.reply('Tive uma instabilidade momentânea. Vou continuar pelo fluxo guiado.');
    }
  }
  if (session.step === 'service') {
    const service = businessRuntime.findService(text);
    if (service) {
      await saveSession(identity, { ...session, step: 'date', serviceId: service.id, customerName: ctx.from.first_name });
      return ctx.reply(`Você escolheu ${service.name} (${service.duration} min). Para qual dia?`, { reply_markup: dateKeyboard() });
    }
    return welcome(ctx);
  }
  if (session.step === 'date') {
    const date = parseDate(text, businessRuntime);
    if (!date) return ctx.reply('Digite uma data como 25/10 ou use os botões abaixo.', { reply_markup: dateKeyboard() });
    try { return await showSlots(ctx, date); } catch (error) { console.error(safeError(error)); return ctx.reply('Não consegui consultar a agenda agora. Tente novamente em instantes.'); }
  }
  await ctx.reply('Use /start para iniciar um novo agendamento, /humano para falar com a equipe ou /cancelar para sair.');
});

bot.catch((error) => { console.error('Bot error:', safeError(error)); officeError(); });

if (process.env.POLLING === 'true') {
  bot.start({ onStart: () => console.log(`${businessRuntime.business.displayName} bot iniciado em modo polling.`) });
} else {
  const port = Number(process.env.PORT || 3000);
  const webhookPath = '/telegram/webhook';
  // Falha fechada: sem segredo real, qualquer um poderia forjar atualizações.
  const webhookSecret = validateWebhookSecret(process.env.TELEGRAM_WEBHOOK_SECRET);
  const handleUpdate = createTelegramWebhookHandler(bot, { secret: webhookSecret });
  // Instagram pela vitrine (livro 11.56): mesma IA e mesmas regras; sem VITRINE_AGENT_SECRET, recusa tudo.
  const vitrineSecret = process.env.VITRINE_AGENT_SECRET && process.env.VITRINE_AGENT_SECRET.length >= 24 ? process.env.VITRINE_AGENT_SECRET : null;
  if (!vitrineSecret) console.warn('VITRINE_AGENT_SECRET ausente ou curto (24+ caracteres): a porta do Instagram recusa as mensagens.');
  const handleInstagram = createInstagramChannelHandler({
    secret: vitrineSecret,
    limit: demoLimit,
    respond: createInstagramResponder({
      runtime: businessRuntime,
      sessions: { getSession, saveSession, clearSession },
      bookingService,
      cancellation,
      proposalConfirmation,
      customerTagFor,
      aiEnabled: Boolean(config.openaiApiKey),
      answer: ({ identity, text, customerName, session, effects }) => answerWithAI({ identity, text, customerName, session, businessRuntime, humanApprovalService, effects }),
    }),
  });
  const server = createServer(async (req, res) => {
    if (req.method === 'POST' && req.url === INSTAGRAM_PATH) return handleInstagram(req, res);
    if (req.method === 'GET' && req.url === '/') {
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
      return res.end('Barbearia chatbot online');
    }
    if (req.method === 'POST' && req.url === webhookPath) {
      return handleUpdate(req, res);
    }
    res.writeHead(404); return res.end('not found');
  });
  server.listen(port, '0.0.0.0', async () => {
    console.log(`${businessRuntime.business.displayName} bot ouvindo na porta ${port} em modo webhook.`);
    const baseUrl = process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL;
    if (baseUrl) {
      try {
        await bot.api.setWebhook(`${baseUrl}${webhookPath}`, { secret_token: webhookSecret });
        console.log(`Webhook registrado em ${baseUrl}${webhookPath}`);
      } catch (error) { console.error('Falha ao registrar webhook:', safeError(error)); }
    } else {
      console.warn('PUBLIC_URL/RENDER_EXTERNAL_URL ausente; webhook não registrado.');
    }
  });
}
