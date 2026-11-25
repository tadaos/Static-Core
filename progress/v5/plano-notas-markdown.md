# Plano: nota como visualizador de Markdown

2026-11-25. Pareceres: `parecer-notas-markdown-opus.md` (UI) e `parecer-notas-markdown-codex.md` (segurança).
O Markdown continua sendo a fonte canônica no SQLite; CLI, `note:changed` e CAS de revisão não mudam de contrato.

## Decisões do usuário (2026-11-25)

1. **Modo:** nota com texto abre em Ler; vazia abre em Editar. Botão no cabeçalho, duplo clique no corpo entra em Editar, Esc volta a Ler. Modo salvo por nota (`data.mode`).
2. **Links:** Ctrl+clique abre; clique simples não faz nada além de selecionar. Só `https:`, no navegador do sistema.
3. **Checklist:** clicável; grava pelo CAS da revisão exibida.
4. **Imagens:** só o texto alternativo e o destino; um botão "Exibir" carrega aquela imagem sob demanda.

## Decisões de coordenação (o usuário pode reverter)

- **Render:** `marked` só como lexer (`marked.lexer`, GFM, versão exata) e um renderizador nosso de tokens para nós React, com lista fechada de elementos. Sem `innerHTML`, sem DOMPurify, sem `react-markdown`. Concilia os dois pareceres: uma dependência sem transitivas (Opus) e nenhum caminho de HTML cru (Codex). Token `html` vira texto. Os tokens trazem `raw`, o que dá o offset de origem para o checkbox.
- **Imagens sem mexer na CSP:** o botão pede ao main, que busca (`https:` apenas, mesma política de destino/DNS do `http.request` dos componentes, sem redirecionar para fora dela, `content-type` em `image/png|jpeg|gif|webp`, sem SVG, teto de 5 MiB, prazo) e devolve `data:`; a CSP atual já aceita `img-src data:`. Nada persiste: recarregar o card volta ao texto.
- **Links:** IPC `note:open-link` validado no main (remetente = janela principal, `new URL`, `https:`, host presente, sem credenciais) antes de `shell.openExternal`. `will-navigate` e `window.open` seguem negados. Relativos, `//host`, `file:`, UNC, `javascript:`, `data:` viram texto.
- **Teto:** guarda comum de 65.536 unidades UTF-16 no `Store.saveNote` (o `edit` do CLI hoje pode compor acima do teto). Nota legada maior abre em texto simples.
- **Realce de código** fica fora desta frente (backlog); bloco de código sai monoespaçado.

## Fatias

| # | O que | Arquivos | Quem | Revisão |
|---|---|---|---|---|
| K1 | Ler/Editar: dep `marked`; `note-markdown.tsx` (tokens → React, lista fechada, limite de profundidade/nós, fallback textual); modo em `data.mode`, botão, duplo clique, Esc, foco A2a só em Editar; seleção e cópia em Ler; estilos `.note-md` com tokens; adopt preserva rolagem (fica no fim se estava no fim) | `package.json`, lock, `src/renderer/cards/note-markdown.tsx` + teste, `NoteCard.tsx`, `style.css`, smoke | Opus | Codex (o renderizador é fronteira de confiança) |
| K2 | Guarda de tamanho no store + nota legada | `src/main` store/session-services + testes | Codex | Opus |
| K3 | Checklist clicável: offset pelo `raw` do token, troca só o marcador, recusa em conflito, em `saving` ou em revisão obsoleta | `note-markdown.tsx`, `NoteCard.tsx`, testes (itens iguais, aninhados, CRLF), smoke | Opus | só gate |
| K4 | Links por Ctrl+clique: IPC `note:open-link` | protocolo, preload, `src/main/wiring/*` + testes (Codex); handler e dica "Ctrl+clique" no renderer (Opus) | Codex + Opus | cruzada |
| K5 | Imagem sob demanda: IPC `note:load-image` e botão "Exibir" | idem K4 | Codex + Opus | cruzada |
| K6 | Fechamento: smoke completo, contrato, README, PROGRESS; maximizada em Ler com largura de leitura | docs, smoke, `style.css` | Opus | só gate |

K1 e K2 correm em paralelo (arquivos disjuntos). K3 a K5 em sequência depois da K1.

## Ressalvas dos agentes (aceite do plano, 2026-11-25)

Opus e Codex aceitaram (a) lexer + renderizador próprio, (b) imagem pelo main, (c) `note:open-link`, (d) K1–K6.

- K3: o token traz `raw` (um trecho), não offset absoluto, e o `marked.lexer` troca CRLF/CR por LF antes de tokenizar. O offset é recalculado sobre o texto original; só grava se o marcador `[ ]`/`[x]` estiver naquela posição do Markdown original e na revisão exibida.
- K4: validar que o pedido vem do frame principal da janela.
- K5: IP validado e fixado na conexão; o teto de 5 MiB vale durante a leitura, não só pelo cabeçalho.

## Testes obrigatórios

- HTML cru, atributos de evento, SVG, iframe e webview pelas três entradas (editor, `stcore note write`, append de componente): DOM só com elementos permitidos, nada executa.
- Ler uma nota produz zero rede, zero navegação, zero janela, zero abertura externa.
- Links: caixa mista, caracteres de controle, relativos, UNC, credenciais; rejeição conferida também no main.
- Imagem: tipo errado, SVG, acima do teto, destino privado, redirecionamento.
- Teto exato e uma unidade acima; `edit` cujo resultado excede; aninhamento profundo e rajada de `note:changed` (última revisão visível).
- Checkbox: itens repetidos, clique com revisão obsoleta, concorrência com append externo.

## Fluxo

Opus ou Codex implementa sem commitar, o outro revisa onde a tabela pede, Fable roda o gate e commita. `/clear` nos agentes a cada fatia. TS só por Edit/Write.
