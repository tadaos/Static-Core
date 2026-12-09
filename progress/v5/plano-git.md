# Plano: componente Git

Data: 2026-12-09. Base: `proposta-git.md`, `parecer-git-opus.md`, `parecer-git-codex.md`.
O usuário delegou as decisões ao Fable e mandou iniciar. Tarefas com prefixo `GT` (o `G` já é
do modo grade no ledger).

## Decisões

1. Componente de fábrica em iframe (`components/git`). O main resolve o repositório, monta os
   argumentos e entrega dados prontos e sanitizados; o iframe só desenha texto puro.
2. Repositório: raiz do workspace por padrão. "Seguir terminal ligado" é escolha explícita da
   pessoa no card, com cwd verificado; consultas e propostas vencem se o vínculo mudar.
3. Agente lê pelos exposes e por consulta tipada, só com aresta. Agente escreve só por proposta
   aprovada pela pessoa, aplicada em índice temporário (nunca no stage da pessoa). Remoto e
   destrutivo só a pessoa. Sem "aprovar sempre" nesta frente.
4. Operações Git são uma lista fechada por método no protocolo. Nenhum argumento livre, nenhum
   patch vindo do iframe, pathspec sempre literal, refs e OIDs validados.
5. Dois perfis de ambiente: leitura isolada (o de hoje, mais `--no-ext-diff`, `--no-textconv`,
   sem hooks, sem fsmonitor, sem rede implícita) e escrita com a identidade da pessoa (só a
   partir da GT6). Repositório com config que o executor não consegue isolar é recusado com
   código próprio, não lido pela metade.
6. Atribuição: snapshot da árvore por turno (Opus), mostrado como "mudou neste turno", nunca
   como autoria certa; turnos sobrepostos no mesmo cwd aparecem como "misto". Autoria confiável
   vem com worktree por tarefa (Codex), no lote E.
7. Checkpoint em ref escondida é pré-requisito de qualquer descarte. Refs `refs/stcore/...`
   com limite, expiração e fora de log e rede do app.
8. Hooks de commit do repositório: rodam no commit manual da pessoa, com saída visível; não
   rodam no commit por proposta. Rever no lote C com o executor de escrita na mão.
9. Fora desta frente até haver uso real: stage por linha, amend, tags, cherry-pick, force push,
   pull combinado, grafo, blame, busca por conteúdo, diff de imagem, GitHub.

## Divisão de trabalho

O plano do Codex é menor que o dos outros. Por isso:

- Opus stCore: implementa main, protocolo, CLI e contrato.
- Sonnet stCore: implementa a UI do componente (`components/git`), que entra só com o gate.
- Codex stCore: só revisão de segurança do diff de host de cada tarefa marcada "revisão",
  curta: achados P1/P2 com arquivo e linha, APROVO ou RECUSO, sem reescrever e sem rodar
  testes de PTY. Uma reentrega por tarefa; depois disso o Fable decide.
- Fable: gate (`scripts/gate.ps1`), commit, ledger.

Regras de sempre: TS só por Edit/Write (apply_patch no Codex), entrega por
`maestri ask "Fable stCore"`, ninguém além do Fable commita, `src/main/primer.ts` tem alteração
alheia não commitada e fica intocado.

## Lote A: leitura

- GT1 (Opus; revisão Codex). Protocolo e main.
  - Vínculo do repositório: raiz, gitdir efetivo, common dir e identidade do worktree; HEAD
    destacado, branch sem commit, gitfile.
  - Executor com operações fechadas, prazo e teto de bytes por operação, cancelamento,
    deduplicação de consultas iguais em voo. `git.log` atual preservado.
  - `git.status`: porcelain v2 `-z`; branch, upstream, ahead/behind, operação em andamento,
    conflitos, grupos staged/modificado/não rastreado com teto e `truncated`; `revision`
    (id do snapshot: HEAD + hash do índice + resumo do status).
  - `git.diff`: um arquivo por pedido (id opaco vindo do status), lado `worktree|index`, ou
    commit do log; linhas já tipadas (contexto, mais, menos), hunks com `hunkId` estável
    (hash de caminho + cabeçalho + conteúdo), binário e arquivo grande sinalizados, teto.
  - Manifesto e SDK (`staticcore.git.status/diff/log`), concessão como a do `git.log`.
  - Testes com repositórios descartáveis, sem PTY. Contrato 6.4, seção nova.
- GT2 (Opus; revisão Codex). Vigia e vínculo.
  - Watcher compartilhado por repositório enquanto houver card visível, com debounce; evento
    `git` só com a nova `revision`. Revalida no foco; atualização manual se a vigia falhar.
  - "Seguir terminal ligado": `git.bind` com alvo opaco entre os terminais ligados por aresta.
- GT3 (Sonnet). `components/git`.
  - Cabeçalho com caminho, branch, ahead/behind e operação em andamento; lista de arquivos por
    grupo; diff unificado com hunks dobráveis, virtualizado por linha, arquivo grande
    recolhido; log linear paginado com detalhe do commit; estados (sem repositório, Git
    ausente, recusado, truncado). Sem realce de sintaxe nesta tarefa.
  - Exposes `status`, `changes`, `log`; mensagens estritas `{"op":"diff","id":...}` publicando
    `diff.<id>` e `{"op":"refresh"}`; resultado em `requests`.
- GT4 (Opus). Smoke com repositório descartável, README, ledger.

## Lote B: turnos

- GT5 (Opus; revisão Codex). Snapshot por turno: árvore gravada por índice temporário nas
  fronteiras de turno que o main já conhece, fora do caminho da entrega, com limite e
  desistência registrada; `refs/stcore/turns/...` com expiração; `git.turns` e diff de turno.
- GT6 (Sonnet). Linha do tempo por turno no card; expose `turns`; resumo "+N −M neste turno".

## Lote C: proposta e revisão

- GT7 (Opus; revisão Codex). Ação `kind: "git"` no manifesto reaproveitando faixa, risco,
  recibo e diário; perfil de escrita; `stcore component act` com `propose` (caminhos e
  mensagem): o main congela o patch, marca "base antiga" se a árvore mudar, e ao aprovar
  commita por índice temporário com CAS na ref. Aviso de segredo no patch.
- GT8 (Opus + Sonnet). Comentário em hunk com "Pedir ao agente" (âncora `hunkId` + linha, dado
  não confiável), obsoleto quando o hunk some; faixa de proposta no card.

## Depois (ordem, sem detalhar ainda)

- Lote D: stage e unstage por arquivo, commit da pessoa, descartar com checkpoint e desfazer.
- Lote E: worktree por tarefa, sobreposição entre tarefas, prévia de integração.
- Lote F: fetch, fast-forward, push aprovado com destino resolvido.
- Lote G: resolução de conflitos por bloco, grafo, blame, GitHub.
