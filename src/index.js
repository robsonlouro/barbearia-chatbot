import { Bot, InlineKeyboard } from 'grammy';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { DateTime } from 'luxon';
import { config } from './config.js';
import { SERVICES, findService } from './services.js';
import { getSession, saveSession, clearSession } from './store.js';
import { parseDate, formatDate, formatTime } from './date.js';
import { listBusyEvents, buildSlots, createBooking, listUpcomingBookings } from './calendar.js';
import { rememberPendingCancellation, forgetPendingCancellation, cancelBookingFor, cancellationFailureText, cancelledText, answerPendingCancellation } from './cancellation.js';
import { cancelListKeyboard, cancelConfirmKeyboard, cancellationErrorMessage, CANCEL_ASK_PATTERN, CANCEL_YES_PATTERN, CANCEL_KEEP } from './cancel-buttons.js';
import { telegramCustomerTag } from './telegram-customer-tag.js';
import { answerWithAI } from './ai.js';
import { safeError } from './log-safety.js';
import { validateWebhookSecret, ignoreRepeatedUpdates, createTelegramWebhookHandler, catchHandlerErrors } from './webhook-security.js';
import { confirmationKeyboard, CONFIRM_CALLBACK_PATTERN, pendingProposal, isCurrentProposal } from './confirmation-buttons.js';

// Um segundo toque em "Confirmar" enquanto o primeiro grava não cria outro evento.
const confirmingChats = new Set();

const bot = new Bot(config.telegramToken);
// Primeiro middleware: um erro em qualquer handler vira log seguro e aviso ao cliente.
bot.use(catchHandlerErrors());
// O Telegram reenvia a atualização quando a resposta demora (instância acordando no Render).
bot.use(ignoreRepeatedUpdates());
const serviceKeyboard = () => new InlineKeyboard(SERVICES.map((s) => [InlineKeyboard.text(`${s.name} · ${s.duration} min`, `service:${s.id}`)]));
const dateKeyboard = () => new InlineKeyboard().text('Hoje', 'date:hoje').text('Amanhã', 'date:amanha');

async function welcome(ctx) {
  await clearSession(ctx.chat.id);
  await ctx.reply(`Olá! Eu sou o assistente da ${config.businessName}.\n\nQual serviço você deseja agendar?`, { reply_markup: serviceKeyboard() });
}

bot.command('start', welcome);
if (!config.customerTagSecret) {
  console.warn('CUSTOMER_TAG_SECRET ausente: agendamentos novos não serão listados em /meusagendamentos.');
}
const bookingLine = (booking) => `${booking.serviceName} — ${formatDate(booking.start)} às ${formatTime(booking.start)}`;

// Lista os agendamentos futuros com um botão de cancelar em cada um.
async function showMyBookings(ctx, { emptyText = 'Você não tem agendamentos futuros. Para marcar, digite /start.' } = {}) {
  const tag = telegramCustomerTag(ctx.chat.id);
  if (!tag) return ctx.reply('A consulta de agendamentos ainda não está disponível.');
  try {
    const bookings = await listUpcomingBookings(tag);
    if (!bookings.length) return ctx.reply(emptyText);
    const lines = bookings.map((booking) => `• ${bookingLine(booking)}`);
    const keyboard = cancelListKeyboard(bookings);
    const footer = keyboard ? ['', 'Para desmarcar, toque no horário abaixo.'] : [];
    return ctx.reply(['Seus próximos agendamentos:', '', ...lines, ...footer].join('\n'), keyboard ? { reply_markup: keyboard } : undefined);
  } catch (error) {
    console.error('Falha ao listar agendamentos do cliente:', safeError(error));
    return ctx.reply('Não consegui consultar seus agendamentos agora. Tente novamente em instantes.');
  }
}

bot.command('meusagendamentos', (ctx) => showMyBookings(ctx));
// /cancelar interrompe o agendamento em andamento; desmarcar um horário já marcado é pelos botões.
bot.command('cancelar', async (ctx) => {
  await clearSession(ctx.chat.id);
  await ctx.reply('Pronto, interrompi o agendamento em andamento.');
  return showMyBookings(ctx, { emptyText: 'Você não tem agendamentos marcados. Quando quiser, digite /start.' });
});

bot.callbackQuery(CANCEL_ASK_PATTERN, async (ctx) => {
  const tag = telegramCustomerTag(ctx.chat.id);
  try {
    // Relê a agenda: o botão pode ser de uma lista antiga.
    const booking = tag && (await listUpcomingBookings(tag)).find((item) => item.id === ctx.match[1]);
    await ctx.answerCallbackQuery();
    if (!booking) return ctx.reply(cancellationErrorMessage('not_found'));
    // Permite responder "pode cancelar" por escrito em vez de tocar no botão.
    await rememberPendingCancellation(ctx.chat.id, booking.id);
    return ctx.reply(`Cancelar este agendamento?\n\n${bookingLine(booking)}`, { reply_markup: cancelConfirmKeyboard(booking.id) });
  } catch (error) {
    console.error('Falha ao preparar cancelamento:', safeError(error));
    await ctx.answerCallbackQuery();
    return ctx.reply('Não consegui consultar seus agendamentos agora. Tente novamente em instantes.');
  }
});

bot.callbackQuery(CANCEL_KEEP, async (ctx) => {
  await forgetPendingCancellation(ctx.chat.id);
  await ctx.answerCallbackQuery({ text: 'Agendamento mantido.' });
  await ctx.editMessageText('Combinado, seu agendamento continua marcado.').catch(() => {});
});

bot.callbackQuery(CANCEL_YES_PATTERN, async (ctx) => {
  try {
    const result = await cancelBookingFor(ctx.chat.id, ctx.match[1]);
    if (result.reason === 'busy') return ctx.answerCallbackQuery({ text: cancellationFailureText('busy') });
    await ctx.answerCallbackQuery(result.ok ? { text: 'Agendamento cancelado.' } : undefined);
    if (!result.ok) return ctx.reply(cancellationFailureText(result.reason));
    const text = cancelledText(result.cancelled);
    await ctx.editMessageText(text).catch(() => ctx.reply(text));
  } catch (error) {
    console.error('Falha ao cancelar agendamento:', safeError(error));
    await ctx.answerCallbackQuery({ text: 'Não foi possível cancelar agora.' });
    return ctx.reply('Não consegui cancelar agora. Tente novamente em instantes.');
  }
});

bot.callbackQuery(/^service:(.+)$/, async (ctx) => {
  const service = SERVICES.find((item) => item.id === ctx.match[1]);
  if (!service) return ctx.answerCallbackQuery({ text: 'Serviço não encontrado.' });
  await saveSession(ctx.chat.id, { step: 'date', serviceId: service.id, customerName: [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(' ') });
  await ctx.answerCallbackQuery();
  await ctx.editMessageText(`Você escolheu *${service.name}* (${service.duration} min).\n\nPara qual dia?`, { parse_mode: 'Markdown', reply_markup: dateKeyboard() });
});

async function showSlots(ctx, date) {
  const session = await getSession(ctx.chat.id);
  const service = SERVICES.find((item) => item.id === session.serviceId);
  if (!service) return welcome(ctx);
  if (!date || !date.isValid) return ctx.reply('Não entendi essa data. Use DD/MM ou os botões abaixo.', { reply_markup: dateKeyboard() });
  if (date < DateTime.now().setZone(config.timezone).startOf('day')) return ctx.reply('Essa data já passou. Escolha outra data.');
  if (date.weekday === 7) return ctx.reply('A barbearia não abre aos domingos. Escolha outro dia.');
  const busy = await listBusyEvents(date);
  const slots = buildSlots(date, service.duration, busy);
  if (!slots.length) return ctx.reply(`Não encontrei horários livres para ${formatDate(date)}. Tente outra data.`);
  session.step = 'slot'; session.date = date.toISODate(); await saveSession(ctx.chat.id, session);
  const keyboard = new InlineKeyboard();
  for (let i = 0; i < slots.length; i += 2) {
    keyboard.row(...slots.slice(i, i + 2).map((slot) => InlineKeyboard.text(formatTime(slot), `slot:${slot.toISO()}`)));
  }
  await ctx.reply(`Horários disponíveis para *${formatDate(date)}*:\n\nEscolha um horário:`, { parse_mode: 'Markdown', reply_markup: keyboard });
}

bot.callbackQuery(/^date:(.+)$/, async (ctx) => {
  await ctx.answerCallbackQuery();
  try { await showSlots(ctx, parseDate(ctx.match[1])); } catch (error) { console.error(safeError(error)); await ctx.reply('Não consegui consultar a agenda agora. Tente novamente em instantes.'); }
});

bot.callbackQuery(/^slot:(.+)$/, async (ctx) => {
  const session = await getSession(ctx.chat.id);
  const service = SERVICES.find((item) => item.id === session.serviceId);
  const start = DateTime.fromISO(ctx.match[1], { zone: config.timezone });
  if (!service || !start.isValid) return welcome(ctx);
  // Cada resumo apresentado ganha uma chave; o botão só confirma esta proposta.
  session.step = 'confirm'; session.start = start.toISO(); session.confirmationKey = randomUUID();
  // Uma proposta nova substitui um pedido de cancelamento: "sim" passa a valer para ela.
  session.pendingCancellation = null;
  await saveSession(ctx.chat.id, session);
  const keyboard = confirmationKeyboard(session.confirmationKey);
  await ctx.answerCallbackQuery();
  await ctx.reply(`Confira seu agendamento:\n\n*${service.name}*\n${formatDate(start)}\n${formatTime(start)} às ${formatTime(start.plus({ minutes: service.duration }))}\nValor: R$ ${service.price.toFixed(2).replace('.', ',')}`, { parse_mode: 'Markdown', reply_markup: keyboard });
});

bot.callbackQuery('confirm:no', async (ctx) => {
  await ctx.answerCallbackQuery();
  const session = await getSession(ctx.chat.id);
  await showSlots(ctx, DateTime.fromISO(session.date, { zone: config.timezone }));
});

bot.callbackQuery(CONFIRM_CALLBACK_PATTERN, async (ctx) => {
  const session = await getSession(ctx.chat.id);
  // Um botão de um resumo antigo não confirma a proposta atual.
  if (!isCurrentProposal(session, ctx.match[1])) {
    await ctx.answerCallbackQuery({ text: 'Este resumo não vale mais.' });
    return ctx.reply('Esse resumo não vale mais. Escolha o horário de novo ou continue pela conversa.');
  }
  if (confirmingChats.has(ctx.chat.id)) return ctx.answerCallbackQuery({ text: 'Já estou confirmando este agendamento.' });
  const proposal = pendingProposal(session);
  const service = SERVICES.find((item) => item.id === proposal.serviceId);
  confirmingChats.add(ctx.chat.id);
  try {
    const start = DateTime.fromISO(proposal.start, { zone: config.timezone });
    if (!service || !start.isValid) {
      await ctx.answerCallbackQuery();
      return ctx.reply('Não consegui validar esse agendamento. Inicie novamente com /start.');
    }
    // Revalida a disponibilidade imediatamente antes de gravar, como no caminho por texto.
    const day = start.startOf('day');
    const stillAvailable = buildSlots(day, service.duration, await listBusyEvents(day)).some((slot) => slot.toISO() === start.toISO());
    if (!stillAvailable) {
      await ctx.answerCallbackQuery({ text: 'Esse horário acabou de ser ocupado.' });
      return showSlots(ctx, day);
    }
    await createBooking({ service, start, customerName: session.customerName || ctx.from.first_name, chatId: ctx.chat.id, customerTag: telegramCustomerTag(ctx.chat.id) });
    await clearSession(ctx.chat.id);
    await ctx.answerCallbackQuery();
    await ctx.reply(`Agendamento confirmado!\n\n${service.name}\n${formatDate(start)} às ${formatTime(start)}\n\nAté lá!`);
  } catch (error) {
    console.error(safeError(error));
    await ctx.answerCallbackQuery({ text: 'Não foi possível confirmar agora.' });
    await ctx.reply('Tive um problema ao gravar na agenda. Verifique a configuração do Google Calendar e tente novamente.');
  } finally {
    confirmingChats.delete(ctx.chat.id);
  }
});

bot.on('message:text', async (ctx) => {
  const text = ctx.message.text.trim();
  const session = await getSession(ctx.chat.id);
  // "Sim"/"não" a um pedido de cancelamento é decidido aqui, como o botão; não passa pela IA.
  try {
    const answer = await answerPendingCancellation({ chatId: ctx.chat.id, text, session });
    if (answer) return ctx.reply(answer);
  } catch (error) {
    console.error('Falha ao cancelar agendamento:', safeError(error));
    return ctx.reply('Não consegui cancelar agora. Confira em /meusagendamentos em instantes.');
  }
  if (config.openaiApiKey) {
    try {
      const effects = {};
      const reply = await answerWithAI({
        chatId: ctx.chat.id,
        text,
        customerName: [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(' '),
        session,
        effects,
      });
      // Proposta preparada pela IA: o cliente pode tocar no botão ou responder por texto.
      // Pedido de cancelamento preparado pela IA: a resposta já leva [Sim, cancelar] [Manter].
      const proposal = pendingProposal(await getSession(ctx.chat.id));
      const markup = effects.cancelPrompt
        ? cancelConfirmKeyboard(effects.cancelPrompt.eventId)
        : proposal ? confirmationKeyboard(proposal.confirmationKey) : null;
      await ctx.reply(reply, markup ? { reply_markup: markup } : undefined);
      if (effects.showCancelOptions) await showMyBookings(ctx);
      return;
    } catch (error) {
      // Erros da API da OpenAI têm status; mantenha só campos sem dados da conta.
      if (error?.status) console.error('OpenAI error:', { status: error.status, code: error?.code, type: error?.type });
      else console.error('Falha no fluxo da IA:', safeError(error));
      await ctx.reply('Tive uma instabilidade momentânea. Vou continuar pelo fluxo guiado.');
    }
  }
  if (session.step === 'service') {
    const service = findService(text);
    if (service) {
      await saveSession(ctx.chat.id, { ...session, step: 'date', serviceId: service.id, customerName: ctx.from.first_name });
      return ctx.reply(`Você escolheu ${service.name} (${service.duration} min). Para qual dia?`, { reply_markup: dateKeyboard() });
    }
    return welcome(ctx);
  }
  if (session.step === 'date') {
    const date = parseDate(text);
    if (!date) return ctx.reply('Digite uma data como 25/10 ou use os botões abaixo.', { reply_markup: dateKeyboard() });
    try { return await showSlots(ctx, date); } catch (error) { console.error(safeError(error)); return ctx.reply('Não consegui consultar a agenda agora. Tente novamente em instantes.'); }
  }
  await ctx.reply('Use /start para iniciar um novo agendamento ou /cancelar para sair.');
});

bot.catch((error) => console.error('Bot error:', safeError(error)));

if (process.env.POLLING === 'true') {
  bot.start({ onStart: () => console.log(`${config.businessName} bot iniciado em modo polling.`) });
} else {
  const port = Number(process.env.PORT || 3000);
  const webhookPath = '/telegram/webhook';
  // Falha fechada: sem segredo real, qualquer um poderia forjar atualizações.
  // Se o processo não sobe, o Render mantém a versão anterior no ar.
  const webhookSecret = validateWebhookSecret(process.env.TELEGRAM_WEBHOOK_SECRET);
  const handleUpdate = createTelegramWebhookHandler(bot, { secret: webhookSecret });
  const server = createServer(async (req, res) => {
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
    console.log(`${config.businessName} bot ouvindo na porta ${port} em modo webhook.`);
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
