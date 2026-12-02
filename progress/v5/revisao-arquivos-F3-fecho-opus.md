# F3 · fechamento (Opus) · smoke F2, flakes e arrastar

Resultado: smoke inteiro passou duas vezes seguidas com o código limpo (execuções 12 e 13, `npm run build` + `node scripts/smoke.mjs`, `STCORE_NO_AUTORUN=1`, `STCORE_SHELL_ISOLATION=1`, na árvore de trabalho). Typecheck ok; vitest 170 arquivos, 1475 aprovados, 1 pulado. Sem commit.

## Causa da falha do F2 (`file list` → `files: []`)

A raiz é uma só: o card de Arquivo pertence ao main, mas o renderer regrava o layout inteiro.

1. **No teste** (inferida do código, não observada): o smoke gravava as arestas arquivo→Terminal direto no main (`saveLayout` pelo preload). O renderer não as conhece. O save seguinte dele as apaga: a primeira medida de um card novo vira `onNodesChange` → `onChange` → `updateIn`, e o mesmo acontece com o reconcile da grade. A F3 só mudou o tempo; o padrão já existia.
2. **No produto** (observada): com as arestas feitas pelo Conectar, o dump do menu mostrou o renderer sem `notas.txt` nas execuções 4 e 8, e também sem `digitalizado.pdf` na 4. O main tinha os dois. Uma gravação montada a partir de um render anterior ao `canvas:card` tira do renderer os cards de Arquivo recém-anunciados. O main os mantém (`reconcileFileCards`), mas o canvas não os mostra até recarregar. No uso real, soltar vários arquivos de uma vez (F3) ou abri-los em sequência perdia cards na tela. Na execução 11, com log temporário, a regra nova segurou `digitalizado.pdf` (`[diag-kept] digitalizado.pdf`).

## Correção

- `src/renderer/keep-files.ts` (novo) e `keep-files.test.ts` (novo, 3 testes): uma gravação do renderer nunca tira um card de Arquivo que a vista tem. Só o `canvas:card` `removed` o tira, e o `file:remove` do main o anuncia antes de responder. O card volta no mesmo índice, com as arestas dele. Notas e terminais ficam fora da regra.
- `src/renderer/src.tsx`: `updateIn` passa por `keepFiles`.
- `scripts/smoke.mjs`, bloco F2: as arestas são feitas pelo Conectar do Terminal. O teste espera o menu abrir e as anteriores aparecerem como "já ligado". A remoção é por Conexões → Remover conexão. Se o menu falhar, sai um dump. Nenhuma espera fixa.
- Contrato 6.6, seção "DesktopApi e IPC": a frase "O renderer não entrega caminhos ao main" contradizia a F3 e ganhou a exceção do arrastar, além da nota sobre o filtro do seletor.
- Removi os diagnósticos temporários deixados por outra sessão: `console.warn('[diag-session]'…)` em `src/renderer/src.tsx`, e no smoke o listener `diagSessions` e o dump no clique do Dev.

Tentativas descartadas:
- v1, "anunciado e ainda não gravado": falhou na linha 741 nas duas execuções (5 e 6). A falha voltou na execução 10 sem nenhum card de Arquivo em jogo, então provavelmente não era da v1 (ver abaixo).
- v2, "até o commit do render": ainda perdeu `notas.txt` na execução 8. Algum gravador continua montando o layout a partir de um estado velho; não identifiquei qual, e a regra de posse dispensa saber.

**Risco residual:** a mesma perda pode atingir notas e terminais criados por agente (`canvas:card` seguido de uma gravação velha). O main mantém esses cards (`noteCards.reconcile`), mas a tela pode não mostrá-los até recarregar. Não corrigi.

## Outras falhas

- **Linha 741/742, startup pré-digitado embaralhado** (`PS…projde--modelopus--advisoropus`): falhou em 3 de 11 execuções (5, 6 e 10). Na 10 ainda não havia card de Arquivo, então é instabilidade da leitura. Um refit faz o PSReadLine redesenhar a linha quebrada a partir do cursor, e o começo sai truncado tanto nas linhas do DOM quanto no fluxo do PTY. Correção no smoke: a checagem "não rodou" exige só o fim do texto digitado depois do último prompt, sem quebra de linha. Uma linha executada teria um prompt novo depois dela. A checagem "foi digitado" continua exigindo o texto inteiro.
- **G6, Ctrl+Alt+seta não devolve o foco de digitação ao Terminal** (linha ~1129): falhou nas execuções 2, 3 e 7. As duas primeiras são anteriores a qualquer mudança minha no produto; nas execuções 2 e 3 só havia mudado o bloco F2, que roda depois. Não reproduziu com o diagnóstico ligado (10 e 11) nem nas 12 e 13. Fica em aberto. A guarda `disposed` do Codex em `use-terminal-view.ts` só afeta o attach do snapshot e não o foco, então não tenho evidência de que seja a causa.
- **Linha 1936, Tarefas não conectou em 20 s**: uma vez (execução 9), não repetiu.
- **Menu Dev do Legado** (antiga linha 738, agora ~785): não falhou em nenhuma das execuções que chegaram até ele (todas exceto 5, 6 e 10, que pararam antes).

## Arrastar (item 3)

Seletor, Localizar (`pick` em `src/main/wiring/files.ts`) e `file:open-dropped` passam todos por `validateSelection`. Ela confere a extensão com `selectedSource` e depois roda `inspectLocal`: caminho local, ancestrais sem link ou junção, arquivo regular e `realpath` igual ao caminho. A seção F3 do contrato já dizia isso; ajustei a frase geral da seção "DesktopApi e IPC".

## Arquivos para o gate (`-Files`)

O gate exporta o índice, então os arquivos novos e as mudanças fora do índice precisam ser passados explicitamente:

`src/renderer/keep-files.ts,src/renderer/keep-files.test.ts,src/renderer/src.tsx,scripts/smoke.mjs,progress/v5/contratos/6.6-arquivo.md,progress/v5/revisao-arquivos-F3-fecho-opus.md`

`src/renderer/canvas/Canvas.tsx` também tem uma mudança fora do índice que não é minha (comentário do arrastar). As execuções rodaram com ela.
