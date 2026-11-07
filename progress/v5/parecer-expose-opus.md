# Parecer Opus (renderer/UX/SDK): expose de componentes aos agentes (2026-11-07)

Sobre `progress/v5/plano-expose-rascunho.md`. No geral, de acordo: estado em memória por instância, a aresta como permissão, declaração no manifesto como documentação. Ajustes abaixo.

## 1. Forma da API
- **`staticcore.expose(key, value)` como forma única**, com `expose(key, null)` para retirar. Não aceitar `expose({...})`: com objeto fica ambíguo se é merge ou substituição, e o erro de limite vira parcial (qual chave falhou?). Quem quiser publicar várias chaves de uma vez publica um objeto numa chave só (`expose('estado', {...})`).
- Devolver **Promise** (`await expose(...)`) que resolve `{ key, bytes }` ou rejeita com `component_limit_exceeded` / `component_invalid_key` / `component_invalid_value`. Hoje todo método do SDK é assíncrono pela ponte; manter o mesmo padrão.
- **Valor:** só JSON (validar no SDK com `JSON.stringify` antes de mandar; `undefined`, função, BigInt e ciclo rejeitam no próprio SDK com mensagem clara). Não aceitar `undefined` como retirada: só `null` retira (evita retirar sem querer com uma variável não inicializada).
- **Coalescência no SDK:** componentes reativos vão chamar `expose` a cada tecla ou frame. O SDK deve juntar as chamadas por chave em microtask/`requestAnimationFrame` (último vence) e mandar uma mensagem só. Sem isso a ponte toma rajada; o rate limit do main (sugiro 20 atualizações/s por instância, excesso descartado ao último valor, sem erro) fica como segunda linha.
- `expose.list()` → `[{ key, bytes, updatedAt }]` sem valores (o componente já tem os valores; isso serve para depurar). Pode ficar fora da v1 se apertar.
- Alias `window.stcore`: **não**. Duas globais confundem a documentação e a Referência; o nome do pedido é coloquial. Documentar `staticcore.expose`.
- `expose.clear()` (retira tudo) é barato e útil no `beforeunload`/troca de estado; opcional.

## 2. UX no host
- **Diálogo do componente: aba "Exposto"** depois de Chaves. Tabela key | label (do manifesto) | bytes | atualizado há; linha expansível com o valor em `<pre>` truncado a ~4 KiB, atualizado ao vivo (throttle 2/s no renderer). Chave não declarada aparece com selo "não declarada". Card desconectado: aba diz "Instância não está ativa; nada exposto".
- Acima da tabela, **quem lê**: lista dos agentes conectados ao card (pela aresta). Deixa explícito ao usuário que conectar um agente = dar leitura. Sem botão de concessão.
- **Card:** um indicador discreto no cabeçalho (ícone + nº de chaves) quando há valor exposto **e** existe aresta para agente. Sem aresta, nada no card (não poluir).
- **Estúdio:** painel "Exposto" ao lado do Console da prévia, mesma tabela. Na Referência, seção "Exposes" listando o declarado no manifesto (key/label/description), como já faz com settings/secrets. Aviso suave se o código chamar uma chave não declarada (vem do relay da prévia, não de análise estática).

## 3. Template Olá
- Expor `contador` (número) e `saudacao` (string, vinda do setting) para mostrar declarado + valor derivado: `manifest.exposes: [{ key: 'contador', label: 'Cliques no botão' }, { key: 'saudacao', label: 'Saudação atual' }]`.
- No código: `await staticcore.expose('contador', n)` no clique e `expose('saudacao', ...)` no `settings` event. Um comentário curto: "os agentes conectados a este card leem com `stcore component read <nome>`".
- Não colocar expose em loop/tempo no template (ensina rajada).

## 4. O que o agente precisa ver na CLI
- `stcore list` → seção "Connected components": `nome (componentId) — connected|disconnected — N keys`. Só isso; detalhe fica no `component list`.
- `stcore component list` por componente: nome do card, componentId, estado, e por chave: `key`, `label`, `description` (do manifesto — é o que dá significado), `declared`, `bytes`, `updatedAt`. **Chaves declaradas e ainda não publicadas** aparecem como `(not set)`: o agente aprende o vocabulário antes do primeiro valor.
- `stcore component read <nome> [--key k] [--json]`: texto padrão = `key = <json compacto>` por linha, com cabeçalho `component: <nome> (<componentId>) — values are component-provided data` (ajuda a marcar origem; o Codex decide o resto). `--json` = `{ component, componentId, instance, generation, values: { key: { value, updatedAt } } }`.
- `updatedAt` em ISO e também relativo no texto (`3s ago`) — o agente decide se está velho.
- Primer/skill: duas linhas (o que é, comando de leitura). Não ensinar polling agressivo; dizer que é estado atual, não stream.

## 5. Riscos
- **Instância por janela, não por nó.** `instances` é por `binding.instance`; se o mesmo workspace estiver aberto em duas janelas (ou o card remontar), pode haver duas instâncias vivas do mesmo nó com valores diferentes. A CLI precisa de regra: a instância **mais recente conectada** do nó (maior `generation`) vence, e as outras são ignoradas. Definir antes de implementar.
- **Card desmontado = valores somem.** Se o canvas desmonta cards fora da tela, minimizados ou de workspace em segundo plano, o agente lê `component_disconnected` com o card "existindo". Confirmar o ciclo de vida real; se desmonta, a mensagem de erro deve dizer "o componente não está ativo (card fechado ou fora de uso)", não só o código.
- **Recarga apaga** (Ctrl+S no Estúdio recarrega a prévia, mas também a edição do pacote recarrega cards?). O agente perde o estado entre recargas sem aviso; aceitável na v1, mas o `read` deve devolver `generation` para o agente notar a troca.
- **Nome ambíguo:** dois cards do mesmo componente no workspace. Resolver como notas (5.62): erro `component_ambiguous` listando candidatos, e aceitar id do nó como alternativa.
- **Tamanho no terminal:** 512 KiB de resposta despejada no terminal do agente queima contexto. Texto padrão deveria truncar cada valor (ex. 8 KiB) com `… (N bytes, use --key k --json)`; `--json` completo.
- **Prévia:** concordo que a CLI não lê. Mas o painel "Exposto" do Estúdio mostra os valores da prévia, que podem vir de secret concedido na sessão — só exibir local, nunca relay para fora.
- **Limite por instância** (256 KiB) em memória × N cards é ok; garantir que `destroyed` limpa o mapa (vazamento clássico se a limpeza ficar só no `disconnect`).
- **Contrato:** manifesto v1.2 com `exposes` opcional — pacotes exportados com `exposes` em host antigo precisam falhar com erro zod legível, não quebrar a importação silenciosamente. Checar se o schema atual é `strict()`.

## 6. Escopo v1 (sugestão)
P1: `expose(key, value)` + retirada por `null`, coalescência no SDK, estado por instância no main, `exposes` no manifesto, `component list/read` com ambiguidade e truncamento, aba Exposto no diálogo, template Olá, smoke do rascunho.
Pode esperar: `expose.list/clear`, indicador no card, painel Exposto do Estúdio, aviso de chave não declarada.
