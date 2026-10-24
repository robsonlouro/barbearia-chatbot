# Prompt de continuidade — plataforma de agentes de atendimento

Copie o conteúdo de **“Instrução para a próxima sessão”** abaixo ao iniciar uma sessão com qualquer assistente de IA. O texto não depende de um modelo, fornecedor, interface ou servidor específico. Consulte o estado atual do repositório antes de confiar nos detalhes datados desta página.

**Atualizado em:** 24 de outubro de 2026  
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

A configuração versionada já é carregada pelo runtime da barbearia, ainda como um negócio por processo:

- `businesses/barbearia-classica.v1.json`: nome, idioma, moeda, fuso, horário, catálogo, instruções, políticas e capacidades.
- `src/business-config.js` e `src/business.js`: validação e carregamento, incluindo seleção por `BUSINESS_CONFIG_PATH`.
- `src/services.js`, `src/booking.js`, `src/config.js`, `src/ai.js` e `src/index.js`: o fluxo usa catálogo, agenda, moeda e prompt configurados. As ferramentas de IA são filtradas pela lista de capacidades.
- `.env.example` e `README.md`: documentação da configuração ativa.
- `test/business-config.test.js` e `test/services.test.js`: cobertura de validação e catálogo.
- `src/handoff.js`: parser corrigido para IDs positivos e negativos do Telegram.

Validação neste estado: 18 testes focados passaram (configuração, serviços, identidade e handoff), assim como verificações de sintaxe nos módulos de runtime alterados. A checagem local utilizou arquivos atuais do branch porque não há checkout local. Os dois jobs `test` do GitHub Actions passaram para o commit `5b61bea`; o workflow verifica sintaxe e executa `npm test`. O teste local completo não foi executado.

Limites atuais: o runtime carrega um único negócio por processo; sessões ainda não têm `business_id`; não existe roteamento de conta de canal por negócio; `src/ai.js` ainda depende diretamente do SDK OpenAI; capacidades de pedido ainda não estão habilitadas; variáveis de ambiente de negócio antigas ainda podem sobrescrever valores JSON. PR #1 permanece draft e a migração do Supabase continua sem aplicação.



### Próximos passos

1. Introduzir um contexto de execução de negócio explícito e substituir o singleton `BUSINESS` por dependências passadas ao runtime.
2. Testar dois negócios simultaneamente no mesmo processo, garantindo que catálogo, fuso, prompt e capacidades não vazem entre eles.
3. Adicionar `business_id` à identidade e persistência das conversas; preparar e testar a migração, sem aplicá-la.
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
