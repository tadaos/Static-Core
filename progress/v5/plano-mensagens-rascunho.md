# Rascunho: agentes escrevem no componente (Expose fase 2, Fable, 2026-11-08)

Fecha o ciclo do Expose (E1–E4, main 2c184d5): hoje o componente publica e o agente lê. Agora o agente conectado manda uma mensagem ao componente, que a recebe por `staticcore.on('message')`.

## Base existente
- E2: `component.list/read` no dispatcher; `src/main/components/agent-reads.ts` (ator vivo e atual, aresta revalidada na entrega, só instâncias card de nó do layout atual, prévia nunca, negativa genérica); CLI `src/cli/component.ts` (nome como açúcar com `component_ambiguous`, binding canônico `--node --instance --generation`).
- Ponte: eventos por tópico no router (`theme|agents|workspace|settings`), SDK `on(event, listener)`; mensagens host→iframe já existem para eventos.
- `ComponentExposed` guarda estado por conexão; limites de 64 KiB por mensagem da ponte.

## Proposta inicial
1. **CLI** `stcore component send <nome>|--node/--instance/--generation <json|texto|-> [--json]` → dispatcher `component.send {nodeId, instance, generation, payload}`. Mesma autorização da E2 (`live`, aresta, workspace, instância card viva e atual) revalidada no momento da entrega. Resposta `{delivered:true, revision}` ou erros `component_not_connected`, `component_document_changed`, `component_limit_exceeded`, `component_not_listening` (ver 4).
2. **Payload:** JSON (string sem JSON válido vira string JSON) ≤16 KiB UTF-8, profundidade ≤32; envelope do host ao componente: `{from:{agentId, name, provider}, at, payload}` (nome do agente é do host, confiável para o componente; payload é do agente, o componente trata como dado).
3. **SDK:** `staticcore.on('message', ({from, at, payload}) => …)`. Entrega só a instâncias vivas com listener registrado; sem fila/replay: mensagem para instância sem listener falha ao agente com `component_not_listening` (ele sabe que o componente não trata mensagens). Opcional: manifesto v1.3 `accepts?: {messages: true, description?}` para documentar no `component list` que o componente aceita mensagens; se declarado `false`/ausente… (pergunta: exigir declaração ou basta o listener?).
4. **Limites:** 10 mensagens/s por (agente, instância), 60/s por instância; excesso = `component_limit_exceeded` ao agente (sem fila). Nada persistido; nada em log.
5. **Visibilidade ao usuário:** aba Exposto vira **Agentes** (Quem lê / Quem escreve = mesma aresta) com as últimas 20 mensagens recebidas (texto truncado 1 KiB) só enquanto o diálogo está aberto; Estúdio: painel da prévia ganha um campo "Enviar mensagem de teste" (simula um agente, vai pelo mesmo caminho do host com `from` marcado `preview:true`) — a prévia continua invisível à CLI.
6. **Template Olá:** `on('message')` mostra a última mensagem e, se `payload.contador` for número, ajusta o contador e re-expõe (demonstra o ciclo completo).
7. **Fora de escopo:** resposta síncrona (request/response), broadcast a todos os componentes, fila para instância ausente, componente→agente push (o agente lê por `read`).

## Perguntas aos pareceres
- Opus (SDK/UX/CLI): forma do payload e do envelope, `component_not_listening` vs aceitar silenciosamente, aba Agentes e campo de teste no Estúdio, o que o agente precisa no `component list` para saber que pode enviar.
- Codex (segurança/host): autorização e revalidação, limites, mensagem como vetor contra o iframe (XSS é problema do componente, mas o host deve impor algo?), envelope `from` forjável?, prévia/teste, identidade do agente na ponte, P1 se faltar.
