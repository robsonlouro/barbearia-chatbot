# Construindo uma plataforma de agentes de atendimento

> **Manuscrito técnico em andamento**
>
> Este livro acompanha a evolução do chatbot da barbearia para uma plataforma de atendimento configurável por negócio. O objetivo é explicar as decisões e o código em etapas, partindo dos fundamentos e registrando exemplos, validações e trade-offs. O público-alvo tem formação em desenvolvimento de sistemas e familiaridade com tecnologia e dados, mas quer retomar a prática de desenvolvimento com explicações claras.
>
> Este documento é uma síntese técnica da conversa e das decisões tomadas, não uma transcrição literal. Os capítulos serão ampliados ao longo do desenvolvimento.

**Estado:** baseline arquitetural em implementação incremental; o runtime da barbearia já lê configuração versionada e a fábrica de contexto cria instâncias isoladas. A aplicação ainda executa um negócio por processo.  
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

O projeto começou como um assistente de agendamento para uma barbearia via Telegram. A direção aprovada para evolução é mais ampla: uma plataforma em que um motor de conversa orientado por IA possa atender diferentes negócios. Cada negócio define seu próprio comportamento, catálogo, políticas e objetivos sem criar uma cópia do motor.

Os canais previstos inicialmente são Telegram e Instagram. A arquitetura deve permitir adicionar um chat web no site de um cliente caso essa necessidade apareça. A conversa deve ser natural e flexível; regras comerciais e ações externas, porém, precisam continuar verificáveis pelo sistema.

A pergunta central de arquitetura é: **como permitir que cada negócio configure sua experiência sem transformar as instruções da IA em código executável nem misturar dados entre clientes?**

## 2. Como o bot atual está organizado

A branch `refactor/channel-aware-sessions` já contém separações que podem ser aproveitadas:

- `src/index.js` registra handlers do Telegram, comandos, callbacks e integração com o servidor HTTP.
- `src/ai.js` monta o prompt, chama o modelo e executa ferramentas de conversa.
- `src/services.js` oferece uma fachada legada para o catálogo do runtime padrão; a fábrica já permite criar catálogos independentes.
- `src/booking.js` contém operações e validações de agendamento.
- `src/store.js` lê e grava sessões em arquivo local ou Supabase.
- `src/identity.js` representa a identidade como canal e identificador externo.
- `supabase/schema.sql` define sessões e dados de agendamento.

A configuração já fornece catálogo, políticas de atendimento, fuso, horários, moeda e instruções. O processo ainda carrega um único negócio, os handlers e as ferramentas continuam focados em agendamento, a sessão não inclui `business_id`, e o módulo de IA ainda chama o SDK da OpenAI diretamente. As integrações da agenda também continuam acopladas a Google Calendar ou Apps Script.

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

O baseline é JSON versionado no repositório, validado antes de ser carregado. JSON pode ser lido nativamente pelo runtime JavaScript; um validador explícito detecta campos, referências e valores inválidos. Se no futuro a edição manual por pessoas não técnicas se tornar requisito, podemos avaliar YAML ou um painel sem alterar o formato interno que o motor consome. Esta escolha favorece validação e simplicidade inicial; sua ergonomia será reavaliada com uso real.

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

A primeira fatia adicionou a definição e a validação da barbearia. A fatia seguinte conectou catálogo, agenda e prompt à configuração, preservando os contratos usados pelos handlers atuais. O próximo marco é validar o fluxo completo no checkout do repositório e então introduzir contexto de negócio e roteamento isoladamente. A abstração do provedor de modelo e o segundo canal continuam como etapas independentes.

Nenhuma migração de banco será aplicada como parte desse trabalho. A necessidade de atualizar o schema multi-tenant será documentada e validada antes de qualquer aplicação.

### 11.8 Primeira fatia implementada: definição e validação

- `businesses/barbearia-classica.v1.json` registra identidade, idioma, moeda, fuso, horário, catálogo, instruções, políticas, objetivo e capacidades.
- `src/business-config.js` valida campos, horários, catálogo, capacidades e a consistência entre objetivo, capacidades e dados.
- `test/business-config.test.js` cobre configurações válidas e inválidas.

### 11.9 Configuração conectada ao runtime

A segunda fatia passou a usar a configuração em execução:

- `src/business.js` carrega o arquivo indicado por `BUSINESS_CONFIG_PATH`, ou a definição da barbearia por padrão.
- `src/config.js` usa os dados do negócio como valores padrão para nome, fuso e horário. As variáveis de ambiente antigas continuam tendo precedência, como compatibilidade temporária.
- `src/services.js` deriva o catálogo ativo da configuração e mantém o campo `duration` esperado pelos handlers. A moeda e o idioma também controlam a formatação de preço.
- `src/booking.js` lê dias fechados e a mensagem correspondente da configuração.
- `src/ai.js` constrói persona, instruções, catálogo e objetivo a partir da configuração. As ferramentas oferecidas ao modelo são filtradas pelas capacidades do negócio e verificadas novamente antes da execução.
- `src/index.js` usa a moeda configurada no resumo do agendamento.
- `.env.example` e `README.md` documentam como selecionar a configuração.

Esta etapa ainda executa **um negócio por processo**. `src/business-runtime.js` cria contextos independentes com cópias imutáveis de configuração, catálogo, fuso, agenda, moeda e capacidades. `src/business.js` mantém um runtime padrão e o alias `BUSINESS` para compatibilidade; handlers, agenda, data e IA ainda não recebem o contexto explicitamente. O estado da sessão não inclui `business_id`, o roteamento por conta de canal não existe, e `src/ai.js` ainda usa o SDK OpenAI diretamente. A lista de capacidades ainda não é um registro de executores, e capacidades de pedidos não estão habilitadas.

**Validação realizada:** 21 testes focados passaram: configuração, runtime, catálogo, identidade por canal e handoff. Verificações de sintaxe passaram nos módulos de runtime alterados. Os testes locais usaram cópias atuais do branch porque não há checkout local. A CI do commit atual ainda será confirmada; o teste local completo não foi executado.

### 11.10 Contextos de negócio independentes

`src/business-runtime.js` introduz `createBusinessRuntime(definition)`. A fábrica valida a definição, cria uma cópia isolada e imutável e expõe catálogo, busca de serviços, moeda, fuso, agenda e capacidades como um objeto de runtime. Assim, dois contextos podem existir no mesmo processo sem dividir esses valores.

`src/business.js` mantém `defaultBusinessRuntime` e o alias `BUSINESS` para não quebrar o código durante a migração. `src/services.js` ainda é uma fachada sobre esse runtime padrão. Portanto, o isolamento foi comprovado na fábrica, mas o bot inteiro ainda não despacha mensagens entre negócios. O próximo passo é passar o runtime explicitamente pelos módulos de data, agendamento, IA e handlers; só depois poderemos rotear contas de canal e escopar sessões por negócio.

O teste `test/business-runtime.test.js` monta uma barbearia e uma pizzaria com dados diferentes no mesmo processo e verifica que fuso, horário, catálogo, moeda e capacidades não se misturam. Também verifica que alterações posteriores no objeto de entrada não modificam o runtime criado.

**Validação realizada:** 21 testes focados passaram, incluindo três testes novos de runtime. As verificações de sintaxe dos módulos de runtime alterados também passaram. A CI do PR ainda será consultada para o commit atual.

### 11.11 Runtime explícito em datas e agendamento

A terceira fatia começou a remover a dependência implícita do negócio padrão nos serviços de data e reserva:

- `src/date.js` aceita um runtime para interpretar datas no fuso do negócio e formatar a data no idioma configurado. O runtime padrão continua como valor de compatibilidade.
- `src/booking-service.js` cria um serviço de agendamento a partir de um runtime e de um adaptador de calendário injetado. A validação de dias fechados, catálogo, horário e capacidade passa a usar esse contexto.
- `src/booking.js` compõe esse serviço com o runtime padrão para preservar a interface antiga durante a migração.
- `src/calendar.js` aceita o runtime para montar horários, aplicar fuso e criar eventos. As credenciais e o identificador do calendário ainda vêm da configuração global do processo.
- `src/index.js` passa o runtime padrão explicitamente ao fluxo guiado do Telegram: seleção de serviço, validação de data, consulta de disponibilidade, resumo e gravação do agendamento.
- `src/ai.js` monta catálogo e ferramentas a partir das capacidades do runtime e usa o serviço de agendamento injetado. Antes de gravar, exige uma confirmação inequívoca na mensagem recebida e revalida o horário. A regra de confirmação foi isolada em `src/confirmation.js`, sem dependência de configuração do bot.

`test/ai-confirmation.test.js` cobre a regra isolada: respostas afirmativas claras são aceitas; horários isolados e frases ambíguas não são. A primeira execução da CI revelou que importar `src/ai.js` no teste carregava configuração obrigatória do Telegram; o teste foi corrigido para importar o módulo puro de confirmação. `test/booking-runtime.test.js` verifica datas, horários, catálogo e serviço de agendamento com dois runtimes independentes e um calendário falso, sem depender de um serviço externo.

Esta etapa ainda não implementa despacho por negócio. `src/index.js` escolhe `defaultBusinessRuntime`, então o processo continua atendendo um negócio por vez. Os handlers de sessão ainda não selecionam runtime pela conta de canal; o armazenamento não foi migrado para incluir `business_id`. Além disso, o calendário ainda lê credenciais e ID de calendário globais, e a IA continua usando o SDK OpenAI diretamente. São limitações deliberadamente visíveis para não confundir injeção de contexto com isolamento multi-tenant concluído.

**Validação desta etapa:** `node --check` passou localmente para os módulos alterados. Também executei localmente `node --test test/ai-confirmation.test.js`: os dois casos passaram. A suíte completa ainda depende das bibliotecas do projeto e não foi executada localmente. A primeira execução da CI falhou porque o teste carregava variáveis obrigatórias do Telegram; o teste foi isolado em `src/confirmation.js`. Os dois checks do GitHub Actions passaram no commit `6f98d69`, que inclui esse ajuste e a atualização do prompt; a suíte completa passou com 25 testes. Nenhuma migração do Supabase foi aplicada e o PR permanece draft.

### 11.12 Coordenação testável do atendimento humano

Os comandos do Telegram controlavam diretamente as mudanças de estado do handoff. Isso tornava regras importantes difíceis de testar sem carregar o bot, suas credenciais e o servidor. A responsabilidade foi separada em `src/handoff-service.js`, uma coordenação independente do SDK do Telegram.

O handler ainda decide quem pode executar `/responder` e `/retomar`, interpreta os comandos e transforma resultados em mensagens. O serviço recebe operações de armazenamento e envio como dependências. Com isso, ele coordena o atendimento sem conhecer o formato de uma atualização do Telegram:

```js
const handoff = createHandoffService({
  getSession,
  saveSession,
  notifyAdmins,
  sendMessage,
});

const result = await handoff.request({ identity, notification });
```

A solicitação persiste o handoff ativo antes de notificar a equipe, para que o bot pause as respostas automáticas assim que a solicitação for aceita. Se nenhum administrador receber o aviso, o estado anterior da conversa é restaurado e fica registrado o horário da falha. Uma solicitação repetida durante um handoff ativo retorna `already_active` e não duplica a notificação.

Na resposta do atendente, a mensagem só é encaminhada se o estado estiver ativo; a data da última resposta é salva depois do envio. Na retomada, o estado é gravado como inativo antes do aviso ao cliente. Se o Telegram não entregar esse aviso, o serviço retorna `resumed_not_notified`: a automação já está retomada, mas o handler informa que o cliente não foi avisado.

Essa ordem reduz a chance de o bot responder junto com a equipe, mas armazenamento e envio externo não formam uma transação atômica. Para produção com múltiplas instâncias, será necessário avaliar controle de concorrência, idempotência e uma fila/outbox de notificações. O serviço não faz essa promessa prematuramente.

`test/handoff-service.test.js` usa armazenamento e mensageria falsos e um relógio fixo. Os cinco testes verificam estado preservado, deduplicação, rollback após falha de notificação, resposta somente durante atendimento ativo e retomada com falha de entrega.

**Validação:** os cinco testes do serviço passaram localmente; `node --check` passou para `src/index.js` e `src/handoff-service.js`. Os dois checks do GitHub Actions passaram no commit `4b8c850`, com 30 testes aprovados e nenhum falho. Nenhuma migração do Supabase foi aplicada; o PR continua aberto como draft.

### 11.13 Registro de contas de canal para negócios

Antes de um processo poder atender várias empresas, ele precisa identificar a conta de canal que recebeu a mensagem e escolher o runtime correto. A nova fábrica `createBusinessRegistry({ runtimes, routeConfig })` representa essa etapa sem ligar ainda os handlers a múltiplos negócios.

O formato da definição de rotas é versionado e contém somente referências, nunca tokens ou segredos:

```json
{
  "version": 1,
  "routes": [
    { "channel": "telegram", "channelAccountId": "bot-account-id", "businessId": "barbearia-classica" },
    { "channel": "instagram", "channelAccountId": "page-account-id", "businessId": "pizzaria-centro" },
    { "channel": "web", "channelAccountId": "site-widget-id", "businessId": "barbearia-classica" }
  ]
}
```

Os identificadores acima são ilustrativos; ainda não foi criado um arquivo de rotas ativo porque precisamos confirmar quais IDs os adaptadores Telegram, Instagram e web fornecerão e definir onde serão mantidos. O adaptador de canal deve converter o evento do fornecedor para um envelope que inclua `channel` e `channelAccountId`. O registro resolve esses valores para um runtime que já foi carregado e validado.

A fábrica rejeita versão inválida, runtime duplicado, canal desconhecido, rota duplicada e referência a negócio sem runtime. Uma conta sem rota retorna `null`: não existe fallback para o negócio padrão, pois isso poderia expor catálogo ou atendimento da empresa errada. A lista de rotas fica congelada depois da criação do registro.

Cinco testes em `test/business-registry.test.js` cobrem resolução para barbearia, pizzaria e futura conta web, ausência de fallback, duplicidade, referência quebrada, canal não suportado e congelamento da configuração.

Este é apenas o componente de resolução. `src/index.js` ainda inicializa um único `defaultBusinessRuntime`, e a sessão continua identificada por canal e usuário externo. O próximo passo de segurança é definir e testar a identidade composta `businessId + channel + externalUserId` em toda leitura e gravação de sessão. Só depois o handler poderá usar a resolução por conta de canal. A migração Supabase deve ser preparada com compatibilidade e testes, mas permanece sem aplicação.

**Validação desta fatia:** os cinco testes do registro passaram localmente e `node --check` passou para `src/business-registry.js`. Os dois checks do GitHub Actions passaram no commit `f1329ee`; a suíte completa teve 35 testes aprovados e nenhum falho.

### 11.14 Identidade e persistência com escopo de negócio

Um registro de rotas só é seguro quando as sessões e os dados resultantes usam o mesmo escopo. A identidade estruturada passou a ter três partes:

```js
businessIdentity('barbearia-classica', 'telegram', '123456');
// { businessId: 'barbearia-classica', channel: 'telegram', externalId: '123456' }
```

`src/identity.js` preserva a leitura temporária de identidades antigas, mas fornece `businessIdentity` e cria uma chave que inclui o negócio. Assim, o mesmo ID externo no Telegram pode representar sessões diferentes para uma barbearia e uma pizzaria.

`src/index.js` atribui o runtime padrão a cada identidade do fluxo Telegram. `src/store.js` usa `business_id + channel + channel_user_id` em consultas, gravações e exclusões do Supabase; o estado salvo também recebe `businessId`. No armazenamento local, a chave inclui negócio. A compatibilidade com chaves locais antigas é restrita ao negócio legado `barbearia-classica`, para não reutilizar uma sessão sem escopo em outra empresa.

Os agendamentos também passam o ID do runtime a `src/db.js`. `supabase/schema.sql` representa o esquema completo atualizado, e `supabase/migrations/202610240001_business_scope.sql` prepara a migração aditiva para instalações existentes: atribui os registros antigos a `barbearia-classica`, altera a chave primária de sessões para três campos, escopa clientes e agendamentos e muda a restrição de sobreposição para considerar o negócio.

As consultas somente leitura `supabase/checks/business-scope-preflight.sql` e `supabase/checks/business-scope-postflight.sql` ajudam a inspecionar o estado antes e depois, sem aplicar alterações. A consulta prévia lista volumes e metadados de negócio presentes no estado da sessão; ela não consegue provar a propriedade de dados sem escopo.

**Pré-condição crítica:** antes de aplicar essa migração em qualquer ambiente, confirmar que todos os registros existentes realmente pertencem a `barbearia-classica`. A atribuição é intencionalmente explícita porque era o único negócio no modelo legado; não serve como inferência segura para uma instalação que já tenha dados de outras empresas. A migração não foi aplicada. Quando for autorizada, ela deve preceder o deploy do código que consulta ou grava `business_id`.

A inclusão de negócio na sessão é um passo de isolamento, mas ainda não ativa múltiplos negócios no servidor. O Telegram continua ligado ao runtime padrão; o registro de rotas ainda não é consultado pelos handlers. Instagram e web também ainda não recebem envelopes normalizados.

**Validação desta etapa:** 26 testes focados passaram localmente, incluindo identidade, registro de rotas, sessão Supabase simulada, confirmação e handoff; `node --check` passou para os módulos alterados. Os dois checks do GitHub Actions passaram no commit `d0650d8`: 41 testes aprovados, nenhum falho. A migração SQL não foi aplicada nem executada contra um banco.

### 11.15 Contrato comum de entrada e resolução de runtime

Os adaptadores de canal precisam converter eventos específicos do provedor para uma representação pequena e estável. `src/inbound-routing.js` registra esse contrato com `createInboundEnvelope`: canal, conta do canal, contato externo, conversa, texto, anexos, horário de recebimento e metadados não sensíveis.

Depois que o adaptador normaliza a mensagem, `resolveInboundContext(envelope, registry)` procura `channel + channelAccountId` no registro. Se encontra uma rota, devolve o runtime validado e uma identidade imutável com `businessId + channel + externalUserId`. Se não encontra, devolve `null`; não encaminha a mensagem para a barbearia padrão.

Este contrato permite que Telegram, Instagram e web chat conversem com o mesmo motor sem fazer o motor interpretar payloads específicos. Segredos de API não pertencem ao envelope nem à configuração comercial; cada adaptador os mantém em sua configuração operacional.

`test/inbound-routing.test.js` valida normalização, fuso do timestamp, resolução de contas Telegram e Instagram para negócios diferentes, rejeição de envelopes incompletos e ausência de fallback para uma conta desconhecida.

**Limite do estado atual:** o contrato e a resolução são testados, mas `src/index.js` ainda não os utiliza. O handler Telegram continua usando o runtime padrão e não foi criado adaptador Instagram nem web. Não há IDs reais de contas de canal configurados. A migração Supabase continua sem aplicação, portanto este componente não habilita atendimento multi-negócio em produção.

**Validação desta fatia:** quatro testes focados passaram localmente; `node --check` passou para o módulo de roteamento e seu teste. Os dois checks do GitHub Actions passaram no commit `779f5b1`: 45 testes aprovados e nenhum falho.


### 11.16 Carregamento de rotas e versões comerciais

O registro de rotas agora pode ser montado a partir de arquivos, sem codificar cada cliente no motor. `src/business-registry-loader.js` recebe dois caminhos: o arquivo de rotas e a pasta de definições comerciais. Para cada rota, valida o identificador do negócio, exige uma versão inteira positiva e lê o arquivo correspondente no formato `{businessId}.v{businessVersion}.json`. Depois valida o conteúdo com `loadBusinessConfig`, confirma que identidade e versão do arquivo batem com o pin da rota e cria o runtime imutável.

O arquivo `businesses/channel-routes.v1.json` demonstra uma rota Telegram para `barbearia-classica@1`. `telegram-primary` é apenas um alias local ilustrativo, não um identificador real da conta nem um segredo. Antes de ativar o dispatch, ele precisa ser substituído pelo ID estável obtido do adaptador Telegram. Nenhuma conta Instagram foi inventada.

Uma mesma versão comercial pode ser reutilizada em várias rotas; a configuração é carregada uma vez. A mesma configuração de rotas não pode apontar o mesmo negócio a duas versões simultaneamente, pois o registry atual resolve cada negócio para um runtime único. IDs são validados antes de montar o caminho do arquivo, evitando traversal de diretório.

`test/business-registry-loader.test.js` cobre resolução da rota demonstrativa, rejeição de ID inválido, divergência entre versão fixada e arquivo e conflito de versões do mesmo negócio. O loader ainda não é chamado por `src/index.js`; por isso, esta etapa prepara carregamento testável, mas não muda o fluxo ativo do bot. Instagram, web chat e migração Supabase continuam fora do dispatch de produção.

**Validação desta fatia:** os testes foram adicionados, mas devem ser conferidos pelo workflow do GitHub para o commit atual. Nenhuma migração foi aplicada, nenhum PR foi mesclado e nenhuma rota de produção foi habilitada.


**Resultado confirmado depois da correção:** o workflow do GitHub Actions passou no commit `de51cebadbbf607257daaef3606cc5ded2789a97`: `node --check src/index.js` aprovado e 50 testes aprovados, nenhum falho. O primeiro workflow desta fatia encontrou um teste que não respeitava a ordem de validação esperada; o loader foi ajustado para validar todos os pins antes de acessar arquivos e a execução seguinte passou.


### 11.17 Confirmação vinculada a uma proposta anterior

Uma instrução no prompt não é uma barreira de segurança. O modelo pode chamar uma ferramenta em ordem inesperada, inclusive pedir para confirmar no mesmo turno em que seleciona um horário. Por isso, o executor deve verificar o estado independentemente do texto gerado.

`isSafeAppointmentConfirmation` exige três condições: a mensagem é uma confirmação explícita, existe um `pendingStart` salvo antes do turno atual e nenhuma ferramenta de seleção foi chamada neste turno. Se o modelo tentar selecionar e confirmar na mesma resposta, a confirmação é recusada. O cliente precisa receber o resumo e responder em uma mensagem posterior. A confirmação final ainda passa pela revalidação de disponibilidade de `bookingService.confirmBooking`.

A diferença é entre **intenção textual** e **estado verificável**. “Sim” pode ser a resposta a várias coisas; o sistema só permite o efeito externo quando há uma proposta pendente anterior associada à sessão. `test/ai-confirmation.test.js` verifica confirmação sem proposta, seleção e confirmação no mesmo turno e entradas que não são texto.

**Validação:** o CI deve ser consultado para a cabeça final da PR; a implementação não altera o roteamento de canais nem a migração do banco.


### 11.18 Validar apenas fluxos que o motor consegue executar

O campo `workflow.goal` precisa refletir uma capacidade real do sistema. O validador anterior aceitava `order` como objetivo, mas a lista de capacidades executáveis só continha ações de disponibilidade/agendamento e handoff. Isso criava uma configuração contraditória: o arquivo parecia representar uma pizzaria, mas falhava por capacidades ausentes ou desconhecidas.

A validação agora aceita somente `appointment` e `general`. Para `order`, retorna um erro explícito dizendo que as capacidades de pedido ainda não estão implementadas. Isso mantém a configuração honesta enquanto não existir o conjunto de capacidades e executor de pedidos. Também não permite definir `requireCustomerConfirmation=false` em um fluxo de agendamento: a regra efetiva do executor exige confirmação do cliente, então aceitar um valor divergente seria uma promessa sem efeito.

Os testes de `business-config` verificam a rejeição do fluxo de pedidos ainda indisponível e da tentativa de desativar confirmação. **Trade-off:** limitar cedo evita configurações inválidas, mas a pizzaria só poderá ser cadastrada depois de implementarmos e testarmos o fluxo de pedidos de ponta a ponta.


**Validação desta etapa:** workflow `Tests` passou para `b223d486161632da96086fe58439c9ffc788e1dc`; `node --check src/index.js` passou e os 55 testes passaram (0 falhas). Esta validação cobre o estado imediatamente anterior a esta atualização documental.


### 11.19 Preparar um rascunho de pedido com preços confiáveis

O primeiro bloco de pedidos é `src/order-draft.js`. Ele recebe uma lista pequena de `{ productId, quantity }`, procura cada produto no runtime imutável do negócio e calcula os valores usando o preço do catálogo. A IA não fornece preço; se tentar incluir `unitPrice` ou outro campo de linha, o serviço rejeita a entrada. IDs desconhecidos e quantidades fora de 1 a 99 também são recusados.

O total é somado em unidades mínimas da moeda (por exemplo, centavos para BRL) para evitar acumular erros de ponto flutuante. O serviço devolve uma estrutura congelada com negócio, versão da configuração, moeda, linhas e total. Como ainda não há persistência, o resultado é somente um rascunho em memória; executar a função não grava, cobra nem envia nada.

O runtime agora expõe `products`, `findProduct` e `findProductById`, seguindo o padrão já usado para serviços. Isso mantém busca e catálogo isolados por runtime. Os testes cobrem total confiável, entrada malformada, imutabilidade e tentativa de usar produto da pizzaria no runtime da barbearia.

**Limite deliberado:** `workflow.goal=order` continua desabilitado e `order.prepare` ainda não está exposto às ferramentas da IA. Antes disso, precisamos definir confirmação vinculada ao resumo, entrega/retirada, campos necessários, persistência e um adaptador de pedidos. Esse recorte constrói e testa a regra de domínio sem sugerir que já existe um fluxo de venda completo.


**Validação desta etapa:** o workflow passou no commit `2f807704410a20d21fec5a6b56c759fc61c4c644`: `node --check src/index.js` aprovado e 59 testes aprovados, nenhum falho. A primeira execução encontrou duas falhas nos testes adicionados; ambas foram corrigidas antes desta execução aprovada.


### 11.20 Exigir apresentação e confirmação antes do adaptador de pedidos

`src/order-workflow.js` acrescenta a orquestração em torno do rascunho sem acoplar o agente a uma plataforma de e-commerce. `prepareOrder` cria um ID estável, registra a versão e o turno de origem e devolve estado `awaiting_customer_confirmation`. A camada de canal deve enviar o resumo e só depois chamar `markPresented`; se o envio falhar, não há autorização para confirmar. A confirmação precisa vir em outro turno e ser explícita.

Antes do efeito externo, o serviço confere negócio, versão, estado e apresentação do rascunho e recalcula linhas e preço a partir do catálogo ativo. A chamada ao port injetado tem o contrato `orderAdapter.createOrder(payload, { idempotencyKey })`; a chave é o ID do rascunho. Um adaptador real precisa honrar a idempotência para que tentativas depois de timeout não dupliquem o pedido. Falhas são propagadas sem retornar status de sucesso.

`test/order-workflow.test.js` cobre falta de resumo, tentativa no mesmo turno, confirmação ambígua, alteração de valores, mistura de negócios, repetição com a mesma chave e falha do adaptador. O gerador padrão de IDs usa UUID. Esse módulo ainda não é chamado pelo agente nem por canal: não há adaptador de comércio, persistência do pedido, dados de entrega, aprovação humana configurável para pedidos ou fluxo `order` habilitado. O próximo passo é especificar esses requisitos e persistir o estado pendente antes de integrar qualquer loja.


**Validação desta etapa:** workflow `Tests` passou no commit `3013053170c6c9f78e1958af7328cb5e77b6bae3`: sintaxe de `src/index.js` aprovada e 64 testes aprovados, sem falhas.


### 11.21 Persistir o estado pendente por conversa

Um rascunho em memória desaparece quando o processo reinicia. `src/pending-order-store.js` passa a guardar o pedido pendente dentro do estado da sessão, usando o contrato existente `getSession/saveSession`. A chave continua sendo identidade completa: negócio, canal e contato. O repositório valida que o negócio do rascunho combina com a identidade, retorna cópias isoladas, impede substituir um pedido que ainda aguarda confirmação e só limpa o rascunho cujo ID foi informado.

`src/order-workflow.js` agora usa esse port: prepara e grava o rascunho, marca a apresentação depois do envio do resumo, carrega estado salvo durante a confirmação e registra o resultado confirmado. Se o adaptador cria o pedido mas a gravação do estado confirmado falha, a próxima tentativa usa o mesmo `draftId` como chave de idempotência. Depois que a confirmação é persistida, uma repetição retorna o resultado salvo sem chamar o adaptador novamente. Isso depende de o adaptador real implementar idempotência corretamente.

`test/pending-order-store.test.js` prova isolamento por negócio, rejeição de identidade sem escopo, proteção contra sobrescrita e limpeza por ID. `test/order-workflow.test.js` simula reinicialização, sucesso persistido, repetição após falha de gravação e cancelamento.

**Validação:** workflow passou no commit `22b3d8efff87f38d84f742ca482f582e69714f55`: sintaxe de `src/index.js` aprovada, 68 testes aprovados e nenhum falho. A primeira execução encontrou apenas uma asserção com texto esperado incorreto; ela foi corrigida antes do resultado aprovado.

**Limite atual:** o repositório usa a sessão JSON existente e ainda não tem garantias transacionais contra duas mensagens concorrentes. A camada não foi ligada ao handler nem a uma loja real. Não aplicar a migração do Supabase; antes de ativar multi-negócio, testar o armazenamento após a migração e definir a serialização/concorrência necessária.


### 11.22 Separar aprovação humana de handoff e de confirmação do cliente

Aprovar uma ação operacional não é a mesma coisa que transferir a conversa para um atendente. `src/human-approval-service.js` define um fluxo separado: uma capacidade que a configuração marcou em `staffApprovalCapabilities` gera uma solicitação pendente; um aprovador autorizado decide; só a decisão positiva chama o executor injetado. A recusa encerra a solicitação sem executar nada.

O executor recebe payload estruturado e uma chave idempotente baseada no ID da aprovação. Antes de criar a solicitação, o serviço confere identidade escopada, negócio atual, capacidade habilitada e política ativa. O repositório precisa oferecer `claimPending` atômico para transicionar `pending → processing`; isso impede que dois comandos de aprovação concorrentes executem a mesma ação. Se o executor ou a gravação final falhar, a solicitação volta a pendente e uma repetição usa a mesma chave.

`test/human-approval-service.test.js` cobre escopo, política, autorização, aprovação, rejeição, falha de notificação, retry e duas tentativas concorrentes. O repositório nos testes é um fake em memória, não uma implementação de produção.

**Validação:** o workflow passou no commit `e3a98ecccc5f9329400b57fd5db6a003fc360884`: `node --check src/index.js` aprovado e 76 testes aprovados, nenhum falho.

**Limite atual:** o serviço não está ligado ao fluxo Telegram/IA. Ainda faltam persistência durável com claim atômico, comandos e notificações de aprovação, e revisão da interação com migração Supabase. A configuração de produção atual não pede aprovação humana; não ativar essa política até existir e validar o repositório real.


### 11.23 Persistência atômica de aprovações no Supabase

`src/supabase-approval-repository.js` implementa o port de aprovação com escopo de negócio fixado na criação do repositório. A reivindicação usa um `UPDATE` condicional em `business_id + approval_id + status=pending` e só retorna registro quando a linha foi alterada. No PostgreSQL, isso torna a transição `pending → processing` atômica: uma segunda reivindicação recebe `null`. Conclusão, rejeição, liberação após falha e falha de notificação também só alteram a linha quando o estado anterior esperado confere.

A tabela `business_action_approvals` foi acrescentada a `supabase/schema.sql` e preparada em `supabase/migrations/202610240002_action_approvals.sql`. Ela guarda negócio, versão da configuração, canal/contato, capacidade, payload estruturado, resumo, estado, revisor e resultado. RLS está ligado; o desenho pressupõe acesso apenas pelo servidor com `service_role`, nunca por clientes Telegram, Instagram ou web.

O serviço revalida negócio, versão, capacidade e política no momento da aprovação. Se a configuração mudou enquanto a solicitação aguardava, ela vira `stale` sem chamar o executor. `test/supabase-approval-repository.test.js` simula a atualização condicional e a disputa concorrente; `test/human-approval-service.test.js` cobre política removida antes da aprovação.

**Validação:** workflow passou no commit `ed464a523d116dc6709be3e7b4fced4be1fa07c6`: sintaxe de `src/index.js` aprovada e 81 testes aprovados, nenhum falho. A suíte usa Supabase simulado; não houve conexão a banco nem validação real de SQL, políticas RLS ou migração.

**Atenção operacional:** a migração ainda não foi aplicada. A migração anterior de escopo de negócio também permanece pendente; validar e planejar a ordem das duas em um ambiente de desenvolvimento antes de qualquer deploy. O serviço não está conectado aos comandos de aprovação nem ao fluxo da IA.


### 11.24 Permitir que o cliente retire uma aprovação pendente

Uma aprovação ainda não reivindicada precisa poder ser cancelada pelo mesmo contato que a solicitou. O serviço valida negócio, canal e identificador externo; o repositório faz outra atualização condicional que exige também `status=pending`. Se o atendente já reivindicou a linha (`processing`), o cancelamento falha de forma explícita: a aplicação não promete interromper uma ação que já começou.

O estado terminal `cancelled` foi adicionado à restrição SQL do schema e à migração preparada. `reviewed_by='customer'` indica que a retirada veio do solicitante; a identidade é comparada com os campos da linha. Os testes do serviço e do adaptador provam que outro contato não pode cancelar e que uma solicitação reivindicada não muda para cancelada.

**Validação:** workflow passou no commit `1a1fe37858e8c082bddfd2be99f1ce43aa0cb3e7`: sintaxe de `src/index.js` aprovada e 84 testes aprovados, nenhum falho. Nenhuma migração ou banco real foi usado.

**Limite:** o método de cancelamento ainda não está ligado a um comando de canal, e decisões do atendente não estão expostas no Telegram. A tabela e as migrações continuam preparadas, não aplicadas.


### 11.25 Falha ao registrar uma ação já executada

A revisão do serviço de aprovação revelou que um único bloco try/catch abrangia tanto a execução no sistema externo quanto a gravação do resultado no banco. Se o calendário aceitasse a reserva e a gravação de status=approved falhasse, o catch devolveria a solicitação para pending. Uma segunda tentativa poderia então criar outra reserva. A chave idempotente era passada ao executor, mas o adaptador de calendário atual ainda não a usa; portanto, não se pode presumir que a repetição seja segura.

O serviço foi separado em duas fronteiras:

1. Se o executor retorna sucesso, o serviço tenta gravar approved. Se essa gravação falha, devolve completion_failed e deixa o registro em processing.
2. Se o executor falha, só há retry automático quando o erro traz safeToRetry=true, uma declaração explícita de que nenhum efeito externo ocorreu. Falhas de rede/timeout sem essa garantia retornam execution_uncertain e permanecem em processing.
3. Ambos os estados exigem reconciliação quando o resultado externo é incerto; não há retry automático que possa duplicar a ação.

Os testes em test/human-approval-service.test.js cobrem falha ao salvar após sucesso e timeout ambíguo do executor, comprovando que uma segunda aprovação não executa a capacidade novamente. O caso retryável marca safeToRetry=true somente para simular falha comprovadamente anterior a qualquer efeito externo.

**Trade-off:** deixar em processing sacrifica recuperação automática para impedir duplicidade quando o resultado externo é incerto. O adaptador Google Calendar ainda cria eventos sem ID idempotente; o Apps Script não tem contrato de idempotência; e o registro local no Supabase usa insert. Antes de ligar a aprovação ao Telegram, precisamos tornar as gravações externas e locais idempotentes, ou definir reconciliação operacional explícita. Falhas de executor só podem liberar retry quando forem classificadas como sem efeito externo.

**Validação:** CI passou no commit `796819eafd0b33eff37c68dff17b998aed3a2b33`: verificação de sintaxe aprovada e 86 testes aprovados, nenhum falho. Nenhuma migração foi aplicada e o PR segue sem merge.


### 11.26 Chaves idempotentes no calendário e no registro

A chave de aprovação agora atravessa `booking-service.confirmBooking` até o adaptador de calendário. No caminho do Google Calendar, `src/google-calendar-idempotency.js` calcula um ID de evento determinístico a partir de negócio + chave. A primeira chamada insere o evento com esse ID e grava a chave nas propriedades privadas do evento. Se o Google responder conflito de ID numa repetição, o adaptador busca o evento existente e só o reutiliza quando negócio e chave conferem.

Essa técnica transforma uma repetição da mesma operação em leitura do evento já criado. Ela também cobre o caso em que a inserção no Google funcionou, mas a gravação posterior no banco falhou. Erros de rede/timeout continuam ambíguos e não são reexecutados automaticamente pelo serviço de aprovação.

A persistência foi separada em `src/supabase-appointment-repository.js`. Para ações com chave, usa `upsert` com conflito em `business_id + idempotency_key`; gravações antigas sem chave continuam usando `insert`. O schema foi atualizado e a migração `supabase/migrations/202610240003_appointment_idempotency.sql` cria a coluna e o índice único. **A migração está preparada, mas não foi aplicada**; quando o fluxo de aprovação for ligado, a aplicação precisa preceder esse deploy.

O arquivo `apps-script/Code.gs` está versionado no repositório, mas ainda é um endpoint sem idempotência implementada. O adaptador envia a chave e exige que a resposta a repita. Isso valida o protocolo de resposta, mas não prova que o endpoint deduplica: antes de habilitar aprovações nesse caminho, o script precisa persistir a chave atomicamente e devolver a mesma reserva em chamadas repetidas. Essa integração permanece não certificada.

`test/google-calendar-idempotency.test.js` cobre ID estável por negócio, recuperação após conflito, rejeição de evento incompatível e propagação de timeout. `test/supabase-appointment-repository.test.js` cobre upsert repetível, compatibilidade sem chave e rejeição de chave vazia. `test/booking-runtime.test.js` verifica que o serviço passa a chave ao adaptador.

**Limite:** esta fatia prepara os adaptadores, mas ainda não conecta a aprovação ao fluxo guiado/IA do Telegram. É necessário testar a migração em banco de desenvolvimento, atualizar/verificar o Apps Script se ele for o adaptador selecionado, e então compor o executor de aprovação com `bookingService.confirmBooking({ idempotencyKey })`.

**Validação:** CI passou no commit `cb021240cdeb68ee748c277f961858ed42cc08cb`: verificação de sintaxe aprovada e 94 testes aprovados, nenhum falho. Nenhuma migração foi aplicada; PR #1 segue draft.


### 11.27 Aprovação humana conectada ao Telegram

Os dois caminhos de confirmação agora passam por `src/appointment-confirmation.js`: o botão do fluxo guiado e a ferramenta da IA consultam a mesma política `staffApprovalCapabilities`. Se `appointment.confirm` não exige aprovação, a reserva continua direta, como antes. Se exige e a infraestrutura necessária está indisponível, ambos falham fechados: não gravam a reserva.

Quando a aprovação está ativa, o serviço cria um registro no Supabase e chama `onPending` para salvar `pendingApprovalId` na sessão **antes** de notificar a equipe. Essa ordem evita que alguém aprove rapidamente e a sessão do cliente seja gravada depois como ainda pendente. Se não for possível salvar a sessão, a solicitação é marcada `notification_failed` e a equipe não é notificada.

Os aprovadores definidos por `TELEGRAM_APPROVAL_ADMIN_IDS` recebem `/aprovar APPROVAL_ID` e `/rejeitar APPROVAL_ID`. Ambos os comandos verificam o ID autorizado e o escopo do negócio; o handler Telegram só revisa pedidos cujo canal é Telegram. A execução recebe a identidade persistida e a chave da aprovação e chama o serviço comum de agendamento. A reivindicação atômica impede dois aprovadores de executar a mesma solicitação. O cliente pode cancelar enquanto a solicitação ainda está pendente; `/start` e mensagens comuns não apagam nem substituem uma aprovação em andamento.

Na conversa por IA, a ferramenta retorna o estado estruturado `pending_approval`; o código responde com uma mensagem fixa de “aguarda aprovação”, sem pedir ao modelo que interprete ou declare o resultado. O modelo não pode anunciar que o agendamento foi confirmado até que um aprovador execute a ação e o resultado seja persistido.

A configuração atual da barbearia continua com `staffApprovalCapabilities: []`, portanto o novo fluxo fica **desativado por padrão**. A infraestrutura só aceita novos pedidos se houver Supabase, aprovadores e um adaptador compatível. Quando Apps Script está configurado, `GOOGLE_APPS_SCRIPT_IDEMPOTENCY_ENABLED=true` é requisito explícito. O endpoint ainda precisa ser atualizado e testado para armazenar a chave atomicamente; devolver a chave na resposta é apenas um reconhecimento de protocolo. Sem essa opção, novos pedidos de aprovação por esse adaptador falham fechados, mas os comandos permanecem disponíveis para rejeitar ou reconciliar registros já existentes.

`.env.example` e o README documentam as variáveis e comandos. Testes em `test/appointment-confirmation.test.js` cobrem o caminho direto, pedido de aprovação, indisponibilidade e isolamento; os testes do serviço de aprovação cobrem persistência antes da notificação e falha ao salvar a sessão; os testes de agendamento e adaptadores cobrem passagem da chave e retries seguros.

**Limites operacionais:** o Telegram é o único canal integrado para revisar aprovações. O Instagram não está conectado a esses comandos. As migrações de escopo de negócio, aprovações e chave idempotente continuam preparadas e **não foram aplicadas**; devem ser validadas e aplicadas na ordem planejada antes de ativar a política em produção. A agenda Google e o Supabase simulados não substituem um teste de integração em ambiente de desenvolvimento. Falhas incertas ficam em `processing` para reconciliação manual.

**Validação:** CI passou no commit `d1d2ddda1e0f1b6291bb33bb114200e014b6c203`: sintaxe aprovada, 102 testes aprovados e nenhum falho. PR #1 continua draft e sem merge.

### 11.28 Modelo omnichannel de clientes — decisão de desenho

A primeira ideia de cadastro, específica para o Telegram, foi descartada como contrato permanente. O identificador do Telegram deve ser uma identidade externa de canal, não a identidade universal do cliente. O desenho aprovado está registrado neste livro e no prompt de continuidade.

O modelo separa três entidades:

1. **Cliente:** cadastro interno escopado por negócio, com `customer_id`, nome, e-mail e telefone.
2. **Identidade externa:** relação entre o cliente e `business_id + channel + channel_account_id + external_user_id`.
3. **Conversa:** estado e histórico da interação, com `conversation_id` além da identidade externa.

Essa separação permite que Telegram, Instagram, WhatsApp e chat web usem o mesmo motor sem presumir que IDs externos sejam equivalentes. Também evita que uma coincidência de nome, e-mail ou telefone una automaticamente duas pessoas. Qualquer vinculação entre canais deverá depender de verificação ou ação administrativa explícita.

O primeiro cadastro no Telegram deverá coletar nome, e-mail e telefone, mas só será implementado depois que o roteamento de `channel_account_id` estiver ligado ao handler. Assim, não haverá um `customers.telegram_chat_id` específico como novo contrato. A migração será aditiva: criar identidades, fazer backfill explicitamente escopado, validar duplicidades e somente depois adaptar sessões e agendamentos.

**Estado da decisão:** aprovada para implementação incremental; nenhum código de cadastro omnichannel foi conectado e nenhuma migração foi aplicada.

**Próxima validação:** executar preflight e migrações em um Supabase de desenvolvimento, sem tocar o ambiente atual, e transformar este desenho em contratos/testes antes de implementar o cadastro no Telegram.

### 11.29 Revisão de compatibilidade com o schema legado

Na preparação da validação das migrações foi encontrada uma falha de ordem: o banco legado pode ter somente `telegram_chat_id` em `conversation_sessions`, mas o preflight consultava `channel` e `channel_user_id` antes de essas colunas existirem. A primeira migração também usava essas colunas sem criá-las.

A migração `202610240001_business_scope.sql` foi corrigida para criar `channel` e `channel_user_id`, preencher o canal legado como `telegram`, copiar `telegram_chat_id` para `channel_user_id` e somente então exigir os campos e recriar a chave composta. O preflight agora usa apenas `telegram_chat_id` e metadados já presentes no schema legado.

Essa correção foi revisada estaticamente, mas ainda não foi executada contra PostgreSQL ou Supabase. O próximo passo continua sendo criar/usar um Supabase de desenvolvimento separado e executar preflight, migrações e postflight nesse ambiente, sem tocar o banco atual.

### 11.30 Projeto Supabase de desenvolvimento

Foi criado o projeto separado `barbearia-chatbot-dev` no Supabase Free, referência `uzfxmkpdjydpnwwtqhqp`, na região `eu-west-1` (West EU/Ireland). O projeto de produção não foi alterado.

O preflight foi executado e confirmou que o projeto novo estava vazio: `public.conversation_sessions` ainda não existia. Nenhuma migração foi aplicada. A carga do schema legado pelo SQL Editor foi interrompida antes de qualquer alteração persistida porque o editor acumulou conteúdo em consultas temporárias e uma execução ficou com erro de sintaxe. A retomada deve usar uma consulta limpa, conferir o texto exibido e só então executar o schema legado, o preflight e as migrações em ordem.

### 11.31 Schema legado e migrações aplicadas no desenvolvimento

Em 25/10/2026, foi criado o schema legado mínimo no projeto Supabase separado `barbearia-chatbot-dev` (`uzfxmkpdjydpnwwtqhqp`, região `eu-west-1`). O preflight anterior confirmou que sessões, clientes e agendamentos estavam vazios.

As três migrações foram executadas em uma consulta limpa e retornaram `Success. No rows returned`: `202610240001_business_scope.sql` adicionou o escopo de negócio/canal e atualizou a exclusão de sobreposição; `202610240002_action_approvals.sql` criou a tabela de aprovações, índice de pendências e RLS; `202610240003_appointment_idempotency.sql` criou `appointments.idempotency_key` e seu índice único por negócio/chave.

A execução ocorreu somente no projeto de desenvolvimento; o ambiente atual do bot não foi alterado. O postflight estrutural ainda não foi concluído/observado porque a sessão autenticada do Supabase expirou e o navegador retornou `OAuth state has expired`. O próximo passo é reabrir o projeto, executar a consulta de verificação de colunas, constraints, índices, RLS e contagens finais, e registrar o resultado sem reaplicar migrações.

### 11.32 Histórico da conversa da IA sem mensagens técnicas

Uma revisão de código em 09/11/2026 encontrou uma falha no motor de conversa. `src/ai.js` gravava como histórico as últimas mensagens do turno, incluindo o prompt de sistema, chamadas de ferramenta (`tool_calls`) e resultados de ferramenta (`role: tool`). No turno seguinte, o histórico era cortado numa posição arbitrária. Quando o corte separava uma chamada do seu resultado, a requisição ficava com uma mensagem `tool` órfã, e a API de chat recusa esse formato com erro 400.

O erro era capturado em `src/index.js` e o cliente recebia “Tive uma instabilidade momentânea”. Como o histórico inválido continuava salvo, **todas as mensagens seguintes falhavam** até `/start` ou `/cancelar` limparem a sessão. Uma simulação com um modelo falso que aplica as mesmas regras da API quebrou em 40 de 40 sequências aleatórias de conversa, geralmente no terceiro turno. Havia também dois desperdícios de tokens: cada resposta era gravada duas vezes, e o prompt de sistema repetia o histórico inteiro dentro de “Estado atual da conversa”.

**Decisão (implementada):** o histórico persistido passa a guardar somente o diálogo em linguagem natural, ou seja, mensagens `user` e `assistant` com texto. `src/conversation-history.js` concentra essa regra:

```js
sanitizeHistory(history);                               // filtra, limita a 12 mensagens e começa pelo cliente
appendTurn(history, { user: text, assistant: reply });  // acrescenta um turno completo
```

Chamadas e resultados de ferramentas continuam existindo dentro do turno, onde o modelo precisa deles, mas não são persistidos. O que precisa sobreviver ao turno já fica no estado estruturado da sessão (`availableSlots`, `pendingStart`, `serviceId`), que o prompt de sistema continua enviando. Isso segue o princípio do capítulo 11.3: o estado estruturado é a fonte confiável; o histórico só dá contexto. O prompt de sistema deixou de incluir o campo `history` do estado.

A leitura também passa por `sanitizeHistory`. Assim, sessões já gravadas no formato antigo, inclusive as que estão travadas, são corrigidas automaticamente no próximo turno, sem migração.

**Trade-off:** o modelo não vê mais os resultados brutos de ferramentas de turnos anteriores. Se uma informação desses resultados for necessária depois, ela deve ser gravada explicitamente no estado da sessão, e não recuperada do histórico.

Para testar o loop sem rede, `answerWithAI` aceita `modelClient` e `sessionStore` opcionais. Em produção, os valores padrão continuam sendo o SDK OpenAI e `src/store.js`; o comportamento de `src/index.js` não muda. Isso também é um primeiro passo para a porta de modelo do capítulo 11.5, mas ainda não a implementa.

`test/conversation-history.test.js` cobre limpeza de histórico legado, limite, início pelo cliente e entrada malformada. `test/ai-history.test.js` executa o loop real de `answerWithAI` com modelo e sessões em memória: 15 turnos com 0 a 3 rodadas de ferramenta, recuperação de sessão corrompida e ausência do histórico no prompt de sistema. O modelo falso valida a sequência com as mesmas regras da API. Com a lógica antiga recolocada temporariamente, os dois primeiros testes falham com “mensagem tool sem tool_calls correspondente”; com a correção, passam.

**Validação local:** `node --check src/index.js` aprovado; `npm test` com 109 testes aprovados e nenhum falho (Node 22). Os dois checks do GitHub Actions passaram no commit `baa60ce` (Node 20): sintaxe aprovada, 109 testes aprovados e nenhum falho.

**Outros riscos encontrados na mesma revisão (propostas, ainda não implementadas):**

1. **Timeout do webhook:** `webhookCallback` do grammY desiste após 10 s por padrão e o Telegram reenvia a atualização enquanto o primeiro processamento continua. Turnos de IA podem passar desse tempo. A confirmação direta (sem aprovação humana) não usa chave idempotente. Proposta: responder rápido ao Telegram, deduplicar por `update_id` e passar `idempotencyKey` também na confirmação direta.
2. **Segredo do webhook falha aberto:** sem `TELEGRAM_WEBHOOK_SECRET`, ou com o valor de exemplo, atualizações forjadas podem se passar por um administrador em `/aprovar` e `/responder`. Proposta: em modo webhook, recusar inicialização sem segredo real.
3. **Confirmação por prefixo:** `isExplicitConfirmation` aceita “sim mas prefiro às 15h”. Proposta: exigir que a mensagem inteira seja a confirmação.
4. **Data sem ano na virada do ano:** “05/01” digitado em dezembro é interpretado como data passada. Proposta: usar o próximo ano quando a data sem ano já passou.

### 11.33 Webhook seguro e confirmação sem duplicidade

Esta etapa trata três riscos registrados na revisão da seção 11.32.

**1. Segredo do webhook obrigatório (implementado).** Comandos como `/aprovar` e `/responder` confiam no `from.id` que vem dentro da atualização. Se o segredo do webhook estiver vazio, qualquer pessoa que descubra a URL pode enviar uma atualização forjada com o ID de um administrador. Antes, a verificação era ignorada quando `TELEGRAM_WEBHOOK_SECRET` faltava, e o `.env.example` sugeria um valor público. Agora `src/webhook-security.js` valida o segredo na inicialização: em modo webhook, o bot não sobe sem valor, com o valor de exemplo, com caracteres fora do formato aceito pelo Telegram ou com menos de 24 caracteres. A comparação passou a ser feita pelo próprio grammY (`secretToken`), em tempo constante.

**2. Timeout sem reentrega (implementado).** O `webhookCallback` do grammY espera 10 s por padrão e, com `onTimeout: 'throw'`, encerra a requisição com erro. O Telegram entende isso como falha e reenvia a atualização, enquanto o primeiro processamento continua rodando. Um turno de IA com várias consultas à OpenAI e à agenda pode passar desse tempo. Com `onTimeout: 'return'`, o servidor responde 200 ao atingir o limite e o handler termina em segundo plano. Como segunda proteção, `ignoreRepeatedUpdates` descarta `update_id` já vistos, guardando os 1.000 mais recentes em memória.

**3. Confirmação direta idempotente (implementado).** Antes, só o caminho com aprovação humana passava chave idempotente à agenda. No caminho direto, dois toques em “Confirmar”, ou duas mensagens “sim”, podiam criar dois eventos. Agora:

- cada resumo apresentado (botão de horário ou ferramenta `selecionar_horario`) gera um `confirmationKey` (UUID) salvo na sessão; repetições da mesma confirmação reutilizam a chave, e uma nova proposta gera outra;
- `src/appointment-confirmation.js` repassa a chave a `bookingService.confirmBooking`. No Google Calendar, a chave vira um ID de evento determinístico (seção 11.26): a segunda inserção recebe conflito e reaproveita o evento existente; no Supabase, o registro usa `upsert` por negócio + chave;
- a chave só é enviada quando a agenda a honra (`calendarSupportsIdempotency`). O Apps Script atual não implementa idempotência, e o adaptador rejeita uma resposta sem eco da chave; por isso, nesse caminho a chave não é enviada;
- uma trava por conversa dentro do processo faz uma segunda confirmação simultânea da mesma conversa retornar `in_progress`, sem executar. A trava também protege o caminho do Apps Script e é liberada mesmo quando a reserva falha.

**Trade-offs e limites.** A deduplicação de `update_id` e a trava de confirmação vivem na memória de um processo: não cobrem reinício nem múltiplas instâncias. Para isso, seria preciso guardar os IDs e a trava no banco, o que fica como evolução. Com o Apps Script sem idempotência, a proteção contra duplicidade entre processos continua dependendo dessa atualização pendente do script. O mínimo de 24 caracteres pode impedir o deploy se o segredo configurado no Render for mais curto. Isso é intencional, mas precisa ser conferido antes do deploy.

`test/webhook-security.test.js` valida o segredo e a deduplicação e executa o handler real do grammY num servidor HTTP local, sem rede externa: segredo errado recebe 401 sem executar handlers; um handler lento recebe 200 antes de terminar e conclui depois; uma reentrega executa o handler uma única vez. Com `onTimeout: 'throw'` recolocado temporariamente, o teste do timeout falha com `Request timed out after 50 ms`. Em `test/appointment-confirmation.test.js`, três casos novos cobrem a chave enviada somente quando suportada, a recusa de confirmação simultânea da mesma conversa (sem bloquear outra conversa) e a liberação da trava após falha. Também foi verificado manualmente que `node src/index.js` em modo webhook não inicia sem segredo nem com o valor de exemplo, e inicia com um segredo aleatório de 64 caracteres.

**Validação local:** 117 testes aprovados, 0 falhas; `node --check src/index.js` aprovado. Os dois checks do GitHub Actions passaram no commit `b92c9a7` (Node 20): sintaxe aprovada, 117 testes aprovados e nenhum falho.

**Pré-requisitos de deploy acrescentados:** `TELEGRAM_WEBHOOK_SECRET` com 24 ou mais caracteres válidos no Render; para o `upsert` por chave no Supabase, a migração `202610240003_appointment_idempotency.sql` aplicada antes do deploy, como já previsto.

**Ainda pendente da revisão:** confirmação aceita por prefixo (“sim mas…”) e data sem ano interpretada no passado na virada do ano.

### 11.34 Confirmação pela mensagem inteira e datas na virada do ano

Estes são os dois últimos ajustes da revisão de 09/11/2026.

**Confirmação explícita (implementado).** `isExplicitConfirmation` verificava só o começo da mensagem. “sim mas prefiro às 15h” passava como confirmação. A regra protege o executor justamente quando o modelo erra, então ela não pode aceitar uma frase que muda a proposta. Ao mesmo tempo, a regra antiga recusava confirmações legítimas com vírgula, como “sim, pode marcar” e “Ok, confirmo.”, porque só aceitava espaço, ponto ou exclamação depois da palavra inicial.

Agora `src/confirmation.js` normaliza acentos, troca pontuação e emojis por espaço e exige que **a mensagem inteira** seja composta de frases de confirmação (`sim`, `confirmo`, `pode marcar`, `tá certo`, `ok`…), com cortesias opcionais (`por favor`, `obrigado`). Cortesia sozinha não confirma. Números, horários, “mas”, “não” e perguntas como “pode ser às 17?” fazem a mensagem não ser confirmação. A mesma função é usada por `src/order-workflow.js`, então pedidos também passam a exigir confirmação pela mensagem inteira.

**Trade-off:** respostas afirmativas fora da lista, como “fechado” ou “bora”, não confirmam. O modelo então pede uma confirmação clara. Preferimos uma pergunta a mais a uma reserva que o cliente não autorizou. A lista pode crescer com exemplos reais de conversa.

**Data sem ano (implementado).** “05/01” digitado em dezembro era lido como janeiro do ano corrente, já passado, e o cliente recebia “Essa data já passou”. `parseDate` agora usa o ano seguinte quando a data sem ano já passou há **mais de 6 meses**, ou quando ela não existe no ano corrente (29/02 fora de ano bissexto). Uma data passada há pouco tempo, como “09/11” digitado em 10/11, continua no passado: provavelmente é erro de digitação, e o cliente deve ser avisado em vez de receber horários de outro ano. Datas com ano explícito não mudam. `parseDate` aceita um relógio opcional (`{ now }`) para testes.

`test/ai-confirmation.test.js` ganhou casos de pontuação, emoji e cortesia aceitos, e de frases que começam afirmando mas alteram ou perguntam. `test/date.test.js` cobre virada do ano, data recém-passada, ano explícito, datas inválidas, 29/02 e palavras relativas com relógio fixo. Com as funções antigas recolocadas temporariamente, 5 desses testes falham.

**Validação local:** 124 testes aprovados, 0 falhas; `node --check src/index.js` aprovado.

**CI:** o workflow do commit `983ddf6` terminou como falha sem criar nenhum job, também na nova tentativa; o arquivo de workflow não mudou. A causa provável está do lado do GitHub, como minutos do Actions esgotados no repositório privado ou instabilidade, mas não foi confirmada. A suíte foi então executada localmente no Node 20.20.2, a mesma versão do CI: `node --check src/index.js` aprovado e 124 testes aprovados, nenhum falho. No commit seguinte, `7da9368` (mesmo código, só documentação), a execução de push rodou normalmente: 124 testes aprovados, nenhum falho. A execução de pull_request do mesmo commit voltou a terminar sem jobs, então a falha é intermitente e do lado do GitHub. Verificar o Actions se o problema persistir.

Com isso, os quatro riscos registrados na seção 11.32 foram tratados. Continuam pendentes o postflight do Supabase de desenvolvimento, a idempotência no Apps Script e a persistência da deduplicação e das travas entre processos.

### 11.35 Postflight estrutural das migrações

O postflight pendente da seção 11.31 precisava verificar colunas, constraints, índices, RLS e contagens. `supabase/checks/business-scope-postflight.sql` só verificava dados, e em várias consultas separadas, mas o SQL Editor do Supabase mostra apenas o resultado da última. Foi criado `supabase/checks/migrations-postflight.sql`: uma única consulta somente leitura com 17 verificações, cada linha com `resultado`, `esperado` e `ok`. Ela cobre colunas de escopo `NOT NULL`, a chave primária composta das sessões, a unicidade de clientes por negócio, a exclusão de sobreposição escopada por negócio, a tabela de aprovações com o estado `cancelled`, os índices de pendências e de idempotência, RLS ligado nas quatro tabelas, ausência de políticas públicas em aprovações, linhas sem `business_id`, sessões duplicadas e agendamentos sobrepostos.

**Validação local em Postgres embutido (PGlite 0.5.16, Postgres 17):** foram aplicados o schema legado da `main`, uma sessão e um agendamento legados, e depois as três migrações na ordem. Todas executaram sem erro, e o postflight retornou `ok = true` nas 17 verificações. Isso também exercitou o **backfill com dados legados**, que o Supabase de desenvolvimento, por estar vazio, não exercitou. No teste contrário, sem a migração `0003`, as verificações 4 e 11 retornaram `ok = false`. O PGlite não é o Supabase: versão, extensões e permissões podem diferir. Por isso, o postflight no projeto `barbearia-chatbot-dev` continua necessário.

### 11.36 Logs sem payload do Telegram

Em 09/11/2026, um token de bot inválido no Render fez o `setWebhook` falhar com `401: Unauthorized`. Como `console.error` recebia o erro completo do grammY, o log do Render gravou o `payload` da chamada, **incluindo o `secret_token` do webhook em texto puro**. O mesmo acontecia em outras falhas: erros de `sendMessage` carregam o texto e o chat ID enviados, e o `BotError` do `bot.catch` carrega a atualização inteira, com a mensagem do cliente.

`src/log-safety.js` oferece `safeError(error)`, que mantém somente campos que descrevem a falha (`name`, `message`, `method`, `error_code`, `description`, `status`, `code`, `type`), o stack trace, a causa de um `BotError` e o `update_id`. Todas as 13 chamadas de log de erro de `src/index.js` passaram a usá-lo. `test/log-safety.test.js` prova, com erros reais do grammY, que o objeto original expõe o segredo e que o resumo não expõe segredo, payload nem mensagem do cliente, mas mantém método, código e descrição.

**Operação:** qualquer segredo que tenha aparecido em log deve ser considerado exposto e trocado. A mesma correção foi levada à `main` pelo PR #3 (seção 11.37).

**Validação local:** 128 testes aprovados, 0 falhas; `node --check src/index.js` aprovado.

### 11.37 Correções levadas à produção e o incidente do token

A produção roda a `main`, que ainda é o MVP inicial, enquanto a refatoração segue na branch `refactor/channel-aware-sessions`. A branch não pode ir para produção antes das migrações do Supabase. Mas dois problemas encontrados na revisão afetavam o bot em uso, e esperar a refatoração inteira deixaria clientes expostos a eles. A decisão foi fazer **backports pequenos**: uma branch criada a partir da `main`, contendo só a correção, com PR próprio. Isso respeita o acordo de não alterar a `main` diretamente e deixa o merge, que dispara o deploy no Render, como decisão da pessoa usuária.

| PR | Correção | Merge |
|---|---|---|
| #2 | Histórico da IA só com diálogo (seção 11.32) | `73257dd` |
| #3 | Logs sem payload do Telegram (seção 11.36) | `f062c96` |

Os módulos novos (`src/conversation-history.js` e `src/log-safety.js`) foram copiados **idênticos** aos da branch, e o script `npm test` foi escrito igual nos dois PRs. Assim os PRs não conflitam entre si, e a futura integração da branch não conflita nesses arquivos. Em `src/ai.js`, `src/index.js` e `package.json`, que divergem bastante, deve-se manter a versão da branch.

**Validação:** contra o `ai.js` da `main`, a simulação de 40 conversas aleatórias passou de 40/40 falhas para 0/40. Um merge local simulado dos dois PRs sobre a `main` não teve conflitos e passou nos 8 testes. A `main` não tem CI. Depois dos merges, o Render fez dois deploys automáticos (15:58 e 16:00), e ambos registraram o webhook sem erro. Até este registro, não houve teste de conversa real.

**O incidente do token.** Ao trocar `TELEGRAM_WEBHOOK_SECRET` no Render, o bot parou de responder. Os logs mostraram `setWebhook` falhando com `401: Unauthorized`. Para a API do Telegram, 401 significa **token do bot inválido**, não segredo errado. O `TELEGRAM_BOT_TOKEN` tinha sido alterado durante a edição das variáveis. Como o código registra o webhook a cada inicialização, sem esse registro o Telegram não entregava nenhuma mensagem. A pessoa usuária corrigiu o token, e o log das 15:53 confirmou `Webhook registrado`.

Desse incidente ficam três lições:

1. **Ler o código de erro de quem respondeu.** O 401 veio da API do Telegram, não do nosso endpoint. Um 401 do nosso webhook indicaria segredo divergente; um 401 do `setWebhook` indica token inválido.
2. **Log não é lugar de payload.** O mesmo erro gravou o `secret_token` em texto puro, o que motivou o PR #3. Um segredo que apareceu em log, ou em captura de tela, deve ser trocado.
3. **Conferir o resultado do deploy, não só o status.** O Render marcou o serviço como "live" mesmo com o webhook não registrado. A linha `Webhook registrado em ...` é a confirmação de que o bot recebe mensagens.

**Pendências:** troca do segredo exposto, se ainda não feita; postflight no Supabase de desenvolvimento (seção 11.35); PR #1 continua draft.

### 11.38 A agenda excluída e o erro escondido

Depois dos hotfixes, o teste em produção ainda mostrava "Tive uma instabilidade momentânea". Os logs tinham dois sinais. Na conversa com IA, aparecia `OpenAI error: { status: undefined, code: undefined, type: undefined }`. Todos os campos vazios indicam que o erro **não veio da API da OpenAI**: ele aconteceu dentro de uma ferramenta e foi rotulado errado. No fluxo por botões, que registra a mensagem real, aparecia `Calendário não encontrado`, vindo do Apps Script.

**Causa:** a agenda do Google usada pelo bot tinha sido excluída. O `CALENDAR_ID` fica **dentro do Apps Script**; a variável `GOOGLE_CALENDAR_ID` do Render não é usada nesse caminho. Uma função temporária listando `CalendarApp.getAllCalendars()` confirmou que a conta não tinha mais nenhuma agenda da barbearia. Foi criada uma agenda dedicada, em vez de usar a principal, porque compromissos pessoais bloqueariam horários de clientes. O `CALENDAR_ID` foi atualizado, e uma nova versão da implantação foi publicada, com a `GOOGLE_APPS_SCRIPT_URL` do Render apontando para a implantação ativa. Às 17:09 o serviço reiniciou sem erros e a pessoa usuária confirmou que o fluxo voltou a funcionar.

**Lições:**

1. **No Apps Script, salvar ou rodar no editor não publica.** O editor executa o código atual, mas o Web App executa a **versão implantada**. É preciso editar a implantação e escolher "Nova versão". Uma "Nova implantação" cria outra URL, que precisa ser copiada para o Render.
2. **Um log que esconde a mensagem atrasa o diagnóstico.** A redação do erro da OpenAI (seção 11.36 e commit `4ef86ef`) é correta para erros da API, mas não pode engolir erros de outra origem. O **PR #4** passa a registrar com `safeError` os erros sem `status` e devolve falhas das ferramentas de consulta ao modelo como `ok: false`. A confirmação continua propagando o erro, porque a reserva pode ter sido criada antes da falha. A branch de trabalho já tinha esse comportamento.
3. **Agendamentos da agenda excluída se perderam.** *Correção posterior (seção 11.39):* a produção não usa Supabase, então não há cópia deles na tabela `appointments`.

**Pendências registradas:** merge do PR #4; troca do `TELEGRAM_WEBHOOK_SECRET` e do `APP_SECRET` do Apps Script, que apareceram em log ou em captura de tela (este último exige atualizar o script, `GOOGLE_APPS_SCRIPT_SECRET` no Render e publicar nova versão); postflight no Supabase de desenvolvimento.

### 11.39 Postflight no desenvolvimento e a produção sem Supabase

**Postflight executado** em 09/11/2026 no projeto `barbearia-chatbot-dev` com `supabase/checks/migrations-postflight.sql`: **16 de 17 verificações ok.** A divergência é a chave primária de `conversation_sessions`: no banco ela é `(business_id, channel, channel_account_id, channel_user_id)`, não `(business_id, channel, channel_user_id)`.

Uma inspeção somente leitura do catálogo mostrou que `conversation_sessions` e `business_action_approvals` têm uma coluna **`channel_account_id text not null`**, e `conversation_sessions` ainda conserva `telegram_chat_id not null`. Essa coluna **não existe em nenhuma migração, branch ou commit do repositório**; ela só aparece nos documentos, como parte do contrato omnichannel futuro (seção 11.28). O banco de desenvolvimento recebeu, portanto, SQL aplicado manualmente fora das migrações versionadas. As tabelas estão vazias.

**Consequência:** o código atual não preenche `channel_account_id` nem `telegram_chat_id` ao gravar sessões pela identidade escopada. Contra esse banco, as gravações de sessão e de aprovação falhariam por violação de `not null`. Antes de testar a branch no desenvolvimento, é preciso escolher: recriar o banco de desenvolvimento a partir do schema legado e das três migrações, ou, se a coluna for desejada, versioná-la como migração e adaptar o código e os testes. Até essa decisão, o desenvolvimento **não** representa o schema do repositório.

**A produção não usa Supabase.** As variáveis do serviço no Render não incluem `SUPABASE_URL` nem `SUPABASE_SERVICE_ROLE_KEY`, e a organização no Supabase só tem `barbearia-chatbot-dev` e um projeto de outro bot. Na produção, as sessões ficam em `.data/sessions.json`, no disco efêmero do Render, que é perdido a cada deploy ou reinício, e nenhum agendamento é registrado em banco: o único registro é o evento na agenda do Google. Por isso, os agendamentos da agenda excluída (seção 11.38) não podem ser recuperados, e não é possível ler o histórico de conversas da produção. Isso também significa que a sequência "migrações antes do deploy" se aplica ao **primeiro** uso do Supabase em produção, não a uma base existente.

### 11.40 Confirmações reais de clientes

No teste em produção de 09/11/2026, o cliente respondeu **"pode sim"** ao resumo do agendamento. A frase não estava na lista de confirmações, e a ferramenta recusou com "a confirmação precisa ser explícita". O modelo mostrou o resumo de novo e só o "ok" seguinte concluiu a reserva. A lista da seção 11.34 também recusaria "pode sim": a regra de mensagem inteira estava certa, mas o vocabulário era curto demais.

`src/confirmation.js` passou a aceitar respostas afirmativas comuns (`pode sim`, `pode`, `claro`, `claro que sim`, `com certeza`, `isso`, `isso mesmo`, `certo`, `perfeito`, `fechado`, `beleza`, `combinado`, `confirma`, `okay`). Para compensar a lista maior, **qualquer mensagem com "?" deixa de ser confirmação**: "está certo?" e "confirma?" são perguntas. As recusas anteriores continuam valendo, como "sim mas prefiro às 15h", "sim 17" e "não".

**Lição:** um vocabulário de confirmação precisa vir de conversas reais. A produção não guarda histórico (seção 11.39), então exemplos como este dependem de a pessoa usuária relatar o teste. Persistir conversas em produção tornaria essa calibração contínua.

**Validação local:** 130 testes aprovados, 0 falhas. A correção foi levada à `main` por PR próprio.

### 11.41 Confirmar com botão

Depois do caso "pode sim" (seção 11.40), a pessoa usuária questionou o uso de uma lista de frases, já que a IA entende o contexto. A resposta tem duas partes. A IA de fato interpretou "pode sim" e chamou a ferramenta. A lista é uma checagem do executor, para que o efeito externo não dependa só do modelo que conduz a conversa: erro de interpretação, instrução maliciosa do cliente ou uma ferramenta chamada sem pedido explícito. O problema era a forma da checagem, não a existência dela.

Foram avaliadas três opções: (1) só a lista, que é frágil; (2) uma segunda chamada de IA classificando a resposta do cliente em `confirma / recusa / quer mudar / não está claro`, que é flexível mas tem custo e latência por confirmação; (3) **botões**. **Decisão aprovada pela pessoa usuária:** botões como caminho principal e a lista como alternativa para quem digitar. A classificadora fica como evolução, se a lista continuar falhando em casos reais.

**Implementação:**

- `src/confirmation-buttons.js`: `confirmationKeyboard(key)` monta **[Confirmar agendamento] [Escolher outro]**, com o botão de confirmar carregando `confirm:yes:<confirmationKey>` (48 de 64 bytes permitidos). `pendingProposal(session)` reconhece a proposta aguardando o cliente nos dois fluxos (`start` no guiado e `pendingStart` na IA). `isCurrentProposal` exige que a chave do botão seja a da proposta atual.
- `src/index.js`: o fluxo guiado usa os botões com chave; a resposta da IA ganha os mesmos botões sempre que a sessão tem uma proposta pendente; o handler de confirmação aceita as duas origens. Um toque num resumo antigo, ou num botão antigo sem chave, recebe "Esse resumo não vale mais" e **não** confirma o horário de outra proposta.
- `src/ai.js`: a instrução avisa o modelo de que o resumo vai com botões.

**Por que a chave no botão:** antes, "Confirmar" confirmava o que estivesse na sessão no momento do toque. Se o cliente escolhesse outro horário e depois tocasse no botão de uma mensagem anterior, confirmaria o novo horário achando que era o antigo. Com a chave, o toque confirma exatamente a proposta que a mensagem mostrava, ou nada.

`test/confirmation-buttons.test.js` cobre o teclado, o limite de bytes, a leitura da chave, botões antigos sem chave, as duas origens de proposta, a ausência de proposta durante a aprovação da equipe e a recusa de resumo antigo. O handler do Telegram não tem teste automatizado, porque `src/index.js` inicia o servidor ao ser importado; a lógica de decisão ficou no módulo testado.

**Validação local:** 135 testes aprovados, 0 falhas; o bot inicia em modo webhook com segredo válido.

**Backport para a produção (PR #6).** Ao levar os botões para a `main`, apareceu uma lacuna antiga: o handler "Confirmar" do fluxo guiado da produção gravava na agenda **sem revalidar a disponibilidade**, enquanto o caminho por texto da IA revalidava. Ligar os botões à IA sem corrigir isso tornaria a confirmação por botão menos segura que a digitada. O PR #6 também revalida o horário imediatamente antes de gravar (se foi ocupado, mostra os horários livres do dia) e ignora um segundo toque enquanto o primeiro grava. Na branch de trabalho isso já era feito por `bookingService.confirmBooking` e pela trava de `appointment-confirmation`. O PR passou em 22 testes e o bot inicia; o handler do Telegram ainda depende de teste manual após o deploy.

### 11.42 Meus agendamentos com a agenda como fonte da verdade

**Decisão (aprovada):** a agenda do Google continua sendo a fonte da verdade dos agendamentos. Três opções foram avaliadas: (A) ler os agendamentos do cliente direto na agenda; (B) Supabase como fonte e agenda como cópia; (C) só Supabase. A pessoa usuária escolheu **A**. Em B, alterações feitas pelo barbeiro no Google Agenda não voltariam ao banco sem sincronização nos dois sentidos, e o cliente veria agendamentos já cancelados. Em C, o barbeiro perderia o app de agenda, e seria preciso construir um painel. O Supabase em produção continua útil para conversas e histórico, mas não como agenda.

**Como identificar o cliente no evento.** Antes, a descrição do evento continha `Chat ID: <id>`. A pessoa usuária perguntou se isso era um problema de segurança. O Chat ID não é credencial, mas é dado pessoal (LGPD), fica visível para quem vê os detalhes da agenda e, se usado para busca, poderia ser copiado por quem edita a agenda para "atribuir" um evento a outra pessoa. A solução adotada:

- `src/customer-tag.js`: `customerTag(identity, secret)` = HMAC-SHA256 de `businessId
channel
externalId` com `CUSTOMER_TAG_SECRET`. Sem a chave, não se deriva o ID nem se gera a etiqueta de outro cliente. Sem chave configurada, a função devolve `null` e a consulta fica desativada.
- O evento recebe as **tags privadas** `customerTag` e `serviceId` (`CalendarEvent.setTag` no Apps Script, `extendedProperties.private` na API), que não aparecem na interface da agenda. A descrição passou a ser só "Agendamento criado pelo assistente virtual. Cliente: <nome>.".
- A busca usa somente a tag. A agenda foi recriada em 09/11/2026 (seção 11.38), então não há eventos antigos que dependam da descrição.

**Componentes:**

- `apps-script/Code.gs`: grava as tags em `createBooking`; nova ação `listCustomerBookings` (valida tag de 64 hexadecimais e filtra `getEvents` por `getTag('customerTag')`).
- `src/calendar.js`: `listCustomerBookings` nos dois caminhos; no Google API direto, usa `privateExtendedProperty: customerTag=<tag>`.
- `src/booking-service.js`: `listUpcomingBookings` filtra eventos já terminados, ordena e resolve o nome do serviço pelo catálogo do negócio.
- Nova capacidade `appointment.list` (`src/business-config.js` e configuração da barbearia), ferramenta `consultar_meus_agendamentos` em `src/ai.js` e comando `/meusagendamentos` em `src/index.js`. A instrução "essa consulta ainda não está disponível" foi substituída.
- Ao escolher um horário ocupado **pelo próprio cliente**, a ferramenta responde que ele já tem aquele horário marcado, em vez de "indisponível". Era o segundo ponto relatado no teste de produção.

**Operação:** `CUSTOMER_TAG_SECRET` precisa estar no Render **antes** do deploy e **não pode mudar** depois de usada; com outra chave, os eventos marcados deixam de aparecer para o cliente, embora continuem na agenda. O Apps Script precisa receber a nova versão do `Code.gs` e ser publicado como nova versão da implantação existente (seção 11.38).

**Testes:** `test/customer-tag.test.js` (estabilidade, ausência do ID, variação por negócio, canal, contato e chave, desativação sem chave); `test/customer-bookings.test.js` (ordem, filtro de passados, nome do serviço, recusa sem tag ou sem adaptador, repasse da tag na reserva); `test/apps-script.test.js` executa o `Code.gs` real numa VM do Node com `CalendarApp` falso (tags gravadas, descrição sem Chat ID, listagem só dos eventos do cliente, ignorando bloqueios pessoais, recusa de tag malformada e de segredo errado).

**Validação local:** 144 testes aprovados, 0 falhas; o bot inicia e avisa no log quando `CUSTOMER_TAG_SECRET` falta.

**Implantação em produção (09/11/2026).** O PR #7 foi mesclado (`87e7cae`). O primeiro teste falhou com `unknown_action` no log: o Apps Script publicado tinha as funções novas, mas faltava no `doPost` a linha que encaminha `listCustomerBookings`. Depois de corrigir e publicar uma nova versão, a listagem funcionou. Lição: o log `unknown_action` indica sempre um `doPost` desatualizado ou uma versão não publicada.

### 11.43 Cancelamento pelo próprio cliente

**Pedido:** depois de "meus agendamentos", o cliente precisa conseguir desmarcar.

**Desenho:**

- **Dois toques.** `/meusagendamentos` mostra um botão "Cancelar <serviço> · dd/mm hh:mm" por agendamento. O toque relê a agenda e pergunta "Cancelar este agendamento?" com [Sim, cancelar] e [Manter]. Nada é apagado no primeiro toque.
- **A agenda decide quem pode cancelar.** O botão carrega o ID do evento (o iCalUID do Apps Script cabe nos 64 bytes de `callback_data`). A ação `cancelCustomerBooking` do Apps Script só apaga se a tag `customerTag` do evento for a do cliente e se o horário ainda não começou. Evento inexistente e evento de outra pessoa dão a mesma resposta (`not_found`), então um botão forjado não cancela nem revela evento alheio. No caminho Google API, a mesma verificação usa `extendedProperties.private`.
- **A IA não cancela.** A ferramenta `oferecer_cancelamento` só pede ao canal, pelo objeto `effects`, que mostre os botões depois da resposta. Cancelar é efeito externo irreversível e fica fora do alcance do modelo, como a confirmação de agendamento (seção 11.41).
- **`/cancelar` corrigido.** Antes respondia "Agendamento cancelado" mas só limpava a conversa, e o cliente podia achar que tinha desmarcado. Agora diz que interrompeu o agendamento em andamento e lista os horários marcados com os botões.
- **Supabase**, quando configurado: o registro em `appointments` é marcado `cancelled`. Uma falha ali é só registrada no log, porque a agenda, que é a fonte da verdade, já foi alterada.
- Toque duplo em "Sim, cancelar" é ignorado enquanto o primeiro processa (`cancellingEvents`); um toque repetido depois disso recebe `not_found`.

**Entrega:** PR #8 (`feat/cancel-booking-main` → `main`), feito primeiro na produção a pedido da pessoa usuária. Testes: `Code.gs` em VM (só o dono cancela; evento já iniciado é recusado; segunda tentativa dá `not_found`), ponta a ponta `calendar.js` → HTTP → `Code.gs` e botões dentro do limite. 36 testes aprovados (Node 22 e 20); a mutação que remove a checagem da tag derruba 2 testes. **Pendente:** portar para esta branch como capacidade `appointment.cancel` no runtime do negócio.

**Ajuste após o primeiro teste.** A pessoa usuária testou antes do merge, ainda com o código antigo. A IA inventou "Você confirma o cancelamento?" sem ter ferramenta para agir e, ao receber "confirmo, pode cancelar", entrou em loop até a mensagem genérica "Estou consultando a agenda. Pode me dizer novamente qual horário prefere?". Só mostrar botões não basta: o cliente espera concluir pela conversa. O PR #8 passou a ter o mesmo padrão da confirmação de agendamento. `preparar_cancelamento` escolhe o agendamento (pelo `booking_id` devolvido por `consultar_meus_agendamentos`, ou o único existente) e grava `pendingCancellation` na sessão; a resposta já leva [Sim, cancelar] [Manter]. `confirmar_cancelamento` só age sobre pedido preparado em turno anterior (até 30 min) e com resposta explícita (`isExplicitCancellation`: vocabulário da confirmação mais "pode cancelar", "cancela", "desmarca"; perguntas nunca valem). "Pode cancelar" nunca confirma agendamento novo. O fallback do loop agora diz "Desculpe, me enrolei aqui. Pode me dizer de novo o que você precisa?". Os testes reproduzem a conversa real com modelo falso (`answerWithAI` aceita `client`). Um teste de mutação revelou um defeito na agenda falsa, que reaproveitava IDs depois de apagar eventos; com IDs únicos, as mutações das travas de turno anterior, resposta explícita e etiqueta derrubam testes. 39 testes aprovados.

**Operação:** antes do deploy, publicar nova versão do Apps Script com `cancelCustomerBooking`. Sem ela, o cancelamento falha com `unknown_action` e nada é apagado.

**Segundo ajuste (PR #9).** Em produção, o cancelamento pelo botão funcionou, mas por texto não: a IA preparava o pedido corretamente e, a cada "sim, confirmo" ou "sim, pode cancelar", chamava `preparar_cancelamento` de novo em vez de `confirmar_cancelamento`. Lição: uma resposta curta a uma pergunta do próprio sistema não precisa passar pelo modelo. Com um pedido pendente, um "sim" explícito (`isExplicitCancellation`) ou um "não" explícito (`isExplicitKeep`) é decidido antes da IA, pelo mesmo caminho do botão (`src/cancellation.js`, com trava por evento); outras mensagens seguem para a IA, e o turno entra no histórico. Uma proposta de agendamento nova limpa o pedido de cancelamento, para que o "sim" seguinte valha para ela. Os testes de fluxo passaram a usar um diretório temporário: um `.data/sessions.json` de execuções anteriores mascarava resultados. 42 testes aprovados. Na branch de trabalho, o mesmo princípio vale para a capacidade `appointment.cancel` quando for portada.

### 11.44 Datas: o modelo não faz aritmética de calendário

**Incidente (09/11/2026, segunda-feira).** "Quero cortar o cabelo na próxima sexta" recebeu "sexta-feira, dia 10/11", que é uma terça. Depois da objeção do cliente, o bot sugeriu 17, outra terça. O prompt só tinha "Hoje é 09/11/2026", e o modelo deduzia o dia da semana sozinho. Na branch de trabalho, `parseDate` já é testado com "agora" fixo (seção 11.34), mas o prompt tem a mesma fragilidade.

**Correção (PR #10, `main`):** o prompt informa o dia da semana de hoje e lista os próximos 14 dias com dia da semana (`upcomingDaysTable`). Ele instrui a nunca calcular datas de cabeça e a citar sempre o dia da semana junto da data, para o cliente perceber um erro na hora. `parseDate` passou a entender "próxima sexta", "sexta que vem", "nesta sexta-feira" e "próximo sábado" (próxima ocorrência do dia). `test/date.test.js` fixa "agora" na segunda do incidente. 45 testes aprovados.

**Princípio:** o modelo interpreta a intenção; o calendário é resolvido por código ou entregue pronto no contexto. **Pendente:** levar a tabela de dias para o prompt da branch de trabalho.

### 11.45 Branch alinhada com a produção (10/11/2026)

O que foi para o `main` nos PRs #8 a #10 foi trazido para esta branch dentro da arquitetura de runtime e capacidades:

- **Capacidade `appointment.cancel`** (`src/business-config.js` e configuração da barbearia). Sem ela, as ferramentas `preparar_cancelamento` e `confirmar_cancelamento` não aparecem para o modelo, e `/meusagendamentos` lista sem botões.
- **Agenda:** `cancelCustomerBooking({ customerTag, eventId }, runtime)` nos dois caminhos (Apps Script e Google API), com `BookingCancellationError` (`not_found`, `already_started`); `bookingService.cancelBooking` resolve o nome do serviço pelo catálogo do negócio. O registro auxiliar no Supabase é marcado `cancelled` com escopo de negócio (`markCancelled` no repositório).
- **`src/cancellation.js`:** serviço único de cancelamento (`createCancellationService`) usado pelos botões, pela resposta digitada e pela IA, com trava por negócio e evento. Com pedido pendente (até 30 min), "sim" ou "não" explícitos são decididos antes da IA (seção 11.43).
- **Proposta nova limpa o pedido de cancelamento**, na IA e no fluxo guiado.
- **Datas:** tabela dos próximos 14 dias com dia da semana no prompt (`upcomingDaysTable(runtime, now)`), regra de nunca calcular datas de cabeça e `parseDate` com "próxima sexta", "sexta que vem" e variações (seção 11.44).
- **Fallback do loop** sem falar em horário.
- **Supabase auxiliar:** falha ao gravar `appointments` depois de o evento existir só vai para o log (mesma correção do PR #12 no `main`).

**Testes:** `test/cancellation-flow.test.js` (ponta a ponta com o `Code.gs` real via HTTP e modelo falso: preparar pela conversa e cancelar com "sim, confirmo" sem o modelo; recusa no mesmo turno; botão forjado de outro cliente; "não" mantém; proposta nova invalida o pedido), `test/cancel-buttons.test.js`, casos novos em `test/date.test.js`, `test/apps-script.test.js` e `test/ai-confirmation.test.js`. 157 testes aprovados (Node 22 e 20). Mutações que removem a checagem da etiqueta, a exigência de turno anterior, a limpeza do pedido por proposta nova e a exigência de resposta explícita derrubam testes.

### 11.46 Supabase ligado em produção (10/11/2026)

A produção passou a guardar sessões no Supabase, para que um deploy ou a hibernação do plano gratuito do Render não apague conversas em andamento. Ordem seguida:

1. **Supabase auxiliar não derruba agendamento** (PR #12): falha ao gravar `appointments` depois de o evento existir só vai para o log.
2. **Node 22 ou superior** (PR #14): o `supabase-js` exige WebSocket nativo; no Node 20 a criação do cliente falha com "native WebSocket not found". O `package.json` declara `engines` e o CI testa em 22 e 24.
3. **Projeto separado do desenvolvimento**, com o `schema.sql` do `main`. O banco de desenvolvimento usa o schema da branch; os dois não são intercambiáveis.
4. **Chaves só no Render** (`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`); a chave `anon`/`publishable` não serve, porque as tabelas têm RLS sem políticas.

Erro comum no SQL Editor: colar o caminho `supabase/schema.sql` em vez do conteúdo do arquivo gera `syntax error at or near "supabase"`.

### 11.47 Testes manuais em produção e correções (10/11/2026, noite)

Testes feitos pelo Telegram Web, com o Render e o Supabase de produção abertos ao lado.

**O que deu errado na ativação do Supabase e por quê:**

- **Variáveis cadastradas como "Secret Files" no Render.** Secret Files viram arquivos em `/etc/secrets`; o bot só lê variáveis de ambiente. Sem `SUPABASE_URL`, o `store.js` caía no arquivo local, que some a cada deploy: a sessão não sobrevivia, sem nenhum erro no log. Conferência: em Environment, as duas chaves precisam aparecer em **Environment Variables**.
- **Projeto de produção sem tabelas.** O `schema.sql` não chegou a rodar (primeiro foi colado o caminho do arquivo; depois o Run não foi concluído). Assim que as variáveis ficaram certas, toda mensagem falhou com `Could not find the table 'public.conversation_sessions'`. Para um projeto novo, foi usado o schema do `main` com a exclusão `appointments_no_overlap` criada dentro do `create table`, sem o `drop constraint` que dispara o aviso de operação destrutiva do SQL Editor.
- **Lição:** depois de ligar um banco, conferir com uma consulta de leitura (`information_schema.tables`) antes de dar o deploy por encerrado.

**Defeitos encontrados e corrigidos no `main`:**

- **PR #15 — erro de handler derrubava o bot e vazava o token.** Em modo webhook o grammY não usa `bot.catch`: o `BotError` subia até o Node, que imprimia o objeto inteiro (com `api.token`) e encerrava o processo. Entre 20:43 e 21:05 o bot ficou sem responder. Agora `catchHandlerErrors()` é o primeiro middleware (log com `safeError` e `update_id`, aviso ao cliente) e `createTelegramWebhookHandler()` captura o resto e responde 200.
- **PR #16 — "sim, confirmo" digitado dependia do modelo.** O modelo respondeu "foi confirmado" sem chamar `confirmar_agendamento`; nada foi gravado e os botões continuaram na tela. Agora `src/booking-confirmation.js` é o caminho único do botão e do texto, e uma confirmação explícita de proposta pendente é decidida antes da IA (mesmo padrão do cancelamento, seção 11.43).

**Validado depois do deploy:** sessão sobrevive a deploy; datas na tabela de dias; confirmação por botão e por texto gravam na agenda; cancelamento digitado remove o evento e marca `cancelled` no Supabase.

**Observado, ainda sem correção:**
- "sexta que vem" virou 13/11 num teste e 20/11 em outro, no mesmo dia (terça, 10/11). O prompt define "sexta" e "próxima sexta", mas não "que vem"; a regra precisa ser única e testada.
- O modelo às vezes responde com Markdown (`**Serviço:**`), que o Telegram mostra cru.

### 11.48 Regra de "sexta que vem" e correções levadas para a branch (10/11/2026)

**Regra definida pelo dono da barbearia:** "sexta", "nesta sexta", "próxima sexta" e "sexta que vem" significam a sexta desta semana, ou seja, a primeira depois de hoje (numa sexta, a da semana seguinte). Na dúvida, perguntar a data exata.

**Como a regra é aplicada (PR #17 no `main`):**
- A ferramenta `consultar_horarios` pede a expressão do cliente para dias da semana; quem resolve é `parseDate`, e não o modelo. DD/MM só quando o cliente disser a data.
- `parseDate` devolve `null` para "semana que vem", "sexta da semana que vem", "a outra sexta" e "daqui a 15 dias"; o prompt manda perguntar a data nesses casos.
- `plainText()` (`src/plain-text.js`) tira `**`, `__`, crases e `#` da resposta do modelo antes de enviar e de gravar no histórico.

**Branch `refactor/channel-aware-sessions`:** recebeu os PRs #15, #16 e #17.
- #15: `src/webhook-security.js` e testes iguais aos do `main`; `catchHandlerErrors()` é o primeiro middleware.
- #16: `src/proposal-confirmation.js` (`createProposalConfirmation`) é o caminho único do botão "Confirmar" e do "sim" digitado, sobre o `appointmentConfirmation` (inclui aprovação da equipe). O botão ficou com poucas linhas; o texto é decidido antes da IA. Com aprovação pendente, um "sim" digitado não faz nada (dupla proteção: `pendingProposal` já devolve `null` nesse caso).
- #17: mesmas mudanças de prompt, ferramenta, `plainText` e testes de data.
- 168 testes aprovados. Mutações que removem a exigência de confirmação explícita, a limpeza da sessão após confirmar e a chamada a `plainText` derrubam testes.

### 11.49 Datas resolvidas antes do modelo (12/11/2026)

**O que aconteceu:** depois do PR #17, numa quinta (12/11), "quero marcar um corte na sexta que vem" recebeu "A próxima sexta é dia 20/11/2026" (certo: 13/11). O modelo respondeu sem chamar ferramenta, puxado pelo histórico da conversa de 10/11, em que outra "sexta que vem" tinha virado 20/11. A regra no prompt e na descrição da ferramenta não alcança uma resposta dada sem ferramenta.

**Correção (PR #18 no `main`, portada para a branch):** `src/date-mentions.js` encontra na mensagem do cliente expressões de dia da semana, "hoje" e "amanhã", resolve cada uma com `parseDate` e acrescenta uma nota de sistema só para aquele turno ("na sexta que vem" = sexta-feira, 13/11/2026), com a instrução de usá-la mesmo que o histórico diga outra coisa. Expressões ambíguas ("sexta da semana que vem", "na outra sexta", "semana que vem", "daqui a 15 dias") vão na nota com a instrução de perguntar a data exata. A nota não entra no histórico.

**Validado no Telegram (11:40):** "sexta que vem" virou 13/11 com o histórico ainda mostrando 20/11; "sexta da semana que vem" fez o bot pedir a data exata.

**Princípio reforçado:** tudo que é cálculo (datas, disponibilidade, confirmação) fica no código; o modelo recebe resultados prontos e só conduz a conversa.

### 11.50 Troca de segredos e a armadilha da versão do Apps Script (12/11/2026)

**O que foi trocado:** `TELEGRAM_BOT_TOKEN` (via `/revoke` no BotFather; o antigo tinha vazado no log em 10/11), `TELEGRAM_WEBHOOK_SECRET` (só no Render; o bot o registra no Telegram com `setWebhook` a cada partida) e `APP_SECRET` do Apps Script junto com `GOOGLE_APPS_SCRIPT_SECRET` no Render.

**Sintoma:** depois da troca, toda consulta à agenda falhava com `Error: unauthorized` (`calendar.js`), e o bot respondia "não consegui consultar seus agendamentos". Telegram e webhook funcionavam.

**Causa:** o código com o segredo novo estava salvo no editor, mas a implantação ativa do Web App continuava na Versão 5 (9/11). Clicar em "Implantar" sem trocar a Versão para "Nova versão" não publica nada. A URL e o valor no Render estavam corretos.

**Como trocar o segredo do Apps Script:** editar `APP_SECRET` → salvar → Implantar → Gerenciar implantações → lápis → **Versão: Nova versão** → Implantar (a URL não muda) → mesmo valor em `GOOGLE_APPS_SCRIPT_SECRET` no Render, sem aspas nem espaços. Testar com "quais meus agendamentos?" no Telegram.

**Diagnóstico rápido:** `unauthorized` no log = segredo diferente entre Render e a versão *publicada* do script; olhar primeiro a versão e a data em Gerenciar implantações.

### 11.51 Preparação da migração da produção (13/11/2026)

- **`main` mesclado na branch** (`8ba91fc`): os PRs #2 a #18 já tinham sido copiados à mão, então os conflitos ficaram com o lado da branch. Os módulos que só existiam no `main` (`booking-confirmation.js`, `telegram-customer-tag.js`) e o teste deles saíram, porque a branch usa `proposal-confirmation.js` e a etiqueta do runtime. O PR #1 ficou sem conflitos; 173 testes.
- **Plano:** `docs/plano-migracao-producao.md`, com ensaio no dev, cópia de segurança, variáveis, janela de troca, roteiro de teste e volta atrás.
- **Decisões:** as migrações e o deploy precisam trocar juntos (o `main` usa `onConflict: telegram_chat_id`; a branch lê `business_id`), por isso uma janela curta à noite. A volta atrás não desfaz o banco: tira `SUPABASE_URL` e reverte o merge. A etiqueta do cliente é a mesma nas duas versões, então os agendamentos antigos continuam listados. O Apps Script não muda e a idempotência continua desligada.

### 11.52 Produção migrada para a arquitetura nova (13/11/2026)

**Como foi:** ensaio no dev com `supabase/checks/migration-rehearsal.sql` (17/17 OK, tudo desfeito no fim) → pré-verificação somente de leitura na produção (esquema igual ao do `main`; 0 sessões, 0 clientes, 4 agendamentos, 1 ativo) → cópia de segurança no schema `backup` (fora da API; tabelas `*_20261113`) → migrações 0001–0003 → verificação final 17/17 `true` → merge do PR #1 (`6f0d198`) → deploy no ar às 11:06:57.

**Testado no Telegram (11:07–11:11):** agendamento antigo (feito pelo código anterior) listado, o que prova que a etiqueta é compatível; "sexta que vem" numa sexta virou 20/11; confirmação digitada criou o evento; cancelamento pelos botões; "sexta da semana que vem" virou pergunta; `/humano` avisou o atendente e `/retomar` devolveu ao bot. Nenhum erro no log.

**Detalhes que apareceram:**
- O SQL Editor do Supabase pergunta se as tabelas novas devem ser criadas com RLS: escolher "com RLS".
- O comando `gh pr ready ... && gh pr merge ...` quebrou em duas linhas ao colar no `!`; só o `ready` rodou.
- A proteção do Claude Code bloqueia o Run no SQL Editor de produção, inclusive leitura: o SQL fica pronto no editor e a pessoa usuária clica.

**A partir daqui:** `main` é a arquitetura nova; correções vão em PRs pequenos direto para o `main`, sem cópia para outra branch.

### 11.53 Proposta como pergunta e falhas sem "um momento" (13/11/2026)

**Sintomas:** (1) antes da confirmação, o modelo escrevia "Agendei seu corte..."; (2) com a agenda fora do ar (12/11), respondia "Vamos tentar novamente... Um momento, por favor" e não voltava, porque o bot só fala quando a pessoa escreve.

**Achado na migração:** a branch tinha perdido a proteção do PR #4. Uma exceção numa ferramenta (por exemplo, `consultar_meus_agendamentos` com o Apps Script recusando o segredo) derrubava a resposta inteira para a mensagem genérica de erro.

**Correção:**
- O laço de ferramentas em `answerWithAI` volta a capturar exceções: registra `Falha na ferramenta ...` com `safeError` e entrega ao modelo `{ ok: false, systemFailure: true, message: TOOL_FAILURE_MESSAGE }`. `confirmar_agendamento` continua propagando, porque a reserva pode ter sido criada antes da falha.
- `consultar_horarios` não repassa mais o erro cru (como "unauthorized") ao modelo.
- `TOOL_FAILURE_MESSAGE` manda pedir desculpas e pedir para tentar de novo em alguns minutos, proibindo "um momento" e promessas de voltar.
- `selecionar_horario` devolve `PROPOSAL_NOT_BOOKED_MESSAGE`: nada foi agendado; apresente como pergunta ("Posso agendar...?").
- As mesmas regras entraram nas "Regras do motor" do prompt.

**Testes:** dois em `test/cancellation-flow.test.js`, com o Apps Script falso recusando o segredo. 175 testes; as três mutações (sem aviso na proposta, sem captura, erro cru) derrubam testes.

**Limite:** a redação final continua sendo do modelo; o código garante só o que ele recebe e o que nunca acontece sem confirmação.

### 11.54 Fechamento da fase (13/11/2026)

- **Erro do pedido "segunda" (00:34, código antigo):** não houve falha técnica (nenhum "Falha na ferramenta" no log). A ferramenta recusou os dados que o modelo mandou. Com o código atual, a mesma conversa ("Eu quero cortar o cabelo segunda", "Sim") lista os horários de 16/11 e tira 13:00–14:00 por causa do evento antigo das 13:30. Encerrado.
- **README:** seções duplicadas de "Meus agendamentos" unificadas. Ficaram registradas as lições da fase: o cancelamento por conversa exige um "sim" explícito; o Apps Script só usa um código novo depois de "Nova versão"; no SQL Editor se cola o conteúdo do `schema.sql`, não o caminho; o Supabase entra no Render como Environment Variables, não Secret Files.
- **Cópia de segurança:** `supabase/checks/drop-backup-20261113.sql` apaga o schema `backup`; rodar depois de 20/11 se tudo seguir estável.
- **Branches:** as 21 branches remotas (PRs #1–#20 e a `master` do commit inicial) estão inteiras no `main`. A exclusão ficou com a pessoa usuária, porque a proteção do Claude Code bloqueou o comando.

**Estado ao fim da fase:** produção na arquitetura por negócio e canal (`main`), segredos trocados, testes no Telegram passando, 175 testes automáticos. Próxima fase: novos recursos (aprovação da equipe, outro negócio ou canal).

### 11.55 Token do bot mascarado nos logs (14/11/2026)

No agente de pedidos, irmão deste projeto, um `ETIMEDOUT` no `setWebhook` gravou o token do bot no log do Render. Os erros de rede trazem a URL da chamada, e a URL da API do Telegram contém o token (`api.telegram.org/bot<token>/...`). O `safeError` daqui é o mesmo e copiava `message` e `stack` sem filtro. Agora todo texto registrado passa por `redactSecrets`, que troca `bot<números>:<token>` por `bot<token>`, e `safeError` também segue `cause`, além de `error`. Não há sinal de que o token deste bot tenha aparecido no log; se aparecer um erro de rede do Telegram no log antigo do Render, troque o token no BotFather. 176 testes.

### 11.56 Canal Instagram pela vitrine (15/11/2026)

A conta @ia_paranegocio apresenta os dois agentes (repositório `vitrine-instagram`). O Meta entrega as mensagens à vitrine, que repassa ao agente escolhido. No Telegram nada muda.

- **Porta (`src/instagram-channel.js`):** `POST /channels/instagram/messages` com o cabeçalho `x-vitrine-secret` (`VITRINE_AGENT_SECRET`, com 24+ caracteres e o mesmo valor da vitrine e do agente de pedidos). Sem ele, recusa tudo. A identidade usa o canal `instagram` mais o ID do Instagram; a sessão vai para `conversation_sessions` com `telegram_chat_id` nulo, o que o schema já permite.
- **Mesmas regras do Telegram:** mesma IA (`answerWithAI`). "Sim" a uma proposta e "sim/não" a um cancelamento são decididos pelo código antes da IA. O botão Confirmar só vale para a proposta atual. Cancelar exige dois toques. Os botões viram respostas rápidas do Instagram, com títulos de até 20 caracteres: "Confirmar", "Escolher outro", "Sim, cancelar", "Manter", "Cancelar dd/mm hh:mm".
- **Comandos digitados, sem barra:** "meus agendamentos", "humano" e "start"/"começar". "Humano" orienta a usar "Trocar agente" → "Falar conosco" da vitrine; o `/responder` da equipe continua só no Telegram. Sem a IA configurada, a porta responde "indisponível", porque o fluxo guiado por botões de serviço e data é só do Telegram.
- **Limite conhecido:** o executor de aprovação da equipe aceita só o Telegram. Hoje a política da Barbearia Clássica não exige aprovação, então o Instagram confirma direto na agenda.
- **Antes do teste ponta a ponta:** a vitrine respondia 429 ao chamar este serviço, porque a porta não existia. A vitrine também passou a acordar os agentes pelo Supabase (livro da vitrine, 5.5).

Testes: 10 novos (186 no total).

### 11.57 Banco de produção e teste pelo Instagram (15/11/2026)

- **Falha no primeiro teste (10:57):** a IA respondeu "instabilidade". O log mostrou `null value in column "telegram_chat_id" of relation "conversation_sessions"`: o banco de produção foi criado antes da migração que deixa esse campo opcional, e a sessão do Instagram não tem ID do Telegram. A chave primária já era `(business_id, channel, channel_user_id)`.
- **Correção no banco de produção** (`barbearia-chatbot-prod`), aplicada pelo Claude com autorização explícita da pessoa usuária: `alter table public.conversation_sessions alter column telegram_chat_id drop not null;`, igual à linha 26 do `supabase/schema.sql`. O Telegram continua preenchendo o campo. Em `appointments`, `telegram_chat_id` continua obrigatório e recebe o ID do canal (no Instagram, o ID do Instagram).
- **Teste ponta a ponta (11:05, Direct do @robsonlouro para o @ia_paranegocio):** menu → 1 → "Corte masculino, terça 17/11 às 10h" → disponibilidade → "sim" → proposta → "sim, confirmo" → "Agendamento confirmado!". Depois, "meus agendamentos" listou o horário, "quero cancelar o corte de terça" pediu confirmação e "sim, pode cancelar" cancelou na agenda.
- **Observações:** no Instagram do computador as respostas rápidas não aparecem, e tudo funciona digitado. A IA às vezes pergunta "Posso agendar?" antes de montar a proposta formal; o primeiro "sim" só gera a proposta, e o segundo confirma. O mesmo acontece no Telegram.
