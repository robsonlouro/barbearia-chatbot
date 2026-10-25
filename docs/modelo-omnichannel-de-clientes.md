# Modelo omnichannel de clientes

**Estado:** decisão arquitetural aprovada para desenho; ainda não implementada nem migrada.

**Objetivo:** permitir que a mesma pessoa seja reconhecida em Telegram, Instagram, WhatsApp e chat web sem transformar o identificador de um canal em identidade universal.

## Separar três conceitos

### Cliente

É o cadastro interno do negócio. Representa a pessoa como conhecida por aquele negócio e pode conter:

- `customer_id` interno, UUID;
- nome informado pelo cliente;
- e-mail;
- telefone;
- timestamps e estado do cadastro.

O cliente é sempre escopado por `business_id`. Não haverá um cadastro global compartilhado automaticamente entre empresas.

### Identidade externa do canal

É a relação entre o cliente interno e uma conta de canal:

```text
business_id + channel + channel_account_id + external_user_id
```

Exemplos:

```text
barbearia-classica + telegram + telegram-primary + 123456
barbearia-classica + instagram + page-789 + ig-user-abc
barbearia-classica + whatsapp + phone-number-id-1 + wa-user-5551999999999
```

Essa combinação deve ser única. O mesmo `external_user_id` em canais diferentes não deve ser considerado a mesma pessoa automaticamente.

`channel_account_id` é necessário porque um mesmo canal pode ter várias contas, páginas, números ou widgets pertencentes a negócios diferentes.

### Conversa

É uma interação dentro de um canal. A chave lógica mínima é:

```text
business_id + channel + channel_account_id + external_user_id + conversation_id
```

A conversa pode ter estado próprio, histórico e ações pendentes. Ela não substitui o cadastro do cliente.

## Relacionamento proposto

```text
businesses
  1 ─── N customers
              1 ─── N customer_identities
              1 ─── N appointments

customer_identities
  N ─── 1 conversations
```

As tabelas podem permanecer compatíveis com a instalação atual durante uma migração incremental, mas os novos contratos internos não devem receber `telegram_chat_id` como identidade universal.

## Regras de segurança e qualidade dos dados

1. Toda consulta de cliente, identidade, conversa, agendamento e ação pendente deve receber `business_id` explicitamente.
2. Toda identidade externa deve incluir canal e conta do canal.
3. O sistema não deve unir automaticamente identidades de canais diferentes apenas porque nome, e-mail ou telefone parecem iguais.
4. A associação entre identidades pode ocorrer por verificação de telefone/e-mail, login no chat web ou ação administrativa explícita.
5. E-mail deve ser normalizado para minúsculas e validado como formato, sem afirmar que foi verificado.
6. Telefone deve ser normalizado para formato internacional, preferencialmente E.164, sem afirmar que foi verificado.
7. O cadastro mínimo pode começar com nome, e-mail e telefone; o canal deve coletar somente os campos necessários para o objetivo atual.
8. Segredos, tokens e credenciais de canal não pertencem ao cadastro do cliente nem ao envelope da mensagem.
9. Logs não devem registrar e-mail, telefone ou payloads completos sem necessidade operacional.
10. Exclusão, correção e exportação de dados deverão ser projetadas antes de transformar o cadastro em recurso de produção multi-canal.

## Primeiro fluxo de cadastro

No Telegram, o primeiro contato deve:

1. identificar automaticamente `channel=telegram` e `external_user_id=ctx.from.id`;
2. resolver `channel_account_id` a partir da conta do bot, e não de um valor digitado pelo usuário;
3. solicitar nome, e-mail e telefone;
4. validar e normalizar os campos no backend;
5. criar ou atualizar o cliente somente dentro do `business_id` resolvido;
6. associar a identidade Telegram ao cliente;
7. continuar para o fluxo de agendamento.

Esse comportamento será implementado depois que o contrato de roteamento de conta de canal estiver ligado ao handler. Não deve ser criado um cadastro paralelo específico para Telegram.

## Migração proposta, ainda não aplicada

A evolução do modelo existente deverá ser aditiva e ocorrer em etapas:

1. criar `customers` com `business_id` e campos de contato sem eliminar imediatamente colunas legadas;
2. criar `customer_identities` com a chave composta de negócio, canal, conta e usuário externo;
3. backfill explícito dos registros Telegram existentes para `customer_identities`;
4. validar duplicidades e registros sem dono antes de alterar constraints;
5. adaptar sessões e agendamentos para referenciar o cliente interno;
6. manter campos legados somente durante a janela de compatibilidade;
7. remover dependências de `telegram_chat_id` depois de validar o fluxo real.

Nenhuma etapa desta migração deve ser aplicada no banco atual sem backup, preflight, ambiente de desenvolvimento e autorização explícita.
