# Plano: card Vitrine

Data: 2026-12-24. Pedido do usuário: os agentes precisam de um lugar para mostrar o que fizeram
(opções de landing page em HTML, imagens, textos, Markdown), vários itens num card só, e a pessoa
troca entre eles. Tarefas com prefixo `VT`.

## Decisões do usuário (2026-12-24)

1. **Card nativo**, não componente de iframe. O iframe de componente proíbe página aninhada
   (`frame-src 'none'`) e as mensagens de agente param em 16 KiB.
2. **O HTML mostrado pode usar a internet** (fontes, CDN, imagens remotas), isolado do app e sem
   os logins da pessoa.
3. **Mostrar e escolher**: cada item tem "Escolher esta" e um comentário, que vão como mensagem ao
   agente.

## Desenho

**Nó.** Tipo `showcase`, nome padrão "Vitrine" (nomes únicos, contrato 6.1 §10). Só agente cria;
não entra no menu de criar card. O estado é do main, numa tabela própria (como `notes`): o
`data` do nó leva só o título, e um `layout:save` do renderer nunca muda os itens.

**Itens.** Até 24 por vitrine: `{ id, title, kind, path, note? }`. `path` é absoluto e, com links
resolvidos, fica dentro da pasta do projeto ou do worktree da conversa; fora disso o item é
recusado com um erro que diz para salvar o arquivo no projeto. O tipo vem da extensão:

| kind | extensões | como aparece |
|---|---|---|
| `html` | .html .htm | a página, num `<webview>` isolado |
| `image` | .png .jpg .jpeg .gif .webp .avif .svg | página do host com um `<img>` (o SVG nunca roda script) |
| `media` | .mp4 .webm .mp3 .wav .ogg | página do host com `<video>`/`<audio>`; o protocolo atende `Range` |
| `markdown` | .md .markdown | o leitor das notas (`note-markdown`), só leitura |
| `text` | qualquer outro arquivo que seja texto UTF-8 | `<pre>` monoespaçado, texto puro |

Limites: 32 MiB por arquivo servido (512 MiB para `media`, em stream), 1 MiB para `markdown` e
`text`. PDF e Office ficam com o card de Arquivo.

**Ferramenta do agente.** `show` no servidor MCP `stcore` (método `showcase.show`, em
`ENGINE_METHODS`):

```
show({ name?, items: [{ path, title?, note? }], mode?: 'replace' | 'append' })
```

- Sem `name`, ou com um nome que não é de uma vitrine ligada ao card do agente: cria o card ao
  lado do card do agente, já ligado a ele (como `note_create`), com esse nome ou "Vitrine".
- Com o nome de uma vitrine ligada: atualiza (`replace` troca a lista, `append` acrescenta).
  Um item com o mesmo `path` mantém o `id`. A aresta é a permissão, como no resto.
- Responde o nome do card e, por item, o tipo ou o motivo da recusa. Nenhum item válido: erro,
  nada criado.
- `list` passa a trazer as vitrines ligadas: nome, quantos itens e qual foi escolhido.

**Página isolada.** Esquema novo `stcore-show` (standard, secure, fetch, stream), no molde de
`files/views.ts`: uma sessão por vista, em memória, sem preload; permissões, downloads, popups e
devtools negados; reserva de anexação por `WebviewAttach` (tipo `showcase`).

- Um item `html` é servido de `stcore-show://v-<vista>/g<geração>/i/<item>/…`, com raiz na pasta
  do arquivo. Dali para baixo só saem arquivos de extensão web (html, css, js, mjs, json, map,
  wasm, txt, imagens, fontes, mídia), nunca um segmento que comece com `.`, e o caminho real tem
  de continuar dentro da raiz. **Limite declarado:** a página lê qualquer arquivo dessas
  extensões abaixo da pasta dela e tem internet; quem escreveu a página foi o agente da pessoa.
- Rede: sub-recursos e subframes `http(s)`/`ws(s)` passam; o frame principal só navega dentro da
  base do item. Link para fora não abre (fica para depois).
- `image` e `media` usam uma página do host com CSP fechada; o arquivo sai por uma rota própria.
- `markdown` e `text` não usam webview: o renderer pede o texto por IPC e desenha.

**Atualização.** `show` de novo no mesmo card recarrega o item mostrado. Enquanto um item está
na tela, o main confere tamanho e data do arquivo a cada 2 s e avisa o renderer, que recarrega.
Há também um botão Recarregar.

**Card.** Cabeçalho comum. Corpo: faixa dos itens (glifo do tipo, título, ✓ no escolhido),
setas e contador "2/5", ←/→ com o card ativo, a nota do item, a vista. Rodapé: **Escolher esta**,
campo de comentário (até 2000 caracteres) e Enviar. Menu do item: Mostrar na pasta. Descarrega
como o card de Arquivo (F1), maximiza e entra na grade como os outros.

**Retorno ao agente.** O main monta o texto (nunca o renderer), no molde do pedido do card de
Arquivo, e entrega pelo mesmo caminho (`dispatcher`, fila de pedidos): vitrine, item (posição,
título, caminho), "escolhido" quando for o caso e o comentário da pessoa. Alvo: a conversa que
chamou `show` por último, se o card dela ainda está ligado; senão o único agente ligado; com
mais de um, a pessoa escolhe. Sem agente ligado, o rodapé diz para ligar um. O item escolhido
fica gravado.

## Fora da v1

PDF e Office, realce de código, abrir link externo, diff entre versões, histórico de versões de
um item, conteúdo em linha (sem arquivo), a pessoa criar ou editar a vitrine, captura de tela da
página para o agente.

## Tarefas

- **VT1 (Opus).** Protocolo (`packages/protocol/showcase.ts`), banco, serviço do main
  (`src/main/showcase/`), esquema e vistas, IPC e preload, `showcase.show` no dispatcher e no
  `list`, CLI e ferramenta MCP `show`, texto de orientação do MCP, testes vitest, contrato
  `contratos/6.11-vitrine.md`. Revisão de segurança do diff de host pelo Fable.
- **VT2 (Opus).** Renderer: `ShowcaseCard`, registro no canvas, grade, descarga, maximizar;
  smoke (um card de agente chama `show`, o card aparece ligado, troca de item, HTML desenhado,
  escolher entra na fila); README; registro no `PROGRESS.md`.
