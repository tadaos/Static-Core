# Proposta: componente Git (rascunho para parecer)

Data: 2026-12-09. Autor: Fable. Estado: rascunho, nada decidido. O usuário gostou das
propostas e pediu a opinião dos agentes, fase por fase, antes de tomar as decisões.

## Ponto de partida no código

- O protocolo de componentes já tem uma capacidade Git só de leitura do log:
  `src/main/components/git.ts` (paginado por cursor, ambiente sem `GIT_*`, config global e
  de sistema desligadas, prazo de 5 s, sem shell).
- O modelo de componentes (iframe + ponte, `exposes`, `actions` com risco e concessão,
  mensagens, `stcore component read|act|send`) é a base candidata.

## Ideia central

Não é um clone de cliente Git. É um Git pensado para quem trabalha com vários agentes no
mesmo repositório: ver o que cada agente mudou, revisar, aprovar e desfazer.

## Funcionalidades

1. Estado (leitura): branch, ahead/behind, operação em andamento (merge, rebase,
   cherry-pick), conflitos; arquivos staged, modificados e não rastreados com contagem de
   linhas; atualização por watcher em `.git` e na árvore, sem polling.
2. Diff: por arquivo, unificado ou lado a lado, realce de sintaxe, navegação por hunk;
   imagens; aviso para binário ou arquivo grande; comparar working tree, index, HEAD e
   qualquer par de commits ou branches.
3. Histórico: grafo de commits com branches e tags, virtualizado; busca por mensagem,
   autor, caminho e conteúdo (`-S`); detalhe do commit, histórico de arquivo, blame.
4. Escrita local: stage e unstage por arquivo, hunk e linha; commit, amend, descartar
   (destrutivo, com confirmação); branches; stash; tags; cherry-pick e revert.
5. Remoto: fetch, pull (ff-only por padrão), push pelo credential helper do sistema, sem
   o staticCore guardar segredo; force push só `--force-with-lease`, destrutivo.
6. Só o staticCore pode fazer:
   - Quem mexeu em quê: atribuir alterações do working tree ao agente que as fez e
     filtrar o diff por agente.
   - Revisão com "Pedir ao agente": comentar num hunk e mandar ao terminal ligado, no
     padrão das observações do card de Arquivo.
   - Commit por proposta: o agente propõe arquivos e mensagem; a pessoa revisa e aprova
     na faixa. Agente não commita direto sem concessão.
   - Exposes para agentes: `status`, `changes`, `diff.<arquivo>`, `log`, `branches`.
   - Worktree por agente: criar worktree, abrir terminal nele, ver lado a lado, trazer o
     trabalho de volta (merge ou cherry-pick).
   - Ponto de restauração: snapshot em ref escondida (`refs/stcore/...`) antes de
     despachar uma tarefa; "voltar ao estado de antes do agente".
   - Conflitos: lista, escolha por lado em cada bloco, ou pedir ao agente para resolver
     com revisão do resultado.
7. GitHub (opcional, depois): PR da branch, CI, comentários de revisão, via `gh` ou token
   no cofre de segredos.

## Fases

| Fase | Entrega |
|---|---|
| G1 | Estado + diff + histórico, só leitura, com exposes para agentes |
| G2 | Stage por hunk, commit, descartar, branches, stash |
| G3 | Proposta de commit do agente, comentários em hunk, atribuição por agente |
| G4 | Fetch, pull, push |
| G5 | Worktrees por agente e ponto de restauração |
| G6 | Conflitos, grafo completo, blame, GitHub |

## Decisões em aberto (com a recomendação do Fable)

1. Componente em iframe ou card nativo? Recomendação: componente, estendendo a capacidade
   `git` do protocolo com operações fechadas (nunca argumentos livres).
2. Qual repositório o card mostra? Recomendação: cwd do workspace por padrão, com opção de
   seguir o terminal ligado (necessário para worktrees).
3. Até onde o agente escreve? Recomendação: leitura livre; stage e commit por proposta
   aprovada; push e tudo que é destrutivo só pela pessoa.
4. Escopo da primeira entrega: G1 a G3; G4 em diante espera o uso real.
