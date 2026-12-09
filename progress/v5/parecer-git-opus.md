# Parecer do Opus: componente Git

Data: 2026-12-09. Sobre `progress/v5/proposta-git.md`. Foco: UI do card e lado Claude Code.
Só planejamento; nada implementado.

## Leitura do código que muda o plano

- `ComponentGit` hoje é um método (`log`) com env limpo, prazo de 5 s, `maxBuffer` 1 MiB e
  saída sanitizada. Bom molde, mas diff e status estouram 1 MiB e 5 s em repo real: precisa
  de streaming/paginação por arquivo e prazo por operação, não um teto global.
- `actions` do manifesto (Trello) são HTTP: `method/origin/path/params`. Git não cabe nesse
  formato. Precisa de um tipo novo de ação (`kind: "git"`, `op` de lista fechada, params
  tipados: `paths[]`, `hunkId`, `message`), reaproveitando risco, concessão e a faixa de
  aprovação já existentes. Isso é a maior peça de protocolo e deveria ser desenhada em G1,
  mesmo que só usada em G2.
- Hooks do Claude são opcionais e desligados por padrão (D61) e só cobrem `SessionStart`,
  `UserPromptSubmit` e `Stop`. Qualquer atribuição que dependa de hook não pode ser a base.

## Por fase

### G1: estado, diff, histórico (leitura) + exposes
- Falta: modelo de "snapshot" do repo (HEAD, index tree, worktree tree) com id, para o
  card e os exposes falarem da mesma coisa; diff com id estável de hunk (hash de caminho +
  cabeçalho + conteúdo), base de tudo que vem depois (comentário, stage, atribuição).
- Falta: watcher com debounce e "repo grande" (limite de arquivos, ignorar `node_modules`
  pelo próprio `git status`, nunca varrer a árvore pelo Node).
- UI: diff renderizado no iframe com lista de arquivos à esquerda, hunks dobráveis,
  unificado por padrão (card é estreito; lado a lado só acima de ~900 px). Realce com uma
  lib pequena empacotada (Shiki é pesado; Prism/hljs por linguagem sob demanda).
  Virtualizar por linha; arquivo > ~5k linhas abre recolhido.
- Cortaria: grafo (fica lista linear com rótulos de branch/tag), busca `-S`, imagens.
- Risco: o conteúdo do diff é dado não confiável dentro do iframe (texto puro sempre, nada
  de HTML/markdown renderizado do repo); nomes de arquivo com controle/bidi.

### G2: stage por hunk, commit, descartar, branches, stash
- Falta: `git apply --cached` com patch gerado no main a partir do hunkId (nunca patch
  vindo do iframe); checar que o snapshot não mudou entre ver e aplicar (senão recusa e
  recarrega). Stage por linha só depois, é onde nascem os bugs.
- Cortaria: tags, cherry-pick/revert, stash além de push/pop/list. Branches: criar e trocar
  só com árvore limpa.
- Descartar: antes de qualquer descarte, gravar o blob/árvore numa ref escondida (o ponto
  de restauração de G5 nasce aqui, barato) e oferecer "desfazer" por alguns minutos.
- Risco: hooks de pre-commit do repo rodam código; `core.hooksPath` e `commit.gpgsign`
  vêm da config local. Decidir: rodar hooks (padrão do Git, o usuário espera) mas com prazo
  longo e saída visível no card; assinatura herdada da config local.

### G3: proposta de commit, comentário em hunk, atribuição
- É o diferencial; deveria vir antes de G2 no que for possível (ver Ordem).
- Proposta: agente chama `stcore git propose --paths ... --message ...`; o main congela o
  patch (não a lista de caminhos: o conteúdo pode mudar depois) e a faixa mostra o diff
  exato que será commitado. Se a árvore mudar nesses arquivos, a proposta fica "base
  antiga" (mesmo padrão do card de Arquivo). Aprovar = aplicar o patch congelado num index
  temporário (`GIT_INDEX_FILE`) e commitar dali, sem tocar no stage da pessoa.
- Comentário em hunk: igual às observações do Arquivo (âncora = hunkId + linha), com
  "Pedir ao agente" levando o hunk como dado não confiável. Quando o hunk some, a
  observação vira "resolvida/obsoleta", não é apagada.
- Atribuição: ver seção própria; é a parte mais arriscada da proposta.

### G4: fetch, pull, push
- Concordo em esperar uso real. Push só pela pessoa. Credential helper do sistema exige
  NÃO zerar a config global (hoje `GIT_CONFIG_GLOBAL=/dev/null` desliga o helper e o
  `user.name`): separar perfis de env, "leitura isolada" e "escrita com config do usuário".
  Isso afeta já o commit de G2 (sem config global não há autor).

### G5: worktrees e ponto de restauração
- Restauração sai daqui e vai para G2/G3 (é barata e sustenta descartar e atribuição).
- Worktree: botão no card "novo agente em worktree" cria `git worktree add` numa pasta sob a
  raiz de trabalho do workspace, abre terminal com aquele cwd e liga ao card. No canvas, o
  card Git pode ter "modo lado a lado": uma coluna por worktree com branch, ahead/behind e
  arquivos tocados; clicar abre o diff daquela worktree contra a base.
- "Trazer de volta": preferir proposta de merge/cherry-pick que passa pela mesma faixa de
  aprovação, com prévia de conflito (`git merge-tree --write-tree`, sem tocar a árvore).
- Risco: worktree órfã quando o terminal fecha; limpeza só com confirmação e só se limpa.

### G6: conflitos, grafo, blame, GitHub
- Conflitos sobem: rebase/merge travado é o momento em que o usuário mais precisa do card,
  e agentes produzem isso. Pelo menos a lista de conflitos + "abrir no editor" + "pedir ao
  agente" deveria entrar com G4 (pull). Escolha por bloco fica em G6.
- Grafo: lane layout próprio em canvas 2D virtualizado; libs prontas são pesadas ou mortas.
  Só vale se houver várias branches de agente (G5); antes disso é enfeite.
- GitHub: via `gh` existente na máquina, não token no cofre, enquanto for possível.

## Atribuição por agente (lado Claude Code)

Recomendo NÃO basear em hooks de ferramenta. Motivos: hooks desligados por padrão; só temos
`SessionStart/UserPromptSubmit/Stop`; um `PostToolUse` por edição dispara PowerShell
codificado a cada tool call no Windows (lento, prazo de 3 s); e não cobre Codex nem edições
feitas por comandos de shell (`sed`, geradores, `npm install`).

Proposta: snapshot por turno, sem hook. O main já sabe quando um turno começa (entrega da
mensagem) e termina (ocioso por tela/OSC 7501, `Stop` quando há hook). Em cada fronteira,
gravar a árvore de trabalho como tree object com index temporário (`GIT_INDEX_FILE` +
`git add -A` + `write-tree`; respeita `.gitignore`) e guardar `(agente, turno, tree antes,
tree depois)` em `refs/stcore/turns/...`. Diff entre os dois = o que mudou no turno.
- Funciona igual para Claude, Codex e terminal comum; dá o ponto de restauração de graça
  ("voltar a antes do turno N").
- Dois agentes no mesmo cwd ao mesmo tempo: turnos sobrepostos geram mudança ambígua; o card
  marca "misto (A, B)" em vez de chutar. É o argumento natural para worktrees.
- Edição manual da pessoa entre turnos aparece como "pessoa".
- Hook `PostToolUse` (quando ligado) vira só refinamento: marca caminho por caminho dentro
  do turno. Opcional, nunca necessário.
- Custo: `add -A` em repo grande pode levar segundos; rodar fora do caminho da entrega,
  com limite e desistência registrada ("turno sem snapshot").

## Decisões em aberto

1. Iframe ou nativo: iframe, concordo. Mas o diff vem pronto e sanitizado do main (lista
   de linhas com tipo), o iframe só desenha. Ações como tipo novo `git` no manifesto.
2. Qual repo: cwd do workspace por padrão, e "seguir terminal ligado" já em G1 (é barato e
   evita retrabalho em G5). Mostrar sempre o caminho e a branch no cabeçalho.
3. Até onde o agente escreve: concordo, com um ajuste: o agente nunca faz `stage` no index
   da pessoa nem por proposta; proposta usa index temporário. Leitura livre só para os
   agentes ligados ao card (mesma regra das arestas).
4. Escopo: G1 + o núcleo de G3 (proposta de commit, comentário em hunk, snapshot por turno)
   + o mínimo de G2 que a pessoa precisa (commit do que está staged, stage/unstage por
   arquivo). Stage por hunk/linha, branches e stash completos ficam para depois.

## Ordem que eu proporia

G1 (com tipo de ação git e hunkId) → G3a (snapshot por turno + restauração + atribuição)
→ G3b (proposta de commit + comentário em hunk) → G2 mínimo → G4 + lista de conflitos →
G5 worktrees → G6.

## Ideias que a proposta não tem

- Linha do tempo por turno: faixa horizontal no card com um ponto por turno de cada agente;
  clicar mostra o diff do turno, "reverter este turno" gera patch reverso como proposta.
- Diff no próprio terminal: aresta card Git → terminal mostra no cabeçalho do terminal
  "+12 −3 em 4 arquivos neste turno"; clicar foca o card no turno.
- Mensagem de commit sugerida a partir do resumo do turno (o agente já escreve um relatório
  final); a pessoa edita na faixa.
- Expose `turns` para agentes: um revisor ligado lê "o que o agente X mudou no turno N" sem
  diff do repo inteiro; liga com a regra "Opus revisa, Codex corrige".
- Guarda de segredo: aviso na proposta e no commit se o patch tem `.env`, chave privada ou
  padrão de token (regex local, sem serviço externo).
- Card de Arquivo ↔ Git: arquivo versionado mostra "alterado desde HEAD" e abre o diff.
- `.gitignore` sugerido para o que agentes geram (`.cache`, logs) quando o status explode.
