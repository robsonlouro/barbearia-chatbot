# Construindo uma plataforma de agentes de atendimento

> **Manuscrito técnico em andamento**
>
> Este livro acompanha a evolução do chatbot da barbearia para uma plataforma de atendimento configurável por negócio. O objetivo é explicar as decisões e o código em etapas, partindo dos fundamentos e registrando exemplos, validações e trade-offs. O público-alvo tem formação em desenvolvimento de sistemas e familiaridade com tecnologia e dados, mas quer retomar a prática de desenvolvimento com explicações claras.
>
> Este documento é uma síntese técnica da conversa e das decisões tomadas, não uma transcrição literal. Os capítulos serão ampliados ao longo do desenvolvimento.

**Estado:** proposta arquitetural em revisão; nenhuma mudança de código decorrente desta proposta foi iniciada.  
**Data de abertura:** 24 de outubro de 2026.

## Sumário provisório

1. [O problema e a direção do produto](#1-o-problema-e-a-direção-do-produto)
2. [Como o bot atual está organizado](#2-como-o-bot-atual-está-organizado)
3. [Uma plataforma configurável por negócio](#3-uma-plataforma-configurável-por-negócio)
4. [O papel da IA, dos dados e das validações](#4-o-papel-da-ia-dos-dados-e-das-validações)
5. [Capacidades e adaptadores](#5-capacidades-e-adaptadores)
6. [Confirmação e execução segura](#6-confirmação-e-execução-segura)
7. [Isolamento entre negócios](#7-isolamento-entre-negócios)
8. [Exemplo: pizzaria e barbearia](#8-exemplo-pizzaria-e-barbearia)
9. [Evoluir o bot ou reescrever](#9-evoluir-o-bot-ou-reescrever)
10. [Decisões pendentes e diário de desenvolvimento](#10-decisões-pendentes-e-diário-de-desenvolvimento)

## 1. O problema e a direção do produto

O projeto começou como um assistente de agendamento para uma barbearia via Telegram. A direção em avaliação é mais ampla: uma plataforma em que um motor de conversa orientado por IA possa atender diferentes negócios. Cada negócio define seu próprio comportamento, catálogo, políticas e objetivos sem criar uma cópia do motor.

Os canais previstos inicialmente são Telegram e Instagram. A arquitetura deve permitir adicionar um chat web no site de um cliente caso essa necessidade apareça. A conversa deve ser natural e flexível; regras comerciais e ações externas, porém, precisam continuar verificáveis pelo sistema.

A pergunta central de arquitetura é: **como permitir que cada negócio configure sua experiência sem transformar as instruções da IA em código executável nem misturar dados entre clientes?**

## 2. Como o bot atual está organizado

A branch `refactor/channel-aware-sessions` já contém separações que podem ser aproveitadas:

- `src/index.js` registra handlers do Telegram, comandos, callbacks e integração com o servidor HTTP.
- `src/ai.js` monta o prompt, chama o modelo e executa ferramentas de conversa.
- `src/services.js` define o catálogo de serviços da barbearia.
- `src/booking.js` contém operações e validações de agendamento.
- `src/store.js` lê e grava sessões em arquivo local ou Supabase.
- `src/identity.js` representa a identidade como canal e identificador externo.
- `supabase/schema.sql` define sessões e dados de agendamento.

Essa estrutura já separa identidade de canal e parte da lógica de agendamento. Ainda assim, o comportamento é específico da barbearia: o prompt, o catálogo, as políticas e o formato das ferramentas estão definidos no código. A identidade de sessão também ainda não contém o negócio. A agenda e os registros continuam ligados ao Google Calendar e ao Telegram em alguns pontos.

Portanto, temos componentes úteis para uma evolução incremental, mas ainda não temos uma plataforma multinegócio.

## 3. Uma plataforma configurável por negócio

A proposta é separar cinco responsabilidades:

1. **Configuração do negócio:** instruções de atendimento, catálogo, políticas e objetivos.
2. **Motor de conversa:** interpreta a mensagem e escolhe a próxima pergunta ou capacidade.
3. **Capacidades:** operações limitadas e tipadas, como consultar disponibilidade ou preparar um pedido.
4. **Adaptadores:** conectam o motor aos canais e aos serviços externos.
5. **Execução segura:** valida entradas, confirmações, permissões e efeitos externos.

O caminho de uma mensagem fica conceitualmente assim:

`Canal → adaptador → motor de conversa → capacidade → adaptador do serviço`

O motor não deve depender de Telegram, Instagram ou de um provedor específico de agenda. Ele trabalha com eventos normalizados e capacidades com contratos próprios.

### Um esboço de configuração

A primeira opção a avaliar é manter um arquivo declarativo por negócio e versão, validado por um schema:

```yaml
id: barbearia-centro
version: 3
locale: pt-BR
timezone: America/Sao_Paulo

assistant:
  persona: atendente cordial e direto
  instructions:
    - Ajude a pessoa a escolher um serviço e horário.
    - Pergunte apenas o que estiver faltando para avançar.

catalog:
  services:
    - id: corte
      name: Corte masculino
      duration_minutes: 45
      price: 40

flow:
  goal: agendar
  collect: [service, date, time]
  capabilities:
    - availability.check
    - appointment.prepare
    - appointment.confirm
```

Arquivos versionados são fáceis de revisar, comparar e reverter. Registros em banco facilitam uma futura interface de edição. Uma possibilidade é começar com arquivos e manter o formato independente do armazenamento para que a origem da configuração possa mudar depois.

A configuração deve ser validada antes de ser publicada. Uma configuração ativa deve ser uma versão imutável, identificada e associada às conversas que a utilizam.

## 4. O papel da IA, dos dados e das validações

A IA deve conduzir o diálogo, entender respostas variadas e decidir o que perguntar em seguida. O fluxo descreve objetivos e informações necessárias, não uma lista rígida de falas. Se uma pessoa disser “corte amanhã depois das cinco”, o motor pode identificar serviço e preferência de horário de uma só vez.

As responsabilidades ficam divididas assim:

| Categoria | Exemplos | Representação |
|---|---|---|
| Orientação de conversa | Tom, linguagem, como esclarecer dúvidas | Instruções do negócio |
| Dados comerciais | Serviços, preços, horários, regras de entrega | Dados estruturados validados |
| Progresso da conversa | Serviço pretendido, data, resumo pendente | Estado estruturado da sessão |
| Invariantes | Disponibilidade real, preço vigente, confirmação antes de gravar | Validação no executor da capacidade |

Um prompt pode instruir a IA a não marcar um horário ocupado, mas o executor ainda precisa consultar a disponibilidade antes de criar o agendamento. A IA orienta; o sistema impõe as regras.

## 5. Capacidades e adaptadores

Capacidades são operações reutilizáveis expostas por contratos de entrada e saída. Exemplos em avaliação:

- `availability.check`
- `order.prepare`
- `appointment.prepare`
- `appointment.confirm`
- `human_handoff.request`

A capacidade não precisa expor ao motor o fornecedor usado. Por exemplo, `availability.check` pode chamar Google Calendar hoje e outro sistema amanhã. O contrato da capacidade continua representando disponibilidade, não detalhes do fornecedor.

Os adaptadores de canal normalizam mensagens, identificadores e respostas. Telegram e Instagram seriam os primeiros. Um adaptador web poderia ser acrescentado sem ensinar ao motor outro fluxo de negócio.

## 6. Confirmação e execução segura

A conversa deve separar **preparar** de **executar**:

1. A IA reúne informações e solicita a preparação da ação.
2. O sistema valida os dados e cria um resumo fiel ao que será feito.
3. A pessoa confirma aquela ação.
4. O executor valida novamente as condições e executa a operação uma única vez.

Uma frase produzida pela própria IA não é confirmação. A confirmação deve vir da mensagem real recebida e estar associada à ação pendente correta. Conforme a política do negócio, uma pessoa da equipe também pode precisar aprovar antes de concluir uma ação.

## 7. Isolamento entre negócios

A identidade proposta para uma conversa inclui:

`business_id + channel + external_user_id`

O mesmo escopo deve acompanhar sessões, configurações, ações pendentes, agendamentos e registros operacionais. A separação precisa ser aplicada na camada de dados e serviços; não basta instruir a IA a não misturar clientes.

Uma alteração deve ser publicada para um negócio por vez, associada a uma versão. Sessões existentes podem registrar qual versão iniciaram e continuar com ela ou migrar segundo uma política explícita.

## 8. Exemplo: pizzaria e barbearia

| Aspecto | Pizzaria | Barbearia |
|---|---|---|
| Catálogo | Pizzas, tamanhos, sabores e adicionais | Serviços, duração e profissionais |
| Objetivo | Montar e confirmar um pedido | Encontrar e confirmar horário |
| Dados da conversa | Itens, quantidade, retirada ou endereço | Serviço, data, preferência de horário |
| Capacidades típicas | `menu.search`, `order.prepare`, `delivery.quote`, `order.confirm` | `service.list`, `availability.check`, `appointment.prepare`, `appointment.confirm` |
| Resumo antes da ação | Itens, observações e total | Serviço, horário e preço |

O motor e os adaptadores de canal são compartilhados. Configuração, capacidades permitidas e regras comerciais variam por negócio.

## 9. Evoluir o bot ou reescrever

**Recomendação inicial: evoluir o bot atual por etapas, sem reescrita total.**

O projeto já tem um fluxo funcional de Telegram, sessões por canal, ferramentas de IA e uma camada de agendamento. Reescrever tudo criaria risco de regressões e exigiria reconstruir comportamentos que já existem. Ao mesmo tempo, não convém perpetuar os acoplamentos atuais.

A estratégia sugerida é uma migração incremental:

1. Definir os contratos de configuração, identidade, estado e capacidades.
2. Extrair regras comerciais do prompt e do catálogo global para uma configuração de negócio validada.
3. Fazer o motor trabalhar com contexto e capacidades, preservando inicialmente o fluxo Telegram.
4. Manter o Telegram funcionando enquanto se introduz uma interface comum de canal.
5. Adicionar Instagram como segundo adaptador e validar que usa o mesmo motor.
6. Considerar o adaptador web quando houver necessidade concreta.
7. Migrar os dados e integrações em etapas, com testes de regressão.

Cada etapa deve deixar o bot em estado executável e permitir comparar o comportamento anterior e o novo. Uma reescrita completa só faria sentido se a revisão encontrar limitações fundamentais que não possam ser isoladas com essa migração.

## 10. Decisões pendentes e diário de desenvolvimento

Estas propostas ainda precisam ser revisadas antes de virarem plano de implementação:

- Formato e armazenamento inicial das configurações.
- Modelo de versão e publicação por negócio.
- Contrato de capacidades e formato de resultados.
- Estratégia de confirmação humana e política de ações pendentes.
- Modelo de identidade e persistência com `business_id`.
- Abstração do provedor de IA e dos serviços externos.
- Ordem de migração do Telegram e introdução do Instagram.

### Como este livro será atualizado

A cada etapa de desenvolvimento, o manuscrito deve explicar:

- o problema e as alternativas consideradas;
- a decisão e o motivo;
- os arquivos e trechos de código relevantes;
- como executar e validar a mudança;
- limitações conhecidas e próximos passos.

As decisões serão marcadas como **proposta**, **aprovada** ou **implementada** para distinguir arquitetura em discussão de comportamento já existente no código.
