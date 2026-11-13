# Plano de migração da produção para a arquitetura da branch

> **Concluído em 13/11/2026** (PR #1, `6f0d198`). A cópia de segurança ficou no schema `backup` (tabelas `*_20261113`), fora da API pública. Detalhes no livro, seção 11.52.

Objetivo: trocar o código em produção (`main`, `a0eb6f3`) pela branch `refactor/channel-aware-sessions` (PR #1) sem perder agendamentos, com um caminho de volta simples.

## O que muda

| Área | Hoje (`main`) | Depois (branch) |
|---|---|---|
| Sessões no Supabase | chave `telegram_chat_id` | chave `(business_id, channel, channel_user_id)` |
| `customers`, `appointments` | sem `business_id` | `business_id` obrigatório; sobreposição de horário checada por negócio |
| Aprovações da equipe | não existe | tabela `business_action_approvals` (desligada: `staffApprovalCapabilities` vazio) |
| Idempotência | não existe | coluna `appointments.idempotency_key` (desligada: o Apps Script não implementa) |
| Atendimento humano | não existe | `/humano`; precisa de `TELEGRAM_HANDOFF_ADMIN_IDS` |
| Agenda / Apps Script | `apps-script/Code.gs` | **o mesmo arquivo**, nada a publicar |
| Etiqueta do cliente nos eventos | HMAC de barbearia-classica + telegram + chat | **a mesma**; agendamentos já marcados continuam aparecendo |

Para o cliente, o comportamento continua igual: os agendamentos seguem sem aprovação e com a mesma agenda.

## Por que a troca precisa de uma janela curta

As migrações e o código têm que trocar juntos:
- o `main` grava sessões com `onConflict: telegram_chat_id`, que deixa de funcionar depois da migração 0001;
- a branch lê `business_id`, que só existe depois da migração.

Entre aplicar o SQL e o deploy da branch terminar (cerca de 3 minutos), as mensagens recebem "Tive um problema para responder agora". O bot ainda usa a agenda "Teste Agendamento", então o horário da noite basta.

## Passo a passo

### 0. Preparação (feito em 13/11)
- `main` mesclado na branch (`8ba91fc`); PR #1 sem conflitos; 173 testes passando.

### 1. Ensaio no banco de desenvolvimento (feito em 13/11)
O dev já está no esquema da branch, então o ensaio foi feito com `supabase/checks/migration-rehearsal.sql`: dentro de uma transação, recria o esquema do `main` com dados de exemplo, aplica as três migrações, grava no formato da branch e roda a verificação. No fim, um erro proposital desfaz tudo. **Resultado: 17 de 17 OK**; sessões, cliente e agendamentos de exemplo receberam `business_id`; o dev ficou intacto.

### 2. Cópia de segurança da produção (`barbearia-chatbot-prod`)
O plano gratuito não tem restauração por data. Antes da migração, rodar no SQL Editor:
```sql
create schema if not exists backup;
create table backup.conversation_sessions_20261113 as select * from public.conversation_sessions;
create table backup.customers_20261113 as select * from public.customers;
create table backup.appointments_20261113 as select * from public.appointments;
```
A agenda do Google continua sendo a fonte da verdade dos agendamentos.

### 3. Variáveis no Render (antes do merge; "Save only", sem deploy)
- `GOOGLE_APPS_SCRIPT_IDEMPOTENCY_ENABLED=false`
- `TELEGRAM_HANDOFF_ADMIN_IDS=<seu ID numérico do Telegram>`: opcional; sem ele, o `/humano` responde que o atendimento humano ainda não está configurado.
- `TELEGRAM_APPROVAL_ADMIN_IDS`: deixar vazio.
- `BUSINESS_CONFIG_PATH`: deixar vazio (o padrão é `businesses/barbearia-classica.v1.json`).
- **Não mexer** em `CUSTOMER_TAG_SECRET`.

### 4. Janela de troca (feita pela pessoa usuária)
1. Rodar no banco de produção: `business-scope-preflight.sql` e conferir que só existem dados da barbearia.
2. Aplicar as migrações `202610240001`, `0002` e `0003`.
3. Rodar `migrations-postflight.sql`: tudo `ok = true`.
4. Marcar o PR #1 como pronto e fazer o merge. O Render publica sozinho.
5. Nos logs, esperar "Webhook registrado" e "Your service is live".

### 5. Teste no Telegram (Claude, logo depois)
1. "quais meus agendamentos?": lista os agendamentos antigos, o que prova que a etiqueta continua compatível.
2. "corte na sexta que vem" deve virar a próxima sexta; "sexta da semana que vem" deve fazer o bot perguntar a data.
3. Marcar pelo botão e conferir o evento na agenda e a linha em `appointments` com `business_id`.
4. Marcar com "sim" digitado e depois cancelar pelo botão "Cancelar" e "Sim, cancelar".
5. `/cancelar` e uma mensagem depois de um novo deploy manual, para confirmar que a sessão sobrevive.
6. `/humano`, se o ID de administrador estiver configurado.

### 6. Volta atrás (se o passo 5 falhar)
O banco não precisa ser desfeito:
1. No Render, apagar o valor de `SUPABASE_URL` (Save only). O `main` então guarda sessões em arquivo e não registra agendamentos no banco; a agenda continua funcionando.
2. Reverter o merge do PR #1 no GitHub (botão "Revert" no PR e merge do PR de reversão). O Render publica o `main` antigo.
3. Depois, com calma, decidir entre corrigir a branch ou desfazer a migração usando as tabelas `backup.*_20261113`.

### 7. Depois de estável
- Apagar as tabelas `backup.*_20261113` após uma semana sem problemas: `supabase/checks/drop-backup-20261113.sql`.
- Atualizar o livro e o prompt de continuidade; fechar a seção "branch vs. main" (os PRs de correção passam a ir só para o `main`).
