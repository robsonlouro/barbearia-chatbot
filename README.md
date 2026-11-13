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

Em modo webhook (`POLLING=false`, padrão no Render), `TELEGRAM_WEBHOOK_SECRET` é obrigatório: pelo menos 24 caracteres entre letras, números, `_` e `-`. Sem ele, ou com o valor de exemplo, o bot não inicia, porque comandos administrativos confiam no remetente informado pela atualização. Gere um valor com `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`. Atualizações repetidas pelo Telegram são ignoradas pelo `update_id` dentro do mesmo processo.

## Meus agendamentos e cancelamento

O cliente consulta os agendamentos futuros com `/meusagendamentos` ou perguntando na conversa. A agenda do Google é a fonte da verdade: cada evento recebe uma etiqueta oculta nas propriedades privadas (HMAC de negócio + canal + contato com a chave `CUSTOMER_TAG_SECRET`); o ID do Telegram não é gravado no evento.

Configure `CUSTOMER_TAG_SECRET` (24+ caracteres) **antes** de usar e não altere depois: eventos marcados com outra chave deixam de aparecer para o cliente, embora continuem na agenda.

Cada agendamento listado tem um botão "Cancelar", que exige um segundo toque em "Sim, cancelar". Na conversa, a IA prepara o cancelamento e o bot só cancela depois de um "sim" explícito da pessoa. A agenda só apaga o evento se a etiqueta for do mesmo cliente e se o horário ainda não começou. `/cancelar` interrompe o agendamento em andamento e mostra os horários já marcados.

## Atendimento humano no Telegram

Configure `TELEGRAM_HANDOFF_ADMIN_IDS` com os IDs numéricos dos atendentes autorizados, separados por vírgula. Sem essa variável, o `/humano` responde que o atendimento humano ainda não está configurado. O atendente precisa iniciar uma conversa privada com o bot antes de receber notificações.

- Cliente: envie `/humano` para pausar as respostas automáticas e pedir atendimento humano.
- Atendente: o bot envia uma notificação com o Chat ID do cliente. Responda usando `/responder CHAT_ID mensagem`.
- Atendente: use `/retomar CHAT_ID` para encerrar o handoff e liberar novamente o assistente automático.

O estado de handoff é salvo junto à sessão no Supabase ou no armazenamento local. Enquanto estiver ativo, as mensagens do cliente são encaminhadas aos atendentes configurados e não passam pela IA. Proteja os IDs administrativos como credenciais de acesso.

## Agenda pelo Google Apps Script

Para evitar Google Cloud e cartão, use `apps-script/Code.gs`: publique-o como Web App executado por você, configure `GOOGLE_APPS_SCRIPT_URL` e `GOOGLE_APPS_SCRIPT_SECRET` no Render (o mesmo valor de `APP_SECRET` no script) e deixe `GOOGLE_SERVICE_ACCOUNT_JSON` vazio. Mantenha `GOOGLE_APPS_SCRIPT_IDEMPOTENCY_ENABLED=false`: o script atual não implementa idempotência, então não habilite aprovações humanas nesse caminho. A integração direta via Service Account continua disponível como alternativa.

**Ao mudar o script ou o `APP_SECRET`:** salve, abra Implantar → Gerenciar implantações → lápis → **Versão: "Nova versão"** → Implantar. Sem trocar a versão, o Web App continua rodando o código antigo, e o bot recebe `unauthorized`. Edite a implantação existente para a URL não mudar.

## Supabase

Crie um projeto gratuito no Supabase, abra o SQL Editor, **cole o conteúdo** de `supabase/schema.sql` (não o caminho do arquivo) e execute. No Render, configure `SUPABASE_URL` com a URL do projeto e `SUPABASE_SERVICE_ROLE_KEY` com a chave secreta `service_role`. Use **Environment Variables**, não Secret Files: arquivos secretos não viram variáveis de ambiente, e o bot volta a guardar sessões em arquivo local, que se perde a cada deploy. A chave `service_role` deve ficar somente no Render. Com essas variáveis, as sessões ficam no Supabase e cada agendamento confirmado é registrado na tabela `appointments`.

Bancos criados antes da versão por negócio precisam das migrações em `supabase/migrations/`; veja `docs/plano-migracao-producao.md` e as verificações em `supabase/checks/`.

## Configuração do negócio

O negócio ativo é definido em `businesses/barbearia-classica.v1.json`. Essa configuração contém o nome, idioma, fuso, horário de funcionamento, catálogo de serviços, instruções do assistente, políticas e capacidades disponíveis. O arquivo é validado durante a inicialização.

Use `BUSINESS_CONFIG_PATH` para selecionar outro arquivo de negócio. Nesta etapa o processo carrega um único negócio; o roteamento multi-negócio por conta do canal ainda será implementado. As variáveis antigas `BUSINESS_NAME`, `TIMEZONE`, `OPENING_TIME`, `CLOSING_TIME` e `SLOT_INTERVAL_MINUTES` continuam como substituições temporárias para manter compatibilidade com implantações existentes.

## Personalização

- Serviços, duração, preço e aliases: `businesses/barbearia-classica.v1.json`
- Horário comercial e fuso: `.env`
- Sessões temporárias: `.data/sessions.json`
- Assistente e ferramentas seguras da OpenAI: `src/ai.js`

Para produção, trocar a sessão JSON por PostgreSQL/Redis, usar webhook HTTPS, idempotência e uma segunda checagem de disponibilidade imediatamente antes de inserir o evento.


## Aprovação humana de agendamentos

A aprovação é opcional e fica desligada na configuração atual. Para exigir revisão da equipe, a configuração do negócio deve incluir `appointment.confirm` em `policies.staffApprovalCapabilities`. Quando ativa, tanto o botão do fluxo guiado quanto a confirmação pela IA criam uma solicitação pendente; nenhum deles grava diretamente o agendamento.

Configure `TELEGRAM_APPROVAL_ADMIN_IDS` com IDs numéricos dos aprovadores, separados por vírgula. Eles recebem o resumo e usam `/aprovar APPROVAL_ID` ou `/rejeitar APPROVAL_ID`. O cliente pode usar `/cancelar` enquanto a solicitação ainda não foi reivindicada.

O serviço exige Supabase e a tabela `business_action_approvals`. Antes de ativar essa política em um ambiente, revise e aplique na ordem apropriada as migrações pendentes de escopo do negócio, aprovações humanas e idempotência do agendamento. Elas estão preparadas em `supabase/migrations/`; nenhuma é aplicada automaticamente.

Com Google Calendar, IDs determinísticos de eventos e upsert por chave evitam duplicidade em repetições. Se `GOOGLE_APPS_SCRIPT_URL` estiver configurado, não habilite a política até atualizar e testar o endpoint para armazenar a chave idempotente atomicamente e devolver a mesma reserva numa repetição. Só então configure `GOOGLE_APPS_SCRIPT_IDEMPOTENCY_ENABLED=true`. O bot também exige que a resposta do script devolva a chave recebida; esse eco não substitui o teste de deduplicação do endpoint.
