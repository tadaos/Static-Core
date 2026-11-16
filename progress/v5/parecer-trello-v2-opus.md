# Parecer Trello v2 — Opus (2026-11-16; foco componente/SDK/UX)

## Prioridade e custo
| # | Candidato | Prio | Custo | Ponte atual? |
|---|---|---|---|---|
| 1 | Escrita pelos agentes | Alta | G (host) + M (Trello) | Não: exige host |
| 2 | Escrita pelo usuário | Alta, junto do 1 | P sobre o 1 | Mesma fronteira do 1 |
| 3 | Entregar tarefa a agente | Alta | M (host) + P (Trello) | Não: `agents` só lê |
| 4 | Copiar para nota | Baixa | M (host) | Não; adiar |
| 5 | Contagem de leitores | Média | P (host: evento) | Quase: host já conta para o §15 |
| 6 | Jira / GitHub | Cortar da v2 | G | Sim (http), mas é outro projeto |
| 7 | Busca | Média | P | Sim, só componente |
| 7 | Anexos sob clique | Baixa | M | Sim (http), cuidado com tamanho/CSP de imagem |
| 7 | Vários quadros num card | Cortar | M | Estoura orçamento do expose; dois cards resolvem |
| 7 | Leitura direta no host | Cortar | G | Índice+pedido funciona; só revisitar com queixa real |

## Desenho mínimo do 1+2: "ações declaradas", genérico no host
- Manifesto ganha `actions` (≤16): `{key,label,risk:"low"|"high",method,origin,path:"/1/cards/{id}/idList",
  params:{id:{type:"id"},idList:{type:"id"},text:{type:"text",max:2000}}}`. Zod strict; método só POST/PUT/DELETE;
  path é template com só `{param}`; params tipados (id = `[A-Za-z0-9]{1,64}`, text com teto, bool, enum).
- Segredo de escrita separado: `secrets[].use:"actions"` (token write do Trello). O host **nunca** injeta esse
  segredo em `http.request`; só em ações aprovadas. O token read continua no http. Isso fecha a objeção do Codex
  (componente com token write e http genérico escreve direto) sem receita específica do Trello no main.
- SDK: `staticcore.actions.propose(key, params, {title, origin:"agent"|"user", agentId?})` → `{status:
  "approved"|"denied"|"expired", result?:{ok,status,mayHaveActed}}`. O host monta a requisição do template; o
  componente não vê o corpo final nem o segredo. Sem retry automático; resultado ambíguo = `mayHaveActed:true`.
- Aprovação no host, sobreposta ao card (faixa no topo do card, fora do iframe, com foco e Esc = negar) e listada
  numa fila do workspace (ícone na barra com contagem) para quando o card estiver fora de vista. Mostra:
  componente, **quem pediu** (agente pelo nome do card, ou "o próprio componente"), ação (label do manifesto),
  método + path montado, e cada param com label; texto livre em bloco mono, exato, sem render. O `title` do
  componente aparece rotulado "dito pelo componente" (não confiável). Botões: Aprovar uma vez / Negar.
  Expira em 5 min. Uma por vez por card; fila FIFO.
- "Sempre permitir" só para `risk:"low"` (marcar checklist, mover de lista), por (componente, hash, workspace,
  ação, agente) — revogável no diálogo Permissões. `risk:"high"` (comentar, criar, prazo, atribuir) é sempre por
  uso. O host não distingue clique real do usuário dentro do iframe, então `origin:"user"` não dispensa
  aprovação; para o usuário a faixa vem com Aprovar já focado (Enter), custo de um toque.
- Agentes pedem por `component send` (`{op:"move",id,to}`), o componente valida contra o quadro e chama
  `propose` com `agentId` vindo do envelope do host (o host confere que bate com o remetente; não confia no
  componente). Resultado sai em `requests`, como hoje.
- Trello v2 declara: `checkItem` (low), `move` (low), `comment` (high). Criar card/prazo/atribuir: depois.

## 3: Entregar tarefa a um agente
- Capacidade nova no host `dispatch` (não estende `agents`, que é leitura): `staticcore.agents.dispatch(agentId,
  text)` com aprovação na mesma faixa (alvo + texto exato), teto 1 KiB, entrega pelo caminho normal de stcore.
- O texto **não** carrega a descrição do card (injeção): só um ponteiro fixo montado pelo componente —
  "Tarefa Trello <nome curto>: leia `stcore component read <card> task.<id>`". O detalhe vai pelo expose,
  já com `untrusted:true`; o componente fixa a tarefa (alfinete) ao entregar. Exige o agente ligado ao card.
- UX: menu "Entregar a…" no card da tarefa lista agentes ligados (`agents.list`), mostra estado idle/busy;
  depois de entregue, selo "com <agente>" (storage do componente, chave `assignments` exposta). O selo some
  quando a tarefa fecha (changes.completed). Não move nem comenta no Trello sozinho; isso é ação do item 1.

## Ideias novas
- `risk` e fila de aprovações servem a qualquer componente (GitHub/Jira depois viram só manifesto + JS).
- Contagem de leitores: evento `readers` (por chave, quantos agentes leram na última hora) — P, reaproveita §15.
- Modo "rascunho de comentário": o agente propõe, o texto aparece editável na faixa? Não: editar quebra
  "texto exato". Negar e pedir de novo é mais simples.
- Smoke com Trello falso: faixa aparece, Esc nega sem requisição, aprovar faz um PUT, segredo write ausente do http.

## Fatias
1. **A1 host** (G): `actions` no manifesto, `use:"actions"` nos secrets, `actions.propose`, faixa + fila, regras
   low/sempre, testes de não-injeção no http. Codex implementa main, revisão cruzada (segurança).
2. **A2 Trello** (M): token write opcional em Chaves, ações checkItem/move/comment pela UI e por mensagem.
3. **D1 dispatch** (M host + P Trello): capacidade, aprovação reaproveitando a faixa, "Entregar a…", selo.
4. **Q1** (P): busca no componente, evento `readers` e rodapé "N tarefas expostas a M agentes".
Cortes: notas (até haver capacidade `notes` genérica), Jira/GitHub, vários quadros, leitura direta, anexos.
