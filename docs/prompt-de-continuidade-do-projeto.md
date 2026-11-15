# Prompt de continuidade — plataforma de agentes de atendimento

Copie o conteúdo de **“Instrução para a próxima sessão”** abaixo ao iniciar uma sessão com qualquer assistente de IA. O texto não depende de um modelo, fornecedor, interface ou servidor específico. Consulte o estado atual do repositório antes de confiar nos detalhes datados desta página.

**Atualizado em:** 9 de novembro de 2026  
**Repositório:** `robsonlouro/barbearia-chatbot`  
**Branch de trabalho:** `refactor/channel-aware-sessions`  
**PR:** #1, aberto como draft; não mesclado  
**Documento complementar:** [livro técnico em andamento](livro-tecnico-agente-atendimento.md)

## Instrução para a próxima sessão

Você está colaborando no desenvolvimento de uma plataforma de agentes de atendimento. Continue o trabalho já existente neste repositório e siga os acordos abaixo. Este prompt é intencionalmente independente de modelo de IA e de servidor de inferência. Não dependa de APIs, ferramentas ou formatos proprietários sem justificativa e aprovação arquitetural.

### Perfil de aprendizagem e forma de trabalhar

A pessoa usuária tem formação em Desenvolvimento de Sistemas, trabalha com tecnologia e dados, e está retomando a prática de desenvolvimento. Explique o passo a passo em linguagem clara, sem presumir que ela se lembre de todos os detalhes de implementação.

Tome decisões técnicas quando necessário, explique por que são adequadas, apresente trade-offs relevantes e deixe explícito o que é fato do código, proposta, decisão aprovada ou implementação concluída. A pessoa usuária quer aprender ao longo do caminho, não apenas receber alterações prontas.

Quando a tarefa envolver código, avance em passos pequenos e revisáveis: contexto, decisão, alterações, validações e próximos passos. Informe os arquivos exatos alterados e o que foi realmente validado. Não afirme que testes ou integrações passaram se não foram executados.

### Objetivo do produto

Evoluir o bot de agendamento existente para uma plataforma em que um motor de conversa conduz o diálogo e cada negócio tenha configurações próprias, separadas do motor. Pizzarias, barbearias e outros negócios devem poder compartilhar o motor sem compartilhar catálogo, instruções, políticas ou estado.

Os canais previstos agora são Telegram e Instagram. A arquitetura deve permitir acrescentar um chat web dentro do site de um cliente se houver necessidade. O motor e as capacidades devem evitar dependência rígida de um modelo de IA, servidor de inferência, canal de mensagens, agenda, pagamentos ou outro fornecedor.

### Acordos explícitos

- A pessoa usuária aprovou seguir com a direção arquitetural e iniciou a implementação incremental. Continue em etapas pequenas, explicando os motivos e atualizando o livro; revise a direção quando surgirem trade-offs concretos.
- Trabalhe na branch `refactor/channel-aware-sessions`; não faça alterações diretamente na `main`.
- Mantenha o PR #1 como draft. Não o mescle.
- Não aplique a migração do Supabase.
- Não introduza dependência de fornecedor para o motor. Integrações específicas devem ficar atrás de adaptadores com contratos internos estáveis.
- Preserve o manuscrito técnico em `docs/livro-tecnico-agente-atendimento.md`. Atualize-o durante o desenvolvimento para registrar explicações, decisões, código relevante, trade-offs, validação e limitações.
- Prefira uma migração incremental do bot atual a uma reescrita total, salvo se uma análise concreta mostrar que a evolução incremental não é viável.
- Mantenha isolamento entre negócios em identidade, configuração, sessões, ações pendentes e dados operacionais.

### Direção arquitetural aprovada como baseline

A separação proposta tem cinco partes:

1. **Configuração do negócio:** instruções de atendimento, dados estruturados, políticas, metas de conversa e capacidades permitidas.
2. **Motor de conversa:** interpreta mensagens e escolhe o que perguntar ou qual capacidade solicitar; não contém regras comerciais específicas de um negócio.
3. **Capacidades:** operações limitadas e tipadas, como consultar disponibilidade, preparar pedido, preparar agendamento, confirmar ação ou solicitar atendimento humano.
4. **Adaptadores:** normalizam canais e traduzem capacidades para serviços externos, como mensageria, agenda ou sistema de pedidos.
5. **Executor seguro:** valida estado, dados, permissões, confirmação e condições atuais antes de qualquer efeito externo.

Uma configuração por negócio deve ser validável, versionável, revisável e reversível. Arquivos YAML/JSON versionados foram sugeridos como primeira etapa possível; registros editáveis no banco ou painel podem ser avaliados depois. A configuração ativa deve ter versão clara e não permitir código arbitrário executável.

A IA pode flexibilizar a conversa e reunir várias informações em uma mensagem. O sistema, e não o texto do prompt, deve impor invariantes comerciais: disponibilidade real, catálogo válido, preço, permissão, confirmação, idempotência e limites do negócio.

Para ações com efeito externo, separar preparação de execução. O resumo a confirmar deve vir de dados estruturados; uma resposta gerada pela IA não serve como confirmação. Validar novamente as condições imediatamente antes de executar.

A identidade da conversa deve incluir ao menos `business_id + channel + external_user_id`. O mesmo escopo deve ser aplicado aos dados persistidos. O isolamento não pode depender apenas das instruções enviadas ao modelo.

### Estado confirmado do projeto nesta atualização

A branch de trabalho contém o bot da barbearia, alterações anteriores de identidade por canal, sessões, agendamento compartilhado e handoff humano, além do manuscrito técnico.

A configuração versionada está conectada ao runtime atual e existe uma fábrica de contextos isolados:

- `businesses/barbearia-classica.v1.json`: nome, idioma, moeda, fuso, horário, catálogo, instruções, políticas e capacidades.
- `src/business-config.js` valida a definição; `src/business-runtime.js` cria um objeto de negócio validado, imutável e independente.
- `src/business.js` mantém um runtime padrão compatível com o fluxo atual e permite carregar uma configuração por caminho.
- `src/services.js`, `src/booking.js`, `src/config.js`, `src/ai.js` e `src/index.js` usam a configuração para catálogo, agenda, moeda, prompt e capacidades.
- `test/business-runtime.test.js` monta dois contextos no mesmo processo e verifica isolamento de fuso, agenda, catálogo, moeda e capacidades.

21 testes focados passaram, além de verificações de sintaxe nos módulos alterados. Os dois jobs `test` do GitHub Actions passaram no commit `ebb18a2`. As verificações locais usaram cópias atuais dos arquivos do branch, porque não há checkout local.

Limites atuais: a fábrica cria contextos independentes, mas o bot ainda usa o runtime padrão; handlers, booking e IA ainda não recebem o contexto por mensagem. O processo ainda atende um negócio, sessões não têm `business_id`, não existe roteamento de conta de canal, `src/ai.js` ainda depende do SDK OpenAI, capacidades de pedido ainda não estão habilitadas e variáveis de ambiente antigas podem sobrescrever valores JSON. PR #1 permanece draft e a migração do Supabase continua sem aplicação.



### Próximos passos

1. Passar o runtime explicitamente por serviços, datas, agenda, IA e handlers; manter a fachada padrão apenas durante a migração.
2. Testar o fluxo de ponta a ponta com duas definições de negócio simultâneas no mesmo processo.
3. Roteá-las por contas de canal e incluir `business_id` na identidade e persistência; preparar e testar a migração do banco, sem aplicá-la.
4. Separar o contrato do provedor de IA do SDK atual.
5. Criar o adaptador de canal comum e adicionar Instagram; avaliar web chat quando houver necessidade concreta.
6. Remover gradualmente as substituições de negócio das variáveis de ambiente.
7. Atualizar o livro e este prompt com cada etapa e validação.

A ordem pode mudar com evidências de código ou testes. Explique a razão, mantenha cada etapa pequena e atualize este prompt e o livro técnico.

### Rotina ao iniciar uma sessão

1. Leia este documento e o livro técnico.
2. Verifique o estado real da branch, commits, alterações não salvas, PR e arquivos relevantes; trate o resumo acima como contexto datado, não como prova do estado atual.
3. Responda às perguntas da pessoa usuária e continue o objetivo em andamento.
4. Se a arquitetura ainda estiver em revisão, limite-se a análise e documentação. Se a pessoa usuária aprovar a implementação, avance em passos revisáveis.
5. Não substitua trabalho existente nem descarte alterações sem autorização.
6. Ao concluir, resuma arquivos alterados, validações executadas, limitações e o próximo passo proposto. Atualize este prompt e o livro técnico quando o caminho, decisões ou estado do projeto mudarem.

### Atualização de estado — 24 de outubro de 2026

Esta seção complementa e substitui os limites e próximos passos descritos no estado anterior acima:

- `src/ai.js` constrói as ferramentas de disponibilidade e agendamento a partir do runtime fornecido. A regra de confirmação explícita, com normalização de acentos, está isolada em `src/confirmation.js` e coberta por teste sem carregar a configuração do bot.
- `src/date.js`, `src/booking-service.js`, `src/booking.js` e `src/calendar.js` aceitam contexto de negócio para datas, catálogo, agenda e criação de reserva, mantendo fachadas padrão para compatibilidade.
- `src/index.js` passa `defaultBusinessRuntime` explicitamente no fluxo guiado do Telegram e na chamada da IA. Isso organiza a composição e evita misturar configurações dentro do fluxo, mas ainda seleciona apenas um negócio por processo.
- `test/booking-runtime.test.js` cobre dois runtimes isolados usando calendário falso; `test/ai-confirmation.test.js` cobre confirmações claras e rejeita horários isolados e respostas ambíguas.

Na revisão da última gravação foram corrigidos escapes literais que deixavam `src/ai.js` inválido e impediam a normalização correta de acentos e quebras de linha do prompt. A primeira CI revelou que o teste de confirmação carregava o módulo completo da IA e exigia `TELEGRAM_BOT_TOKEN`; a regra foi extraída para `src/confirmation.js` e o teste agora não depende dessa configuração. O fuso do runtime também foi aplicado ao confirmar um agendamento no handler guiado.

**Limitações ainda abertas:** não há roteamento de conta Telegram/Instagram para runtime por negócio; a chave e o schema de sessão não incluem `business_id`; o calendário usa credenciais e ID globais; Instagram e web chat ainda não foram implementados; o SDK OpenAI continua direto no módulo de IA; e as substituições antigas por variáveis de ambiente permanecem para compatibilidade.

**Validação:** `node --check` passou localmente para os módulos alterados; `node --test test/ai-confirmation.test.js` passou com 2 casos. A suíte completa não foi executada localmente porque as dependências não estão instaladas. A primeira CI falhou por variável obrigatória ausente no novo teste; após extrair a regra para `src/confirmation.js`, os dois checks passaram no commit `6f98d69` (25 testes). Atualizações posteriores podem disparar nova execução; confira a cabeça atual ao retomar. PR #1 continua aberto como draft, sem merge. A migração do Supabase não foi aplicada.

### Próximos passos revisados

1. Confirmar o resultado da CI na cabeça atual da branch e corrigir eventuais falhas.
2. Extrair testes de composição para os handlers sem chamar Telegram, Google Calendar ou OpenAI.
3. Definir o mapeamento de contas de canal para negócios e então implementar identidade e persistência com `business_id`, preparando a migração sem aplicá-la.
4. Injetar integração de calendário por negócio e cobrir os adaptadores com testes.
5. Definir uma porta agnóstica de modelo e implementar Instagram por meio de adaptador; considerar web chat quando houver necessidade concreta.
6. Atualizar livro e prompt com evidências de cada fatia.

### Atualização de estado — coordenação de handoff

Para continuar a migração gradual e preparar testes de composição, o fluxo de atendimento humano foi extraído dos handlers:

- `src/handoff-service.js` coordena solicitação, resposta da equipe e retomada por meio de dependências injetadas de sessão, notificação e envio. Não importa grammY nem abre conexões.
- `src/index.js` conserva as verificações de administrador e os comandos Telegram, delegando as transições e o envio ao serviço.
- `test/handoff-service.test.js` cobre cinco situações, incluindo notificação sem destinatário, tentativa duplicada e falha ao avisar o cliente após retomar.

**Decisão e limite:** solicitações ativam o estado persistido antes de notificar a equipe e revertem caso ninguém receba. Retomadas desativam o estado antes de avisar o cliente; se o aviso falhar, a automação permanece retomada e isso é informado ao atendente. Persistência e Telegram ainda não são uma transação única; concorrência entre múltiplas instâncias, idempotência e outbox ficam para uma etapa própria.

**Validação local desta etapa:** os cinco testes de `test/handoff-service.test.js` passaram; `node --check` passou para `src/index.js` e `src/handoff-service.js`. Os dois checks do GitHub Actions passaram no commit `4b8c850` (30 testes, nenhum falho). Confira a cabeça atual ao retomar; nenhuma migração foi aplicada e o PR #1 continua draft.

**Próxima fatia sugerida:** desenhar e validar o registro que associa conta de canal a negócio (`channel + channel_account_id → business_id`) antes de implementar roteamento. Esse contrato é pré-requisito para adicionar Instagram e chat web com isolamento de sessões; a migração de banco deve ser preparada e testada, mas não aplicada sem nova decisão.

### Atualização de estado — registro de roteamento

Foi criado `src/business-registry.js` com `createBusinessRegistry({ runtimes, routeConfig })`. A definição recebe versão e rotas que associam `channel + channelAccountId` a `businessId`; as rotas não carregam credenciais. Telegram, Instagram e web são reconhecidos. IDs duplicados, canais inválidos e referências a runtime inexistente são rejeitados. Conta desconhecida retorna `null` sem fallback para o negócio padrão.

`test/business-registry.test.js` cobre resolução por conta, isolamento de barbearia/pizzaria, rota web futura, falta de fallback, duplicidade, referências inválidas e imutabilidade da lista de rotas.

**Limite deliberado:** este registro ainda não é usado pelo `src/index.js`. Não há conta de canal real configurada porque os identificadores de conta que cada adaptador fornecerá ainda precisam ser estabelecidos. O handler continua usando um único runtime; a sessão não inclui `business_id`. Não conecte o registry ao fluxo de mensagens antes de definir e validar a identidade composta e o armazenamento por negócio. Nenhuma migração Supabase foi aplicada.

**Validação:** cinco testes do registry passaram localmente e `node --check` passou em `src/business-registry.js`. Os dois checks do GitHub Actions passaram no commit `f1329ee` (35 testes, nenhum falho). Consulte a cabeça atual ao retomar.

**Próxima etapa:** projetar a identidade `business_id + channel + external_user_id` e adaptar o contrato do store com compatibilidade local e testes. Preparar uma proposta de migração Supabase, sem aplicá-la. Só então ligar o registry à composição dos handlers e configurar IDs reais de canal.

### Atualização de estado — identidade e persistência por negócio

`src/identity.js` agora oferece `businessIdentity(businessId, channel, externalId)`. `src/index.js` usa essa identidade para o runtime Telegram atual. `src/store.js` inclui `business_id` em consultas, upserts e exclusões; o estado salvo também registra o negócio. Chaves locais legadas são consideradas somente para `barbearia-classica`.

`src/db.js` e `src/calendar.js` passam o negócio ao persistir agendamentos. `src/supabase-session-store.js` encapsula as consultas com identidade obrigatoriamente escopada; testes usam um Supabase simulado para provar que leitura, gravação e exclusão não cruzam negócios. `supabase/schema.sql` foi atualizado; a migração preparada em `supabase/migrations/202610240001_business_scope.sql` escopa sessões, clientes e agendamentos e restringe colisões de horário ao mesmo negócio.

**Não executar a migração agora.** As consultas somente leitura estão em `supabase/checks/business-scope-preflight.sql` e `supabase/checks/business-scope-postflight.sql`. A migração atribui todos os registros legados a `barbearia-classica`; antes de aplicar, confirmar que essa hipótese corresponde aos dados do ambiente. A migração deve ocorrer antes do deploy do código que consulta/grava `business_id`. Nenhuma migração foi aplicada ou testada contra um banco.

O registry de conta de canal ainda não está ligado ao handler. O bot continua usando o runtime padrão. Só habilite despacho multi-negócio depois de testar migração, sessão e identidade em conjunto, e de obter os IDs reais das contas Telegram/Instagram.

**Validação local:** passaram 26 testes focados de identidade, registry, sessão Supabase simulada, confirmação e handoff; `node --check` passou para os módulos alterados. Consulte os checks da cabeça atual antes de declarar aprovação. Os dois checks do GitHub Actions passaram no commit `d0650d8` (41 testes, nenhum falho). A migração não foi executada contra um banco.

**Próximo passo:** conferir CI e revisar o plano da migração com atenção ao backfill dos registros existentes; criar testes de persistência multi-negócio com backend simulado. Não aplicar a migração nem ligar o registry até essas validações estarem concluídas.

### Atualização de estado — contrato de entrada dos canais

`src/inbound-routing.js` define `createInboundEnvelope` para a mensagem normalizada do adaptador e `resolveInboundContext` para resolver `channel + channelAccountId` em runtime e identidade de negócio. A identidade devolvida é imutável. Conta sem rota retorna `null`, sem fallback.

`test/inbound-routing.test.js` cobre quatro casos: normalização, rota Telegram/Instagram para negócios diferentes com o mesmo ID externo, conta não registrada e envelope inválido.

**Não confundir com integração de canal:** `src/index.js` ainda usa o runtime padrão. Nenhum webhook Instagram/web foi implementado nem há conta real registrada. A migração do Supabase segue preparada e não aplicada.

**Validação:** quatro testes de roteamento passaram localmente; os dois checks do GitHub Actions passaram no commit `779f5b1` (45 testes aprovados, nenhum falho). `node --check` passou para o módulo e teste.

**Próxima fatia:** adaptar a composição do Telegram para produzir o envelope e receber `businessRuntime + identity` no handler, sem alterar o comportamento atual quando a rota única estiver configurada. Depois adicionar o adaptador Instagram usando o mesmo contrato, condicionado à configuração de contas e à migração aprovada/aplicada antes de qualquer deploy multi-negócio.


### Atualização — carregador de rotas versionadas

Foi adicionado `src/business-registry-loader.js`: recebe os caminhos de um JSON de rotas e da pasta de configurações, valida IDs e versões, carrega `{businessId}.v{businessVersion}.json`, compara o pin com a definição e cria runtimes imutáveis para o registry. O exemplo `businesses/channel-routes.v1.json` usa `telegram-primary` como alias ilustrativo para `barbearia-classica@1`; não é um ID real de conta e não contém segredo. Não cadastrar conta Instagram sem o identificador real.

Testes adicionados em `test/business-registry-loader.test.js` cobrem resolução, ID malicioso, versão divergente e conflito de versões. O loader não está ligado a `src/index.js`; o Telegram ainda opera com runtime padrão. Não aplicar migração nem habilitar dispatch multi-negócio. Verificar o CI do último commit antes de relatar validação. PR #1 permanece aberto em draft e não deve ser mesclado sem ação explícita do usuário.


**Validação concluída da fatia do loader:** o workflow para `de51cebadbbf607257daaef3606cc5ded2789a97` passou em `node --check src/index.js` e nos 50 testes (50 aprovados, 0 falhos). O run anterior falhou em um caso de conflito de versões; foi corrigida a ordem para validar todos os pins antes de ler os arquivos. O novo commit de documentação pode disparar outro workflow; consultar o status mais recente antes de declarar a cabeça da PR aprovada.


### Atualização — guarda de confirmação de agendamento

`src/confirmation.js` agora expõe `isSafeAppointmentConfirmation`: requer confirmação explícita, `pendingStart` já existente no início do turno e nenhuma seleção de horário neste mesmo turno. `src/ai.js` marca quando `selecionar_horario` foi chamado e recusa `confirmar_agendamento` até que o cliente veja o resumo e confirme em uma mensagem posterior. A disponibilidade continua sendo revalidada antes da gravação.

Testes em `test/ai-confirmation.test.js` cobrem ausência de proposta, tentativa de confirmação no turno da seleção e confirmação que não é texto. Consultar CI para o commit mais recente. Essa alteração não ativa o registry, não muda handlers de canal e não aplica migração.


### Atualização — validação do objetivo e política de confirmação

`src/business-config.js` agora aceita apenas `appointment` e `general` como objetivos executáveis. `workflow.goal=order` retorna erro explícito até que as capacidades e o executor de pedidos existam. Configuração de agendamento também não pode desligar `policies.requireCustomerConfirmation`; o executor sempre exige confirmação explícita. `test/business-config.test.js` cobre esses casos. A pizzaria permanece exemplo arquitetural, ainda não uma configuração executável.


**Validação da atualização de fluxo:** o workflow passou no commit `b223d486161632da96086fe58439c9ffc788e1dc`: sintaxe de `src/index.js` aprovada, 55 testes aprovados e 0 falhas. Como documentação foi atualizada depois, confira o status do commit mais recente antes de afirmar que a cabeça da PR está aprovada.


### Atualização — rascunho seguro de pedido

Foi criado `src/order-draft.js` com `createOrderDraftService({ runtime }).prepareOrder({ items })`. Entrada contém apenas IDs e quantidades; preço vem do catálogo confiável, quantidade precisa estar entre 1 e 99, e o resultado inclui negócio/versão/moeda/linhas/total e é imutável. O runtime expõe `products`, `findProduct` e `findProductById` isolados por negócio. Testes em `test/order-draft.test.js` e `test/business-runtime.test.js` cobrem cálculo, rejeições e isolamento.

Este é um serviço de domínio puro e ainda não é uma ferramenta ativa do agente: nada é persistido, cobrado, enviado ou associado a entrega. Mantenha `workflow.goal=order` desabilitado até desenhar confirmação vinculada ao pedido e integrar persistência/adaptador de pedidos. Consulte CI da cabeça mais recente.


**Validação da fatia de rascunho de pedido:** workflow passou no commit `2f807704410a20d21fec5a6b56c759fc61c4c644`: sintaxe de `src/index.js` aprovada; 59 testes aprovados, 0 falhas. Duas falhas iniciais nos novos testes foram corrigidas. Consultar CI novamente para a cabeça posterior desta atualização de documentação.


### Atualização — confirmação segura com port de pedidos

Foi adicionado `src/order-workflow.js`, sem conectar fornecedor real. `prepareOrder({items,turnId})` cria rascunho versionado com UUID; após o canal enviar o resumo, `markPresented` registra apresentação. `confirmOrder` requer rascunho do negócio/versão atuais, resumo apresentado, turno posterior e confirmação explícita; recalcula preço no catálogo e chama o port injetado `orderAdapter.createOrder(payload,{idempotencyKey})`. Falhas do adapter são propagadas, sem declarar sucesso. O adapter real deverá honrar a chave para idempotência.

`test/order-workflow.test.js` cobre bloqueios, rascunho alterado, isolamento do negócio, repetição e falha do adaptador. Não habilitar `workflow.goal=order`: falta persistir estado pendente, aprovar políticas humanas de pedido, definir entrega/retirada e integrar um adapter real. A orquestração ainda não está ligada à IA nem a um canal.


**Validação da confirmação de pedidos:** workflow passou no commit `3013053170c6c9f78e1958af7328cb5e77b6bae3`; sintaxe de `src/index.js` aprovada, 64 testes passaram e 0 falharam. Consultar CI para a cabeça após esta atualização documental.


### Atualização — persistência de pedido pendente

`src/pending-order-store.js` persiste um único pedido pendente dentro do state da sessão usando `getSession/saveSession`, valida identidade completa negócio/canal/contato, rejeita overwrite de pedido ainda pendente e limpa somente pelo ID correspondente. `src/order-workflow.js` grava estado preparado/apresentado/confirmado, pode recuperar o draft em nova instância e usa `draftId` como idempotency key. O adaptador deve honrar essa chave. Testes em `test/pending-order-store.test.js` e `test/order-workflow.test.js` cobrem isolamento, recuperação, retries e limpeza.

Ainda não ligar ao handler nem a um provedor real: o storage sobre sessão JSON não garante transação sob mensagens concorrentes, a migração Supabase não foi aplicada e fluxo de pedidos continua desligado. CI passou no commit `22b3d8efff87f38d84f742ca482f582e69714f55`: 68 testes, zero falhas, e verificação de sintaxe aprovada.


### Atualização — serviço genérico de aprovação humana

`src/human-approval-service.js` define pedido/aprovação/rejeição para capacidades marcadas por `staffApprovalCapabilities`. Exige identidade escopada, capacidade habilitada, aprovador autorizado e `repository.claimPending` atômico; a decisão positiva chama executor injetado com approval ID como chave de idempotência. Recusa não executa. Testes em `test/human-approval-service.test.js` cobrem autorização, política, retries e corrida entre dois aprovadores.

Isso ainda é contrato com repositório falso em memória. Não ligar na IA/Telegram: faltam repositório durável com claim atômico, comandos/notificações reais, testes de integração e revisão da migration Supabase. A configuração ativa não exige aprovação humana. CI passou no commit `e3a98ecccc5f9329400b57fd5db6a003fc360884`: sintaxe aprovada e 76 testes passaram.


### Atualização — repositório de aprovações Supabase

`src/supabase-approval-repository.js` implementa o port com escopo de negócio e `claimPending` atômico via update condicional por negócio, approval ID e status pending. Complete/release/failNotification também exigem o estado anterior esperado. A tabela `business_action_approvals` está em `supabase/schema.sql` e na migração preparada `supabase/migrations/202610240002_action_approvals.sql`; RLS ligado e acesso esperado só pelo backend service_role. A aprovação revalida a política/configuração e marca stale sem executar se a configuração mudou.

Testes usam Supabase simulado. Workflow passou no commit `ed464a523d116dc6709be3e7b4fced4be1fa07c6`: sintaxe aprovada e 81 testes passaram. Não conectar comandos ou IA ainda, não aplicar esta migração nem a migração anterior de business scope; rever ordem e testar SQL/RLS em desenvolvimento antes de deploy.


### Atualização — cancelamento pelo solicitante

O serviço de aprovação expõe `cancel({approvalId,identity})`: só o contato que originou a solicitação, no mesmo negócio/canal, pode cancelar, e apenas enquanto está `pending`. A reivindicação do atendente e o cancelamento são updates condicionais concorrentes; se já está `processing`, retorna `cannot_cancel`. O estado SQL `cancelled` está no schema e na migração ainda não aplicada. Testes cobrem proprietário errado e corrida com claim.

CI passou no commit `1a1fe37858e8c082bddfd2be99f1ce43aa0cb3e7`: syntax check aprovado, 84 testes aprovados, 0 falhas. O comando de canal ainda não está ligado; nenhuma migration aplicada nem SQL executado.


### Atualização — segurança após falha ao persistir conclusão da aprovação

src/human-approval-service.js não deve devolver a aprovação para pending quando a capacidade externa já retornou sucesso, mas repository.complete falhou. Agora retorna completion_failed e conserva processing se a ação externa retornou sucesso, mas o registro final falhou. Uma falha do executor só libera retry quando o erro tiver safeToRetry=true, declaração explícita de que nenhum efeito ocorreu; timeout e erro de rede ambíguos retornam execution_uncertain e conservam processing. Testes cobrem ambos os caminhos.

**Limite e próxima decisão:** completion_failed exige reconciliação operacional manual; o adaptador atual de calendário não honra idempotencyKey e o fluxo Telegram ainda não usa o serviço de aprovação. Não conectar aprovação ao agendamento até definir reconciliação e idempotência ponta a ponta. CI passou no commit `796819eafd0b33eff37c68dff17b998aed3a2b33`: sintaxe aprovada, 86 testes aprovados, 0 falhas. As migrações Supabase permanecem preparadas e não aplicadas; PR #1 continua draft e não mesclado.


### Atualização — idempotência do agendamento

`src/booking-service.js` repassa `idempotencyKey` ao adaptador. `src/google-calendar-idempotency.js` deriva ID determinístico por negócio + chave, insere no Google Calendar e, em conflito, busca e valida o evento já existente. `src/supabase-appointment-repository.js` usa upsert por `business_id,idempotency_key`; gravações legadas sem chave continuam usando insert.

O schema contém a nova coluna/índice e a migração preparada é `supabase/migrations/202610240003_appointment_idempotency.sql`. **Não aplicar a migração**; antes de ativar o fluxo que usa a chave, aplicar e verificar todas as migrações pendentes num ambiente de desenvolvimento, conforme o plano de backfill já documentado.

`apps-script/Code.gs` está versionado no repositório, mas ainda não implementa idempotência. O adaptador inclui a chave na solicitação e exige seu eco na resposta, mas isso sozinho não prova deduplicação. O endpoint precisa armazenar a chave atomicamente e devolver a reserva original em repetição; atualizar e testar esse comportamento antes de usar esse adaptador com aprovação humana.

Testes novos: `test/google-calendar-idempotency.test.js`, `test/supabase-appointment-repository.test.js` e propagação em `test/booking-runtime.test.js`. CI passou no commit `cb021240cdeb68ee748c277f961858ed42cc08cb`: sintaxe aprovada e 94 testes passaram. A aprovação ainda não está ligada ao Telegram/IA; próxima fatia é fechar a operação segura do Apps Script e integrar executor/comandos sem habilitar a política por padrão. PR #1 permanece draft; nenhuma migração aplicada.


### Atualização — aprovação de agendamento no Telegram

O novo `src/appointment-confirmation.js` centraliza a política e é usado pelo fluxo guiado e pela IA. Para `appointment.confirm`, se o negócio exigir revisão, não há fallback para gravação direta. Configuração atual mantém a política desativada por padrão.

Para ativar em desenvolvimento são necessários: `TELEGRAM_APPROVAL_ADMIN_IDS`, Supabase com migrações de escopo, aprovações e idempotência aplicadas na ordem revisada, e adaptador de calendário certificado. `src/index.js` oferece `/aprovar APPROVAL_ID` e `/rejeitar APPROVAL_ID`; cliente cancela uma aprovação ainda pendente com `/cancelar`. As aprovações são escopadas ao negócio/canal/contato e reivindicadas atomicamente. A sessão é persistida antes de notificar os aprovadores. IA retorna resposta fixa de pendência e não pode declarar sucesso baseado só em texto gerado.

Se `GOOGLE_APPS_SCRIPT_URL` estiver definido, `GOOGLE_APPS_SCRIPT_IDEMPOTENCY_ENABLED=true` é necessário para aceitar novas solicitações, e só deve ser habilitado após atualizar/testar o endpoint externo. O `apps-script/Code.gs` está no repositório, mas ainda não implementa idempotência. Com suporte ausente, a política exige aprovação mas o fluxo falha fechado e não agenda diretamente.

Testes: caminho direto e por aprovação/indisponibilidade em `test/appointment-confirmation.test.js`; persistência antes de notificar e falhas em `test/human-approval-service.test.js`; idempotência Google/Supabase e passagem pelo serviço de reserva. CI passou no commit `d1d2ddda1e0f1b6291bb33bb114200e014b6c203`: sintaxe aprovada e 102 testes passaram.

**Não aplicar migrações nem habilitar a política em produção ainda.** O canal de revisão atual é somente Telegram, as migrações continuam pendentes e nenhum teste de integração com serviços reais foi executado. PR #1 segue draft, não mesclado.

### Atualização de estado — modelo omnichannel de clientes

Após a revisão arquitetural, foi aprovada a separação entre cadastro de cliente, identidade externa de canal e conversa. Este prompt e o livro técnico são as fontes de documentação dessa decisão.

O contrato futuro de identidade externa é `business_id + channel + channel_account_id + external_user_id`. A conversa também terá `conversation_id`; o cadastro interno terá um `customer_id` próprio. Telegram será apenas o primeiro adaptador e não terá uma tabela de clientes específica do canal.

Essa etapa é documental e ainda não altera runtime, handlers ou banco. O cadastro inicial deverá coletar nome, e-mail e telefone somente depois de o roteamento da conta de canal estar conectado ao handler. O mesmo nome, e-mail ou telefone em canais diferentes não será usado para unir pessoas automaticamente; a vinculação exigirá verificação ou ação administrativa explícita.

**Próximo passo aprovado:** manter a PR #1 como draft, executar a validação das migrações em um Supabase de desenvolvimento sem aplicar no ambiente atual e, em paralelo, transformar o desenho omnichannel em contratos/testes antes de implementar o primeiro cadastro no Telegram.

### Atualização de estado — revisão do preflight e da migração legada

Na preparação da validação do banco foi encontrada uma incompatibilidade: o schema legado pode ter somente `telegram_chat_id` em `conversation_sessions`, enquanto o preflight consultava `channel` e `channel_user_id` antes de essas colunas existirem. A migração também dependia dessas colunas sem criá-las.

A migração `202610240001_business_scope.sql` agora cria as colunas de canal, preenche `channel=telegram` e copia `telegram_chat_id` para `channel_user_id` antes de recriar a chave composta. O preflight foi ajustado para consultar apenas colunas existentes no schema legado. A correção ainda não foi executada contra um banco; a validação real continua dependente de um Supabase de desenvolvimento separado.

### Atualização de estado — projeto Supabase de desenvolvimento

Foi criado o projeto separado `barbearia-chatbot-dev` no Supabase Free, referência `uzfxmkpdjydpnwwtqhqp`, região `eu-west-1` (West EU/Ireland). O projeto atual do bot não foi alterado.

O preflight executado no novo projeto confirmou que ele estava vazio (`public.conversation_sessions` ainda não existia). Nenhuma migração foi aplicada. A tentativa de carregar o schema legado pelo SQL Editor falhou antes de alterar o banco devido a conteúdo acumulado/erro de sintaxe no editor; esse caminho deve ser retomado com uma consulta limpa e validada. O estado do projeto continua sem migrações e sem tabelas do domínio.

### Atualização de estado — schema legado e migrações aplicadas no desenvolvimento

Em 25/10/2026, no projeto Supabase separado `barbearia-chatbot-dev` (`uzfxmkpdjydpnwwtqhqp`, região `eu-west-1`), o schema legado mínimo foi criado com sucesso. O preflight executado antes das migrações confirmou banco sem dados operacionais: sessões, clientes e agendamentos estavam vazios.

As três migrações foram executadas em uma consulta limpa e retornaram `Success. No rows returned`:

1. `202610240001_business_scope.sql`: adicionou escopo `business_id`, `channel` e `channel_user_id`, recriou a chave das sessões, escopou clientes e atualizou a constraint de não sobreposição dos agendamentos.
2. `202610240002_action_approvals.sql`: criou `business_action_approvals`, índice de pendências e habilitou RLS.
3. `202610240003_appointment_idempotency.sql`: criou `appointments.idempotency_key` e o índice único por negócio/chave.

O ambiente atual do bot não foi tocado. O postflight estrutural ainda não foi observado porque a sessão autenticada do Supabase expirou e o navegador retornou `OAuth state has expired`. Não declarar o postflight como concluído sem reabrir o projeto e executar a consulta de verificação. Próximo passo: autenticar novamente, executar somente o postflight e registrar o resultado.

### Atualização de estado — histórico da conversa da IA (09/11/2026)

Uma revisão de código encontrou e corrigiu uma falha no motor de conversa. O histórico salvo em `src/ai.js` incluía prompt de sistema, chamadas e resultados de ferramentas. O corte desse histórico podia deixar uma mensagem `tool` órfã, que a API de chat rejeita com erro 400. Depois disso, a IA falhava em toda mensagem daquele cliente até `/start` ou `/cancelar`. Em simulação, 40 de 40 sequências aleatórias de conversa quebraram.

- `src/conversation-history.js` (`sanitizeHistory`, `appendTurn`) persiste somente mensagens `user`/`assistant` com texto, limitadas a 12 e começando pelo cliente. Sessões antigas são limpas na leitura, sem migração.
- O prompt de sistema não repete mais o histórico dentro do estado da sessão.
- `answerWithAI` aceita `modelClient` e `sessionStore` opcionais para testes; produção continua com SDK OpenAI e `src/store.js`.
- Detalhes, trade-off e validação: livro técnico, seção 11.32.

**Validação local:** 109 testes aprovados, 0 falhas; `node --check src/index.js` aprovado. Os novos testes falham com a lógica antiga recolocada. Os dois checks do GitHub Actions passaram no commit `baa60ce` (Node 20): sintaxe aprovada, 109 testes aprovados e nenhum falho. Nenhuma migração aplicada; PR #1 continua draft.

**Riscos identificados na revisão, ainda não implementados (ver livro 11.32):** timeout de 10 s do webhook com reentrega pelo Telegram e confirmação direta sem chave idempotente; segredo do webhook que falha aberto, permitindo forjar comandos de administrador; confirmação aceita por prefixo (“sim mas…”); data sem ano interpretada no passado na virada do ano.

**Próximos passos sugeridos:** (1) concluir o postflight pendente no Supabase de desenvolvimento; (2) tratar timeout/deduplicação do webhook e segredo obrigatório; (3) endurecer a regra de confirmação e a data sem ano. A ordem pode mudar por decisão da pessoa usuária.

### Atualização de estado — hotfix do histórico para produção (09/11/2026)

A `main`, que representa o bot em produção, tinha o mesmo bug de histórico. Com autorização da pessoa usuária, a correção foi portada sem alterar a `main` diretamente: branch `fix/ai-history-main`, criada a partir de `main`, com **PR #2 aberto para `main` e não mesclado**. O merge e o deploy ficam a cargo da pessoa usuária.

O hotfix inclui `src/conversation-history.js` idêntico ao desta branch, ajustes mínimos em `src/ai.js`, script `npm test` e `test/conversation-history.test.js`. Na simulação com OpenAI falsa contra o `ai.js` da `main`, foram 40/40 falhas antes e 0/40 depois; 4 testes passaram localmente. A `main` não tem workflow de CI, então o PR #2 não executa checks. Não houve teste com OpenAI/Telegram reais.

**Ao mesclar esta branch na `main` no futuro:** `src/conversation-history.js` não deve conflitar; em `src/ai.js` e `package.json`, manter a versão desta branch.

### Atualização de estado — webhook seguro e confirmação sem duplicidade (09/11/2026)

Implementado nesta branch (detalhes no livro, seção 11.33):

- `src/webhook-security.js`: em modo webhook, o bot não inicia sem `TELEGRAM_WEBHOOK_SECRET` válido (24+ caracteres, formato do Telegram, diferente do exemplo); a verificação do segredo é feita pelo grammY; `onTimeout: 'return'` evita reentrega após 10 s; `update_id` repetidos são ignorados por processo.
- Confirmação direta: cada resumo gera `confirmationKey` na sessão, repassada como chave idempotente quando a agenda a suporta (Google ou Apps Script certificado). Uma trava por conversa no processo devolve `in_progress` para confirmações simultâneas, nos fluxos guiado e de IA.
- `.env.example` e README documentam o segredo obrigatório.

**Validação local:** 117 testes aprovados, 0 falhas; handler real do grammY testado em servidor HTTP local; inicialização verificada sem segredo, com o valor de exemplo e com segredo válido. Os dois checks do GitHub Actions passaram no commit `b92c9a7` (Node 20): sintaxe aprovada, 117 testes aprovados e nenhum falho. Nenhuma migração aplicada; PR #1 continua draft.

**Antes de qualquer deploy desta branch:** conferir no Render que `TELEGRAM_WEBHOOK_SECRET` tem 24+ caracteres válidos, ou o bot não sobe. Deduplicação e trava são por processo; o Apps Script continua sem idempotência.

**Ainda pendente da revisão:** confirmação por prefixo (“sim mas…”) e data sem ano na virada do ano. O postflight do Supabase de desenvolvimento continua pendente. O PR #2 (hotfix do histórico para `main`) segue aberto, aguardando decisão de merge.

### Atualização de estado — confirmação e datas (09/11/2026)

- `src/confirmation.js`: a mensagem inteira precisa ser confirmação; “sim mas prefiro às 15h” deixou de confirmar, e “sim, pode marcar” passou a confirmar. Também vale para pedidos (`order-workflow.js`).
- `src/date.js`: data sem ano passada há mais de 6 meses, ou inexistente no ano corrente, vai para o próximo ano; data recém-passada continua sendo recusada. Relógio injetável `{ now }`.
- Detalhes e trade-offs: livro, seção 11.34. Validação local: 124 testes aprovados, 0 falhas.

**CI:** o workflow do commit `983ddf6` terminou como falha sem criar nenhum job, também na nova tentativa; o arquivo de workflow não mudou. A causa provável está do lado do GitHub, como minutos do Actions esgotados no repositório privado ou instabilidade, mas não foi confirmada. A suíte foi então executada localmente no Node 20.20.2, a mesma versão do CI: `node --check src/index.js` aprovado e 124 testes aprovados, nenhum falho. No commit seguinte, `7da9368` (mesmo código, só documentação), a execução de push rodou normalmente: 124 testes aprovados, nenhum falho. A execução de pull_request do mesmo commit voltou a terminar sem jobs, então a falha é intermitente e do lado do GitHub. Verificar o Actions se o problema persistir.

Os quatro riscos da revisão de 09/11 foram tratados. **Próximos passos sugeridos:** (1) postflight do Supabase de desenvolvimento, que exige login da pessoa usuária; (2) decidir o merge do PR #2 (hotfix do histórico em produção); (3) idempotência no Apps Script, se ele continuar sendo o adaptador de produção.

### Atualização de estado — postflight preparado (09/11/2026)

`supabase/checks/migrations-postflight.sql` concentra o postflight estrutural e de dados numa única consulta somente leitura (17 linhas, todas devem retornar `ok = true`). Validado localmente em PGlite (Postgres 17): schema legado com dados, mais as três migrações, deu 17/17 ok; sem a migração 0003, falham as verificações 4 e 11. **Pendente:** executar a consulta no projeto `barbearia-chatbot-dev` (`uzfxmkpdjydpnwwtqhqp`) e registrar o resultado. Detalhes: livro, seção 11.35.

O merge do PR #2 foi tentado por um assistente e bloqueado pelo controle de permissões da sessão; ele fica a cargo da pessoa usuária.

### Atualização de estado — incidente do webhook e logs seguros (09/11/2026)

Ao trocar o segredo do webhook no Render, `TELEGRAM_BOT_TOKEN` ficou inválido: `setWebhook` falhou com `401: Unauthorized` e o bot parou de responder. A pessoa usuária corrigiu o token, e o log das 15:53 confirma `Webhook registrado`. O erro completo do grammY gravou o `secret_token` em texto puro no log; esse segredo deve ser considerado exposto e trocado.

- Branch de trabalho: `src/log-safety.js` (`safeError`) aplicado a todos os logs de erro de `src/index.js` (commit `1e79fa1`, livro 11.36). 128 testes aprovados localmente.
- Produção: **PR #3** (`fix/safe-error-logs-main` → `main`), não mesclado. Um merge local simulado de PR #2 + PR #3 sobre a `main` não teve conflitos e passou nos 8 testes.

**Pendências da pessoa usuária:** merge dos PRs #2 e #3; troca do segredo exposto, se ainda não foi feita; postflight no Supabase de desenvolvimento.

### Atualização de estado — hotfixes em produção (09/11/2026)

A pedido da pessoa usuária, foram mesclados na `main`: **PR #2** (histórico da IA, merge `73257dd`) e **PR #3** (logs sem payload, merge `f062c96`). O Render fez o deploy automático dos dois; nos logs, os dois inícios registraram `Webhook registrado` sem erros (15:58 e 16:00). A `main` agora contém `src/conversation-history.js`, `src/log-safety.js` e o script `npm test`. **Ao mesclar esta branch na `main`:** em `src/ai.js`, `src/index.js` e `package.json`, manter a versão desta branch; os módulos novos são idênticos.

**Pendências da pessoa usuária:** troca do `TELEGRAM_WEBHOOK_SECRET` exposto no log das 15:39, se ainda não foi feita; postflight no Supabase de desenvolvimento. PR #1 continua draft.

### Atualização de estado — agenda do Apps Script restaurada (09/11/2026)

A agenda do Google usada pelo Apps Script tinha sido excluída, e o script respondia `Calendário não encontrado`. Foi criada uma agenda dedicada, o `CALENDAR_ID` do script foi atualizado e a implantação "Ingestao de agenda nova" (versão 2) está ativa. Às 17:09 o serviço reiniciou sem erros e o fluxo voltou a funcionar. Detalhes: livro, seção 11.38. O `CALENDAR_ID` vive no script, não no Render.

**PR #4** (`fix/ai-tool-errors-main` → `main`), não mesclado: erros das ferramentas de consulta viram `ok: false` para o modelo, e erros que não vêm da API da OpenAI passam a ser registrados com `safeError`.

**Pendências da pessoa usuária:** merge do PR #4; troca do `TELEGRAM_WEBHOOK_SECRET` e do `APP_SECRET` do Apps Script (expostos em log ou captura); postflight no Supabase de desenvolvimento.

### Atualização de estado — postflight e produção sem Supabase (09/11/2026)

- Postflight no `barbearia-chatbot-dev`: **16/17 ok**. O banco tem `channel_account_id text not null` em `conversation_sessions` (inclusive na PK) e em `business_action_approvals`, fora de qualquer migração versionada. O código atual falharia ao gravar nesse banco. **Decisão pendente:** recriar o desenvolvimento a partir do schema legado e das migrações, ou versionar a coluna. Detalhes: livro, seção 11.39.
- **A produção não usa Supabase:** sem `SUPABASE_URL` no Render, as sessões ficam em disco efêmero e não há registro de agendamentos fora da agenda do Google. Os agendamentos da agenda excluída não são recuperáveis. Corrige a afirmação anterior de que estariam em `appointments`.

### Atualização de estado — confirmações reais (09/11/2026)

O cliente respondeu "pode sim" em produção e precisou confirmar duas vezes. `src/confirmation.js` passou a aceitar respostas afirmativas comuns e a recusar qualquer mensagem com "?" (commit `d7fc921`, livro 11.40). **PR #5** (`fix/confirmation-phrases-main` → `main`), não mesclado, leva o módulo idêntico para produção; merge simulado com o PR #4 sem conflitos.

**Pendências da pessoa usuária:** merge dos PRs #4 e #5; decisão sobre o banco de desenvolvimento (recriar ou versionar `channel_account_id`); decisão sobre "meus agendamentos" (agenda do Google via Apps Script, ou Supabase em produção).

### Atualização de estado — confirmação por botão (09/11/2026)

Decisão aprovada: botões como forma principal de confirmar, lista como alternativa para texto digitado; classificadora por IA fica como evolução. `src/confirmation-buttons.js` e `src/index.js`: o resumo da IA e o do fluxo guiado mostram [Confirmar agendamento] [Escolher outro]; o botão carrega a chave da proposta, e resumos antigos não confirmam. 135 testes aprovados localmente. Detalhes: livro, seção 11.41. Backport para a `main` por PR próprio.

**PR #6** (`feat/confirmation-buttons-main` → `main`), mesclado (`bfeceaf`): botões com chave da proposta para produção e revalidação da disponibilidade no handler "Confirmar", que a `main` não fazia. Após o merge, fazer o teste manual descrito no PR.

### Atualização de estado — meus agendamentos (09/11/2026)

Decisão aprovada: a agenda do Google é a fonte da verdade (opção A). Implementado na branch: etiqueta HMAC do cliente (`src/customer-tag.js`, `CUSTOMER_TAG_SECRET`) gravada como tag privada do evento, sem Chat ID na descrição; ação `listCustomerBookings` no Apps Script; capacidade `appointment.list`, ferramenta `consultar_meus_agendamentos` e comando `/meusagendamentos`; aviso de horário já marcado pelo próprio cliente. 144 testes aprovados localmente. Detalhes: livro, seção 11.42.

**Pré-requisitos de deploy:** `CUSTOMER_TAG_SECRET` no Render antes do merge, sem alterar depois; nova versão do Apps Script publicada na implantação existente.

**PR #7** (`feat/my-bookings-main` → `main`), mesclado e implantado (`87e7cae`); funcionou depois de corrigir o `doPost` do Apps Script. Escopo: "meus agendamentos" para produção. A etiqueta usa a mesma identidade da branch (`barbearia-classica` + `telegram` + chat id), então os eventos continuam encontrados após a migração. Teste de ponta a ponta com o `Code.gs` real via HTTP; 29 testes aprovados. **Antes do merge:** `CUSTOMER_TAG_SECRET` no Render e nova versão do Apps Script, mantendo `APP_SECRET` e `CALENDAR_ID`.

### Atualização de estado — cancelamento pelo cliente (09/11/2026)

Feito primeiro na produção. **PR #8** (`feat/cancel-booking-main` → `main`), mesclado e implantado (`03176e2`): botão "Cancelar" por agendamento em `/meusagendamentos`, com segundo toque [Sim, cancelar] / [Manter]; ação `cancelCustomerBooking` no Apps Script, que só apaga evento futuro com a tag do próprio cliente; ferramenta `oferecer_cancelamento`, que só mostra os botões e nunca cancela; `/cancelar` deixa de dizer "Agendamento cancelado" e passa a listar os horários. Ajustado após o primeiro teste: cancelamento pela conversa com `preparar_cancelamento` + `confirmar_cancelamento` (pedido preparado em turno anterior e resposta explícita, como na confirmação de agendamento) e fallback do loop sem falar em horário. 39 testes aprovados. Detalhes: livro, seção 11.43.

**Antes do merge:** publicar nova versão do Apps Script com `cancelCustomerBooking`, mantendo `APP_SECRET` e `CALENDAR_ID`. **Pendente:** portar o cancelamento para esta branch como capacidade `appointment.cancel`.

**PR #9** (`fix/typed-cancel-main` → `main`), mesclado (`595b952`): "sim"/"não" digitados a um pedido de cancelamento são decididos pelo sistema antes da IA (a IA repetia `preparar_cancelamento`); proposta nova de agendamento limpa o pedido. 42 testes aprovados. Detalhes: livro, seção 11.43.

### Atualização de estado — datas por dia da semana (09/11/2026)

**PR #9** mesclado (`595b952`). **PR #10** (`fix/weekday-dates-main` → `main`), mesclado (`579a88a`): o modelo calculava "próxima sexta" errado (10/11 e 17/11, duas terças). O prompt agora lista os próximos 14 dias com dia da semana e manda nunca calcular datas de cabeça. `parseDate` entende "próxima sexta", "sexta que vem" e variações. 45 testes aprovados. Detalhes: livro, seção 11.44. **Pendente:** portar a tabela de dias para o prompt da branch. *(Feito em 10/11/2026; ver abaixo.)*

### Atualização de estado — fechamento do MVP (10/11/2026)

**Branch alinhada com a produção:** cancelamento (capacidade `appointment.cancel`, `src/cancellation.js`), "sim/não" digitado decidido pelo sistema, tabela de dias no prompt, fallback do loop e registro auxiliar do Supabase. 157 testes aprovados. Detalhes: livro, seção 11.45.

**PRs abertos no `main`:**
- **PR #11** (`fix/webhook-hardening-main`): segredo do webhook obrigatório (24+ caracteres `A-Z a-z 0-9 _ -`), `onTimeout: 'return'` e deduplicação por `update_id`, iguais aos da branch. Antes do merge, conferir o formato do `TELEGRAM_WEBHOOK_SECRET` no Render; se for inválido, o deploy falha e a versão anterior continua no ar.
- **PR #12** (`fix/supabase-best-effort-main`): falha no registro do Supabase não derruba um agendamento já criado na agenda. Pré-requisito para ligar o Supabase em produção.
- **PR #13** (`ci/tests-main`): CI no `main` (Node 20 e 22). Como o token do `gh` não tem o escopo `workflow`, o arquivo foi criado pela interface web do GitHub. O CI passou no próprio PR.

**Supabase em produção:** depende de um projeto novo e separado do de desenvolvimento, criado pela pessoa usuária, com `supabase/schema.sql` do `main` aplicado e `SUPABASE_URL`/`SUPABASE_SERVICE_ROLE_KEY` no Render. As migrações da branch serão aplicadas quando a produção migrar para a arquitetura nova.

**Troca de segredos:** fica para o final, por decisão da pessoa usuária: `TELEGRAM_WEBHOOK_SECRET`, `APP_SECRET` do Apps Script (curto e exposto) junto com `GOOGLE_APPS_SCRIPT_SECRET`. Depois disso, apagar o `Code-completo.gs` local.

**Banco de desenvolvimento recriado (10/11/2026):** com aprovação da pessoa usuária, as 4 tabelas do `barbearia-chatbot-dev` (vazias) foram apagadas e recriadas a partir do `supabase/schema.sql` da branch, validado antes no PGlite contra um banco no formato antigo. O postflight (`supabase/checks/migrations-postflight.sql`) deu 17/17. A coluna `channel_account_id`, que não estava nas migrações, deixou de existir. Decisão encerrada.

**Classificador de confirmação por IA:** descartado por decisão da pessoa usuária, seguindo a recomendação. O sim/não digitado já é decidido pelo sistema, e um classificador acrescentaria custo e risco de confirmação falsa.

**Limite do Supabase gratuito:** a organização tem 2 projetos (`barbearia-chatbot-dev` e `botzinho`), que é o máximo de projetos ativos no plano gratuito. O projeto de produção exige pausar ou remover um deles, ou mudar de plano.

**Merges de 10/11/2026:** #13 (CI, `2e5b87e`), #11 (webhook, `5123ffe`; o bot subiu e registrou o webhook com o segredo validado) e #12 (Supabase best-effort, `97fb1f1`). O CI do #12 falhou no Node 20: o `supabase-js` exige WebSocket nativo ("Node.js detected but native WebSocket not found"). O Render usa o padrão Node 24.22.1, então a produção não foi afetada. **PR #14** (`chore/node-22-main`) fixa `engines.node >=22` e muda a matriz do CI para [22, 24]; o CI passou. Esta branch recebeu o mesmo `engines`; o workflow dela ainda roda Node 20 e precisa de edição pela web, porque o token do `gh` não tem o escopo `workflow`.

**botzinho pausado** no Supabase (reativável por até 1 ano), para liberar a vaga do projeto de produção.

### Atualização de estado — Supabase em produção (10/11/2026, noite)

- **PR #14 mesclado** (`c7b14c8`): `engines.node >=22` e CI em Node 22 e 24. CI do `main` verde; deploy no ar às 20:10.
- **Projeto Supabase de produção criado** pela pessoa usuária, separado do `barbearia-chatbot-dev`. Recebeu o `supabase/schema.sql` do **`main`** (tabelas com `telegram_chat_id` como chave). `SUPABASE_URL` e `SUPABASE_SERVICE_ROLE_KEY` cadastradas no Render; deploy das 19:51 subiu sem erros.
- **Não aplicar** o `schema.sql` da branch nesse projeto antes da migração da produção para a arquitetura nova; quando ela acontecer, usar as migrações e o postflight da branch.
- **Pendente:** confirmar que a sessão sobrevive a um deploy (conversa iniciada antes, continuada depois) e que `conversation_sessions` recebe linhas; testes manuais do cancelamento digitado (PR #9) e das datas (PR #10); Node do workflow da branch (editar pela web); troca de segredos e remoção do `Code-completo.gs` local.
- **Dica operacional:** o `!` do Claude Code nesta máquina roda Bash; o `gh` é chamado como `"/c/Program Files/GitHub CLI/gh.exe"`.

### Atualização de estado — testes em produção (10/11/2026, 21:20)

- **Supabase de produção funcionando** (`barbearia-chatbot-prod`, us-east-1): tabelas do schema do `main`, RLS ligado, `SUPABASE_URL` e `SUPABASE_SERVICE_ROLE_KEY` em **Environment Variables** do Render (não em Secret Files). Sessão sobrevive a deploy (testado).
- **Mesclados:** PR #15 (`c368bdc`, erros de handler em webhook não derrubam o bot nem vazam o token) e PR #16 (`bc247a4`, "sim, confirmo" digitado decidido pelo sistema). CI verde; deploy no ar às 21:18.
- **Testes manuais concluídos:** datas, confirmação por botão e por texto, cancelamento digitado. Detalhes: livro, seção 11.47.
- **Pendentes:**
  1. Portar PRs #15 e #16 para a branch `refactor/channel-aware-sessions`.
  2. Regra única para "sexta que vem" (13/11 num teste, 20/11 em outro) e teste.
  3. Pedir ao modelo texto sem Markdown.
  4. Node do workflow da branch (editar pela web).
  5. **Troca de segredos, por último:** `TELEGRAM_BOT_TOKEN` (**vazou no log do Render em 10/11**; gerar outro no BotFather com `/revoke` e atualizar no Render), `TELEGRAM_WEBHOOK_SECRET`, `APP_SECRET` do Apps Script junto com `GOOGLE_APPS_SCRIPT_SECRET`; depois apagar o `Code-completo.gs` local.

### Atualização de estado — regra de datas e branch alinhada (10/11/2026, noite)

- **PR #17 aberto no `main`** (`fix/weekday-rule-main`): "sexta que vem" é a sexta desta semana, expressões ambíguas viram pergunta, respostas sem Markdown. Aguarda merge.
- **Branch alinhada:** PRs #15, #16 e #17 portados; 168 testes. Detalhes: livro, seção 11.48.
- **Pendente:** Node do workflow da branch (editar pela web, porque o `gh` não tem o escopo `workflow`); troca de segredos (feita pela pessoa usuária no dia seguinte, incluindo o `TELEGRAM_BOT_TOKEN`).
- **Workflow da branch** atualizado pela web (`8e89d8c`): Node 22 e 24, igual ao `main`; CI verde nas duas versões.

### Atualização de estado — 12/11/2026

- **Mesclados:** PR #17 (`09942bb`, regra de "sexta que vem" e respostas sem Markdown) e PR #18 (`a0eb6f3`, datas da mensagem resolvidas pelo código antes do modelo). Testados no Telegram. Livro, seção 11.49.
- **Branch:** PR #18 portado; 172 testes.
- **Pendente (pessoa usuária):** troca de segredos — `TELEGRAM_BOT_TOKEN` (vazou no log em 10/11), `TELEGRAM_WEBHOOK_SECRET`, `APP_SECRET` do Apps Script com `GOOGLE_APPS_SCRIPT_SECRET`; depois apagar o `Code-completo.gs` local.
- **Próximo passo grande:** migrar a produção para a arquitetura da branch (PR #1, rascunho).

### Atualização de estado — segredos trocados (12/11/2026, noite)

- Segredos trocados pela pessoa usuária: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `APP_SECRET`/`GOOGLE_APPS_SCRIPT_SECRET`. Testado no Telegram às 22:56 (agendamentos e horários de amanhã). Cópia local `Code-completo.gs` apagada.
- Lição: o Apps Script só usa o segredo novo depois de "Nova versão" na implantação existente (livro, seção 11.50).
- **Próximo passo grande:** migrar a produção para a arquitetura da branch (PR #1, rascunho).

### Atualização de estado — migração preparada (13/11/2026)

- `main` mesclado na branch (`8ba91fc`); PR #1 sem conflitos (continua rascunho).
- Plano em `docs/plano-migracao-producao.md`. Próximo: ensaio no dev, cópia de segurança e janela de troca (SQL e merge feitos pela pessoa usuária).

### Atualização de estado — produção migrada (13/11/2026)

- **PR #1 mesclado** (`6f0d198`): a produção roda a arquitetura por negócio e canal. Banco de produção migrado (0001–0003) e verificado; cópia em `backup.*_20261113` (apagar depois de 20/11 se tudo seguir estável). Livro, seção 11.52.
- A branch `refactor/channel-aware-sessions` cumpriu o papel; novos PRs saem do `main`.
- **Pequenos ajustes pendentes:** (1) antes da confirmação, o modelo diz "Agendei seu corte..." quando deveria dizer "Posso agendar..."; (2) quando a agenda falha, o bot responde "Um momento, por favor" e não volta.

### Atualização de estado — redação da proposta e falhas (13/11/2026)

- PR `fix/proposal-and-failure-wording`: proposta como pergunta, falhas de ferramenta viram resultado (sem "um momento"), proteção do PR #4 restaurada. Livro, seção 11.53.

### Estado ao fim da fase — 13/11/2026

- Produção = `main` (arquitetura por negócio e canal). Todo PR novo sai do `main`; não há mais branch paralela.
- Pendente (pessoa usuária): apagar as branches remotas já mescladas; depois de 20/11, rodar `supabase/checks/drop-backup-20261113.sql` na produção.
- Próxima fase em aberto: aprovação da equipe (exige idempotência no Apps Script), outro negócio ou outro canal.
- Lembretes operacionais: o Apps Script precisa de "Nova versão" a cada mudança; o Run no SQL Editor de produção é clicado pela pessoa usuária (a proteção do Claude Code bloqueia); comandos `!` longos podem quebrar ao colar.

### Atualização de estado — token mascarado nos logs (14/11/2026)

- `safeError` mascara o token do bot em mensagens e stacks de erro e segue `cause` (livro 11.55). Mesma correção do agente de pedidos, onde o token vazou num `ETIMEDOUT` do `setWebhook`. 176 testes.

### Atualização de estado — canal Instagram (15/11/2026)

- Porta `POST /channels/instagram/messages` para a vitrine (`robsonlouro/vitrine-instagram`), com a mesma IA e as mesmas confirmações (livro 11.56). Variável nova no Render: `VITRINE_AGENT_SECRET`, com o mesmo valor da vitrine e do `pedidos-chatbot`. 186 testes.
- Endereço deste serviço no Render: https://barbearia-chatbot-ce56.onrender.com (é o `AGENT_SCHEDULING_URL` da vitrine e a linha `agendamento` de `vitrine_agent_urls` no Supabase `comercio-chatbot`).
- Instagram testado de ponta a ponta em 15/11, com agendar, listar e cancelar (livro 11.57). No banco de produção, `conversation_sessions.telegram_chat_id` passou a aceitar nulo.
