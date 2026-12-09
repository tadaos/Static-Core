# Parecer Codex sobre o componente Git

Entregaria G1, stage por arquivo e commit por proposta. Anteciparia a identidade de worktree para G1,
o isolamento por tarefa para a atribuição de G3 e o checkpoint para antes de habilitar descarte.

## Base no main, protocolo e CLI

- `git.ts` já usa `execFile` sem shell, prazo, limite de saída e cursor preso à instância. `api.ts` usa
  `workspace.cwd`; `router.ts` concede `git.log` via manifesto e permissão. Preservar esse contrato.
- Em `packages/protocol/components.ts`, definir operações e respostas estritas por método. O main resolve
  o repositório e monta os argumentos. Usar IDs opacos de arquivo, OIDs resolvidos ou refs completas
  validadas e pathspecs literais. Limitar opções, caminhos, bytes e tempo por operação.
- A limpeza atual de `GIT_*` e a desativação da configuração global e de sistema deixam a configuração
  local ativa. Isolar cada operação com ambiente mínimo, executável confiável e perfil de configuração
  controlado pelo app. Considerar includes, config de worktree, atributos, filtros, diff externo/textconv,
  fsmonitor, assinatura, hooks e rede implícita em clones parciais. Recusar perfis que o executor ainda
  não consegue isolar. Testar a fronteira com repositórios descartáveis, sem PTY na implementação futura.
- O Trello declara parâmetros, escopo e risco para mutations HTTP. Reaproveitar de `actions.ts` a faixa,
  a revalidação, o recibo por `requestId` e o journal. O executor Git é local e definido pelo host.
  Após interrupção com efeito incerto, reconciliar índice/refs antes de aceitar nova tentativa.
- `stcore component read` lê snapshots limitados a 32 chaves e 64 KiB por valor. Publicar resumos fixos,
  com revisão e indicação de truncamento. Propor `stcore component git` para consultas tipadas paginadas
  sob o mesmo vínculo exato. Usar `act` para propostas e `send` para conversa. Tratar dados do repo
  como conteúdo não confiável no iframe, na CLI e nos prompts encaminhados aos agentes.

## G1 · Estado, diff e histórico

- **Falta.** Resolver a raiz, o gitdir efetivo e o common dir no main. Tratar HEAD destacado, branch
  sem commit, gitfile, operações em curso e conflitos. Obter status em formato estável delimitado por NUL.
- **Cortaria.** Imagens, busca por conteúdo, comparação arbitrária e contagem de linhas geral. Estado
  resumido na primeira leitura, diff textual por arquivo sob demanda e log curto com cursor preso à base.
- **Riscos.** Varredura de não rastreados, renames e histórico concorrem por disco e CPU. Impor orçamento
  por repo e por consulta, cancelamento, deduplicação e resposta parcial explícita. Watcher com debounce
  invalida cache de árvore e metadados, inclusive refs compartilhadas e substituição atômica do índice.
  Eventos podem se perder. Revalidar no foco e sob demanda, com atualização manual se a vigia falhar.
- **Ordem.** Binding do repo, executor e limites → status/diff/log → watcher compartilhado entre cards.
  O watcher fica ativo enquanto há consumidores e publica só a nova revisão, sem recomputar tudo.

## G2 · Escrita local

- **Falta.** Fixar no pedido o HEAD, a identidade do worktree, o estado do índice e os blobs ou hunks
  revisados. Na aprovação, checar versão e precondições, adquirir os locks Git aplicáveis e registrar o
  efeito. Serializar por worktree para índice e por refs compartilhadas para operações que as alterem.
- **Cortaria.** Stage por linha, stash, amend, troca de branch, tags e descarte no primeiro corte.
  Começaria com stage/unstage por arquivo e commit explícito do conteúdo aprovado.
- **Riscos.** Agentes na CLI podem alterar índice, HEAD ou árvore durante a aprovação. A fila do main
  só coordena o app. Para commit por proposta, montar a árvore em índice temporário, publicar com CAS
  na ref esperada e especificar como reconciliar o índice real. Bloquear fluxos compartilhados cuja
  corrida ainda não possa ser resolvida. Ganchos de commit e assinatura seguem a política do executor.
- **Ordem.** Precondições, locks e recibos antes de stage; commit pelo mesmo executor de G3; hunk depois
  de diff estável com teste de obsolescência; descarte após checkpoint validado em G5.

## G3 · Proposta, revisão e atribuição

- **Falta.** Faixa com diff exato, mensagem, base e lista de arquivos. Prender proposta e comentário
  aos blobs e ao contexto do hunk. Revalidar vínculo, geração e estado revisto antes do efeito.
- **Cortaria.** Filtro de autoria por linha em árvore compartilhada. No Codex, mostrar por tarefa
  o que veio de uma worktree dedicada e distinguir isso de alteração reportada e autoria desconhecida.
- **Riscos.** Watcher registra alteração de caminho. Os hooks atuais (`SessionStart`, `UserPromptSubmit`,
  `Stop`) identificam sessão e turno. Diffs entre início e fim podem incluir edições humanas ou de
  outro agente. Se a versão do Codex oferecer evento de ferramenta apropriado, aceitar sinais opt-in
  associados a agente/geração/turno, com caminhos e hashes, sem coletar comandos nem transcrições.
  Escritas via shell, processos filhos e eventos ausentes mantêm a autoria indeterminada.
- **Ordem.** Proposta com aprovação → comentário via dispatch já existente → atribuição por tarefa,
  depois de um piloto de worktree. Manter autor Git e vínculo com agente como campos separados.

## G4 · Remotos

- **Falta.** Aprovar no host destino, protocolo, conta quando conhecida, ref e OID. Resolver a URL de
  fetch/push efetiva, incluindo reescritas, antes da faixa. Fixar o destino e permitir apenas transporte
  e helper confiáveis escolhidos pela pessoa. Credenciais ficam entre Git e helper, fora de IPC com
  iframe/agente, argv, logs e journal. Tratar login interativo no host e redigir stderr.
- **Cortaria.** Force push, remotos arbitrários e `pull` combinado. Push inicial para uma branch remota
  explícita, sem tags automáticas, push recursivo ou refspecs configuráveis pelo repo.
- **Riscos.** Configuração local pode trocar destino, helper ou programa de transporte. Desativar hooks
  e configuração de transporte do repo no perfil controlado. Em timeout de push, conferir a ref remota
  antes de repetir. Fetch altera refs e precisa do mesmo controle de concorrência.
- **Ordem.** Fetch explícito → mostrar divergência → atualizar localmente por fast-forward após validar
  o OID já buscado → push aprovado. Adiar o fluxo todo até a revisão local estar em uso.

## G5 · Worktrees e restauração

- **Falta.** Registrar tarefa, agente/geração, branch, worktree e base no host. Criar em raiz controlada,
  tratar criação parcial e exigir revisão para integrar ou remover uma árvore suja. Para checkpoint,
  definir o que entra: base/HEAD, conteúdo staged e unstaged separados e não rastreados selecionados.
- **Cortaria.** Restauração na árvore ativa, captura automática de ignorados e remoção forçada de worktree.
  Primeira recuperação abre uma worktree de revisão; aplicar à ativa exige precondições e consentimento.
- **Riscos.** `refs/stcore/...` retém objetos e é visível localmente. Excluir do log padrão e das operações
  de rede do app; documentar que `push --mirror` externo pode publicar. Exigir seleção, limites, expiração
  e remoção de refs; conteúdo capturado pode persistir nos objetos até a coleta do Git. Worktrees isolam
  índice e arquivos, com objetos, refs e parte da configuração compartilhados.
- **Ordem.** Worktree por tarefa antes da atribuição; checkpoint mínimo antes do descarte. Se houver
  conflito ou operação em curso, suspender captura/restauração até existir um contrato de recuperação.

## G6 · Conflitos, grafo, blame e GitHub

- **Falta.** Ler estágios base/ours/theirs e o contexto da operação. Mostrar revisão antes de marcar
  resolvido, com revisão do índice e precondições para continuar ou abortar.
- **Cortaria.** Escolha por bloco e GitHub neste pacote. Grafo e blame sob demanda, com limites próprios.
- **Riscos.** O significado de cada lado depende da operação, em particular no rebase. Resolver um
  arquivo e continuar a operação têm efeitos distintos. GitHub adiciona outra fronteira de credenciais.
- **Ordem.** Detectar conflitos em G1, listar e revisar antes de integrar worktrees, depois resolução
  assistida, grafo incremental e blame. GitHub fica como integração independente.

## Quatro decisões

1. **Iframe empacotado.** Main controla acesso e execução; faixa de aprovação no host. Separar
   capacidades de leitura, proposta e operação humana; preservar `git.log` para os consumidores atuais.
2. **Raiz do workspace por padrão.** Seguir terminal só por escolha explícita, usando cwd verificado
   e geração viva. Exibir repo/worktree ativo e expirar consultas e propostas se o binding mudar.
3. **Agente lê com vínculo e permissão.** Stage/commit por proposta aprovada; remoto e destrutivo só
   pela pessoa. Essas concessões governam o componente; a CLI Git do terminal segue sua própria sandbox.
4. **Primeira entrega menor que G1–G3 completos.** G1 enxuto, stage por arquivo, commit por proposta e
   comentário de revisão. Atribuição confiável fica condicionada ao piloto de worktree.

## Ideias adicionais

- Mostrar sobreposição de arquivos entre tarefas ativas antes da integração, com link para os dois diffs.
- Prévia de integração em árvore descartável, com estado limpo/conflito e lista dos arquivos atingidos.
- Exportar pacote de revisão com base, OIDs, diff selecionado e recibo sanitizado para repasse entre agentes.
