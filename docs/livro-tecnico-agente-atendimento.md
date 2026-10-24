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


## 11. Contratos técnicos iniciais da plataforma

**Estado:** baseline de projeto para orientar a primeira fatia; será validado contra o código e ajustado com evidências. Não é uma autorização para misturar toda a lógica de negócio nos handlers existentes.

A arquitetura fica mais fácil de implementar quando cada parte troca dados por contratos explícitos. Esses contratos não pertencem a um provedor específico de IA, mensageria ou agenda.

### 11.1 Definição versionada do negócio

Cada negócio tem uma definição de configuração identificada por `business_id` e `version`. A configuração contém dados e políticas; não contém código arbitrário. Segredos de APIs ficam fora do arquivo, em configuração protegida do ambiente ou em um cofre de segredos.

Exemplo conceitual:

```json
{
  "id": "barbearia-centro",
  "version": 1,
  "displayName": "Barbearia Centro",
  "locale": "pt-BR",
  "timezone": "America/Sao_Paulo",
  "assistant": {
    "persona": "atendente cordial e direto",
    "instructions": [
      "Ajude a pessoa a escolher um serviço e horário.",
      "Pergunte apenas o que estiver faltando."
    ]
  },
  "catalog": {
    "services": [
      {
        "id": "corte",
        "name": "Corte masculino",
        "durationMinutes": 45,
        "price": 40
      }
    ]
  },
  "policies": {
    "requireCustomerConfirmation": true
  },
  "workflow": {
    "goal": "agendar",
    "collect": ["service", "date", "time"]
  },
  "capabilities": [
    "availability.check",
    "appointment.prepare",
    "appointment.confirm",
    "human_handoff.request"
  ]
}
```

O baseline é JSON versionado no repositório, validado antes de ser carregado. JSON é menos permissivo que YAML e pode ser lido nativamente pelo runtime JavaScript; um schema explícito detecta referências e valores inválidos. Se no futuro a edição manual por pessoas não técnicas se tornar requisito, podemos avaliar YAML ou um painel sem alterar o formato interno que o motor consome. Esta escolha favorece validação e simplicidade inicial; sua ergonomia será reavaliada com uso real.

As ligações entre conta de canal e negócio são configuração operacional separada da definição comercial. Tokens e segredos nunca entram no arquivo do negócio.

### 11.2 Mensagem de entrada normalizada

Cada adaptador converte os eventos recebidos para um envelope comum. Em TypeScript conceitual:

```ts
type InboundMessage = {
  businessId: string;
  channel: "telegram" | "instagram" | "web";
  channelAccountId: string;
  externalUserId: string;
  conversationId: string;
  text?: string;
  attachments?: Array<{ type: string; url?: string; metadata?: object }>;
  receivedAt: string;
  metadata: object;
};
```

O motor usa `businessId` para carregar a configuração, mas não interpreta payloads específicos do Telegram, Instagram ou navegador. Cada adaptador também converte a resposta comum do motor para o formato apropriado ao canal.

### 11.3 Estado da conversa

O estado persistido é separado do histórico em linguagem natural. O histórico dá contexto ao modelo; o estado estruturado é a fonte confiável dos dados reunidos e das ações em andamento.

```ts
type ConversationState = {
  businessId: string;
  configVersion: number;
  channel: string;
  externalUserId: string;
  conversationId: string;
  status: "active" | "human_handoff" | "closed";
  collected: Record<string, unknown>;
  pendingAction?: {
    id: string;
    capability: string;
    arguments: object;
    summary: object;
    status: "awaiting_customer" | "awaiting_staff" | "executing";
  };
  history: Array<{ role: string; content: string }>;
};
```

A chave lógica de uma conversa inclui `businessId + channel + externalUserId + conversationId`. O uso de `configVersion` permite que uma sessão continue interpretando o fluxo sob uma versão conhecida, ou que passe por migração explícita quando necessário.

### 11.4 Capacidades

Uma capacidade tem nome estável, descrição, schema de entrada, categoria de risco e executor. O modelo pode solicitar uma capacidade permitida; o executor valida novamente os argumentos e o contexto.

Categorias iniciais:

- **Consulta:** leitura, como consultar horários ou procurar itens do catálogo.
- **Preparação:** calcula uma proposta sem causar efeito externo, como compor pedido ou resumo de agendamento.
- **Confirmação:** executa uma proposta já aprovada pelo cliente e, quando exigido, pela equipe.
- **Handoff:** registra e roteia um pedido de atendimento humano.

O motor recebe resultados estruturados e os transforma em resposta. A implementação de uma capacidade fica atrás de uma interface própria; adaptadores traduzem sua execução para Google Calendar, outro calendário, um sistema de pedidos ou outro fornecedor.

### 11.5 Interface com modelos de IA

O motor não deve importar diretamente o SDK de um fornecedor. Uma porta de modelo interna recebe instruções, histórico e descrições das capacidades permitidas, e devolve texto e solicitações estruturadas de capacidade. Um adaptador por provedor converte entre essa interface e a API escolhida.

Conceitualmente:

```ts
type ModelRequest = {
  instructions: string;
  messages: Array<{ role: string; content: string }>;
  capabilities: Array<{ name: string; description: string; inputSchema: object }>;
};

type ModelResponse = {
  text?: string;
  capabilityCalls?: Array<{ id: string; name: string; arguments: unknown }>;
};
```

Mesmo quando um provedor não oferece chamada de função nativa, seu adaptador pode produzir a mesma resposta normalizada usando uma saída estruturada suportada por ele. O executor sempre verifica se a capacidade está liberada para o negócio e valida o schema antes de executá-la.

### 11.6 Confirmação e idempotência

Operações externas seguem a sequência:

`solicitar → validar → preparar resumo → pedir confirmação → revalidar → executar → registrar resultado`

O identificador de ação pendente impede que uma confirmação de uma reserva seja reutilizada para outra. Um identificador idempotente impede execução duplicada após repetição de mensagem ou falha de rede. Para ações que exigem equipe, o estado pendente registra essa aprovação separadamente.

### 11.7 Ordem da migração

A primeira fatia de implementação deve adicionar uma definição da barbearia e sua validação, mantendo o fluxo atual como comportamento de referência. Depois moveremos o catálogo e as regras para essa configuração, sempre com testes de regressão. Em seguida, introduziremos envelopes e capacidades por trás dos handlers atuais. A abstração do modelo e o novo canal serão etapas independentes, para que cada mudança possa ser verificada sem uma reescrita total.

Nenhuma migração de banco será aplicada como parte desse trabalho. A necessidade de atualizar o schema multi-tenant será documentada e validada antes de qualquer aplicação.


### 11.8 Primeira fatia implementada: configuração da barbearia

A primeira mudança segue o desenho em duas partes, sem ligar a configuração nova aos handlers existentes ainda:

- `businesses/barbearia-classica.v1.json` registra a identidade, o fuso, as instruções, o catálogo atual, as políticas, o objetivo e as capacidades permitidas.
- `src/business-config.js` valida os campos e carrega um arquivo apenas quando a configuração está válida. Também rejeita IDs duplicados no catálogo, fusos inválidos, durações inválidas e capacidades fora da lista suportada. Confere ainda se o objetivo do fluxo (agendamento ou pedido) tem capacidades necessárias e catálogo correspondente.
- `test/business-config.test.js` verifica configuração válida, duplicação, capacidade inválida, dados malformados e JSON inválido.

**Por que ainda não conectamos a configuração ao fluxo?** Primeiro queremos verificar o contrato isoladamente. Isso permite distinguir “o formato é válido” de “o bot usa o formato corretamente”. A próxima etapa é substituir a origem global de serviços e dados comerciais pela configuração carregada, mantendo o mesmo comportamento observável e adicionando testes de regressão.

**Validação realizada:** os seis testes focados de `test/business-config.test.js` passaram com Node.js. O conjunto completo `npm test` ainda não foi executado, pois o repositório não está disponível como checkout local nesta sessão. A configuração ainda não altera o comportamento do bot.
