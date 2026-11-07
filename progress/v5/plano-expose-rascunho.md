# Rascunho: componentes expõem variáveis aos agentes conectados (Fable, 2026-11-07)

Pedido do usuário: o componente chama algo como `stcore.expose(nome, valor)` dentro da página e o valor fica disponível aos agentes conectados ao card, pela CLI `stcore`.

## Base existente
- SDK do componente: `/__sdk/v1.js` → `window.staticcore` (workspace, agents, git, storage, http, jira, settings, secrets, theme, on, escape). O "stcore.js" do pedido é esse SDK; adicionar `expose` nele (sem segunda lib). Opcional: alias `window.stcore = window.staticcore`.
- Permissão por aresta: Portal e notas já funcionam assim (`requests.connected(agentId, nodeId)`; `wirePortalAndEdges`, `PortalBroker.permits/live`). Componente é um nó do layout; a aresta agente↔componente é a permissão. Sem diálogo.
- CLI: dispatcher `portal.list`/`portal.command` + `src/cli/commands.ts` + `help.ts` + skill stcore (primer) documentam o padrão.
- Instância viva: `ComponentBridge` (card|preview), `router.ts` por método, eventos por tópico.

## Proposta inicial
1. **SDK** `staticcore.expose(key, value)` publica um valor JSON (ou `null` para retirar) sob `key` (`[a-zA-Z][a-zA-Z0-9_.-]{0,63}`), e `staticcore.expose.list()` devolve o que está publicado. Semântica "último valor vence" (estado, não fila). Limites: ≤32 chaves, ≤64 KiB por valor serializado, ≤256 KiB por instância; excesso = erro fechado `component_limit_exceeded` na ponte, nada publicado.
2. **Onde vive:** em memória no main, por **instância** viva (card ou prévia), descartado ao recarregar/desconectar/encerrar. Não persiste (se persistir, qual hash/nó? prefiro não). Prévia: funciona e o Estúdio mostra num painel "Exposto"; a prévia não tem nó, então nenhum agente lê.
3. **Manifesto v1.2 (compatível):** `exposes?: [{key, label, description?}]` (≤32) declara as variáveis para o diálogo do componente, a Referência do Estúdio e a listagem da CLI (os agentes precisam saber o que significa). Pergunta aberta: aceitar chave não declarada? Proposta: aceitar (a declaração é documentação, não permissão), marcando `declared:false`.
4. **Permissão:** expor é saída do componente para o host, sem capability. Ler é do agente: exige agente vivo e atual do card (`live` do PortalBroker), mesmo workspace, aresta agente↔card do componente. Sem concessão no diálogo (a aresta é a permissão, como Portal). O usuário vê o que está exposto no diálogo do componente (aba "Exposto") e no Estúdio.
5. **CLI:** `stcore list` ganha "Connected components" (nome, estado connected|disconnected, nº de chaves). `stcore component list` → componentes conectados com chaves (key, label, bytes, updatedAt). `stcore component read <componente> [--key <k>] [--json]` → valor(es). Dispatcher: `component.list`, `component.read` (resposta ≤ 512 KiB). Skill/primer e `help.ts` atualizados. Exit 3 com `component_not_connected`, `component_key_not_found`, `component_disconnected`.
6. **Evento para o componente:** nada novo (não há leitura reativa). Fora de escopo v1: agente escreve no componente (`stcore component send` + `on('message')`), assinatura/stream de mudanças pela CLI, persistência entre recargas, expose pela prévia visível à CLI.
7. **Smoke:** card Olá expõe `{contador}`, agente fake conectado lê pela CLI; agente não conectado recebe `component_not_connected`; recarga do card limpa.

## Perguntas aos pareceres
- Opus (renderer/UX/SDK): forma da API (`expose(key, value)` vs `expose({...})`), aba/painel, como o template Olá demonstra, o que o agente precisa ver na listagem para usar bem.
- Codex (segurança/host): fronteira de confiança (valor vem do iframe; vai parar no terminal do agente — prompt injection é risco do agente, mas há algo a mitigar? marcar origem na saída da CLI?), limites, binding/generation, instância obsoleta, nome de card ambíguo, prévia, o que é P1 se faltar.
