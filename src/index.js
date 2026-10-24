import { Bot, InlineKeyboard, webhookCallback } from 'grammy';
import { createServer } from 'node:http';
import { DateTime } from 'luxon';
import { config } from './config.js';
import { defaultBusinessRuntime } from './business.js';
import { createBookingService } from './booking-service.js';
import { listBusyEvents, buildSlots, createBooking } from './calendar.js';
import { getSession, saveSession, clearSession } from './store.js';
import { parseDate, formatDate, formatTime } from './date.js';

import { answerWithAI } from './ai.js';
import { businessIdentity } from './identity.js';
import { parseReplyCommand, parseResumeCommand } from './handoff.js';
import { createHandoffService, isHandoffActive } from './handoff-service.js';

const bot = new Bot(config.telegramToken);
const businessRuntime = defaultBusinessRuntime;
const bookingService = createBookingService({
  runtime: businessRuntime,
  calendar: {
    listBusyEvents: (day, runtime) => listBusyEvents(day, runtime),
    buildSlots: (day, duration, busyEvents, runtime) => buildSlots(day, duration, busyEvents, runtime),
    createBooking: (booking, runtime) => createBooking(booking, runtime),
  },
});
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

async function welcome(ctx) {
  const identity = identityFor(ctx);
  const session = await getSession(identity);
  if (activeHandoff(session)) {
    return ctx.reply('Seu atendimento está com uma pessoa da equipe. Ela responderá por aqui assim que possível.');
  }
  await clearSession(identity);
  await ctx.reply(`Olá! Eu sou o assistente da ${businessRuntime.business.displayName}.\n\nQual serviço você deseja agendar?`, { reply_markup: serviceKeyboard() });
}

bot.command('start', welcome);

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
  await clearSession(identity);
  await ctx.reply('Agendamento cancelado. Quando quiser, digite /start.');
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
    console.error('Falha ao encaminhar resposta humana:', error);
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
    console.error('Falha ao avisar cliente sobre retomada:', result.error);
    return ctx.reply(`Atendimento retomado no chat ${chatId}, mas não consegui avisar o cliente.`);
  }
  await ctx.reply(`Atendimento automático retomado no chat ${chatId}.`);
});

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
  try { await showSlots(ctx, parseDate(ctx.match[1], businessRuntime)); } catch (error) { console.error(error); await ctx.reply('Não consegui consultar a agenda agora. Tente novamente em instantes.'); }
});

bot.callbackQuery(/^slot:(.+)$/, async (ctx) => {
  if (await blockIfHandoff(ctx)) return;
  const session = await getSession(identityFor(ctx));
  const service = businessRuntime.findServiceById(session.serviceId);
  const start = DateTime.fromISO(ctx.match[1], { zone: businessRuntime.timezone });
  if (!service || !start.isValid) return welcome(ctx);
  session.step = 'confirm'; session.start = start.toISO(); await saveSession(identityFor(ctx), session);
  const keyboard = new InlineKeyboard().text('Confirmar agendamento', 'confirm:yes').text('Escolher outro', 'confirm:no');
  await ctx.answerCallbackQuery();
  await ctx.reply(`Confira seu agendamento:\n\n*${service.name}*\n${formatDate(start, businessRuntime)}\n${formatTime(start)} às ${formatTime(start.plus({ minutes: service.duration }))}\nValor: ${businessRuntime.formatCurrency(service.price)}`, { parse_mode: 'Markdown', reply_markup: keyboard });
});

bot.callbackQuery('confirm:no', async (ctx) => {
  if (await blockIfHandoff(ctx)) return;
  await ctx.answerCallbackQuery();
  const session = await getSession(identityFor(ctx));
  await showSlots(ctx, DateTime.fromISO(session.date, { zone: businessRuntime.timezone }));
});

bot.callbackQuery('confirm:yes', async (ctx) => {
  if (await blockIfHandoff(ctx)) return;
  const session = await getSession(identityFor(ctx));
  try {
    const start = DateTime.fromISO(session.start, { zone: businessRuntime.timezone });
    const confirmed = await bookingService.confirmBooking({ serviceId: session.serviceId, start, customerName: session.customerName || ctx.from.first_name, chatId: ctx.chat.id });
    await clearSession(identityFor(ctx));
    await ctx.answerCallbackQuery();
    await ctx.reply(`Agendamento confirmado!\n\n${confirmed.service.name}\n${formatDate(confirmed.start, businessRuntime)} às ${formatTime(confirmed.start)}\n\nAté lá!`);
  } catch (error) {
    console.error(error);
    await ctx.answerCallbackQuery({ text: 'Não foi possível confirmar agora.' });
    await ctx.reply('Tive um problema ao gravar na agenda. Verifique a configuração do Google Calendar e tente novamente.');
  }
});

bot.on('message:text', async (ctx) => {
  const text = ctx.message.text.trim();
  // Comandos não tratados acima não devem cair no fluxo de conversa da IA.
  if (text.startsWith('/')) return;
  const identity = identityFor(ctx);
  const session = await getSession(identity);
  if (activeHandoff(session)) {
    const customerName = [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(' ') || 'Cliente';
    if (adminListConfigured()) {
      try {
        await notifyAdmins(`💬 Mensagem durante atendimento humano\nCliente: ${customerName}\nChat ID: ${ctx.chat.id}\nMensagem: ${text}\n\nResponder: /responder ${ctx.chat.id} sua mensagem`);
      } catch (error) {
        console.error('Falha ao notificar equipe sobre mensagem do cliente:', error);
      }
    }
    return; // Não executar IA nem fluxo guiado durante o handoff.
  }
  if (config.openaiApiKey) {
    try {
      const reply = await answerWithAI({
        identity,
        text,
        customerName: [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(' '),
        session,
        businessRuntime,
      });
      return ctx.reply(reply);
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
    try { return await showSlots(ctx, date); } catch (error) { console.error(error); return ctx.reply('Não consegui consultar a agenda agora. Tente novamente em instantes.'); }
  }
  await ctx.reply('Use /start para iniciar um novo agendamento, /humano para falar com a equipe ou /cancelar para sair.');
});

bot.catch((error) => console.error('Bot error:', error));

if (process.env.POLLING === 'true') {
  bot.start({ onStart: () => console.log(`${businessRuntime.business.displayName} bot iniciado em modo polling.`) });
} else {
  const port = Number(process.env.PORT || 3000);
  const webhookPath = '/telegram/webhook';
  const handleUpdate = webhookCallback(bot, 'http');
  const server = createServer(async (req, res) => {
    if (req.method === 'GET' && req.url === '/') {
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
      return res.end('Barbearia chatbot online');
    }
    if (req.method === 'POST' && req.url === webhookPath) {
      const expectedSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
      const receivedSecret = req.headers['x-telegram-bot-api-secret-token'];
      if (expectedSecret && receivedSecret !== expectedSecret) {
        res.writeHead(401); return res.end('unauthorized');
      }
      return handleUpdate(req, res);
    }
    res.writeHead(404); return res.end('not found');
  });
  server.listen(port, '0.0.0.0', async () => {
    console.log(`${businessRuntime.business.displayName} bot ouvindo na porta ${port} em modo webhook.`);
    const baseUrl = process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL;
    if (baseUrl) {
      try {
        await bot.api.setWebhook(`${baseUrl}${webhookPath}`, { secret_token: process.env.TELEGRAM_WEBHOOK_SECRET || undefined });
        console.log(`Webhook registrado em ${baseUrl}${webhookPath}`);
      } catch (error) { console.error('Falha ao registrar webhook:', error); }
    } else {
      console.warn('PUBLIC_URL/RENDER_EXTERNAL_URL ausente; webhook não registrado.');
    }
  });
}
