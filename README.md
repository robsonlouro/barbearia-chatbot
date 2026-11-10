# Chat de agendamento da barbearia

MVP de um atendente Telegram que recebe o serviço, interpreta o dia, consulta horários ocupados e cria o agendamento no Google Calendar. Depois, o adaptador Telegram pode ser substituído por WhatsApp Cloud API.

## Fluxo

1. Cliente usa `/start` ou escreve o nome do serviço.
2. Bot identifica o serviço e sua duração no catálogo.
3. Cliente informa hoje, amanhã ou uma data `DD/MM`.
4. Bot consulta eventos existentes, calcula slots livres e mostra botões.
5. Cliente confirma e um evento é criado no Google Calendar.

## Executar

```bash
cp .env.example .env
npm install
npm start
```

Crie o bot no `@BotFather` e preencha `TELEGRAM_BOT_TOKEN`. Para ativar a conversa natural, preencha `OPENAI_API_KEY`; o modelo padrão é `gpt-4o-mini`, econômico e suficiente para extração de serviço/data/horário e uso de ferramentas. O modelo pode ser trocado por `OPENAI_MODEL` sem alterar o código.

Para evitar Google Cloud e cartão, use `apps-script/Code.gs`: publique-o como Web App executado por você, configure `GOOGLE_APPS_SCRIPT_URL` e `GOOGLE_APPS_SCRIPT_SECRET` no Render e deixe `GOOGLE_SERVICE_ACCOUNT_JSON` vazio. A integração direta via Service Account continua disponível como alternativa.

## Meus agendamentos e cancelamento

O cliente consulta os agendamentos futuros com `/meusagendamentos` ou perguntando na conversa. A agenda do Google é a fonte da verdade: cada evento recebe uma etiqueta oculta (HMAC de negócio + canal + contato com a chave `CUSTOMER_TAG_SECRET`); o ID do Telegram não é gravado no evento. Configure `CUSTOMER_TAG_SECRET` (24+ caracteres) e não altere depois.

Cada agendamento listado tem um botão "Cancelar". O cancelamento exige um segundo toque em "Sim, cancelar"; a agenda só apaga o evento se a etiqueta for do mesmo cliente e se o horário ainda não começou. Se o cliente pedir para desmarcar na conversa, a IA apenas faz o bot mostrar esses botões; ela não cancela sozinha. `/cancelar` interrompe o agendamento em andamento e mostra os horários já marcados.

Com Apps Script, publique uma **nova versão** de `apps-script/Code.gs` com as ações `listCustomerBookings` e `cancelCustomerBooking`.

## Supabase

Crie um projeto gratuito no Supabase, abra o SQL Editor e execute `supabase/schema.sql`. No Render, configure `SUPABASE_URL` com a URL do projeto e `SUPABASE_SERVICE_ROLE_KEY` com a chave secreta `service_role`. Essa chave deve ficar somente nas variáveis protegidas do Render. Com essas variáveis, as sessões passam a ser persistidas no Supabase e cada agendamento confirmado é registrado na tabela `appointments`.

## Personalização

- Serviços, duração, preço e aliases: `src/services.js`
- Horário comercial e fuso: `.env`
- Sessões temporárias: `.data/sessions.json`
- Assistente e ferramentas seguras da OpenAI: `src/ai.js`

Para produção, trocar a sessão JSON por PostgreSQL/Redis, usar webhook HTTPS, idempotência e uma segunda checagem de disponibilidade imediatamente antes de inserir o evento.
