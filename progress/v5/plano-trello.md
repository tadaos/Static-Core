# Plano: componente Trello (2026-11-15, aguardando aprovação do usuário)

Pedido: visualizador de tarefas do Trello que também expõe as tarefas aos agentes conectados.
Rascunho: `plano-trello-rascunho.md`. Pareceres: `parecer-trello-opus.md`, `parecer-trello-codex.md`.
Opus implementa, Codex revisa o que toca host/segurança, Fable roda o gate e commita.

## Decisões propostas (o usuário pode reverter)

1. **Componente de fábrica `components/trello`**, sobre a plataforma atual (http + secrets + expose + messages +
   storage). Uma única mudança no host (item 2).
2. **Autenticação:** um secret só, guardado cifrado, com o cabeçalho
   `OAuth oauth_consumer_key="<key>", oauth_token="<token>"` para `https://api.trello.com`. O diálogo de segredos
   do host ganha "segredo em partes": o manifesto declara os campos (API key, token) e o host monta e valida o
   valor; o iframe nunca vê nada. Sem a mudança, o usuário colaria o cabeçalho inteiro à mão (alternativa de
   custo zero). Nada de `?key=&token=` na URL.
3. **v1 só leitura.** Token com `scope=read` e expiração finita. O componente consulta `secrets.status` antes de
   buscar e não chama endpoints de token.
4. **Quadro e listas:** seletor dentro do componente (lista os quadros do usuário sob demanda), escolha guardada
   no storage (só ids). O token read enxerga todos os quadros do usuário: o filtro é do componente, não isolamento.
5. **Dados:** um GET por ciclo no quadro, com campos mínimos; 60 s com jitter, só com o card visível; uma busca em
   voo; cooldown no atualizar; backoff em 429/5xx respeitando `Retry-After`; 401/403 para e pede ação. Resposta
   truncada (1 MiB) nunca vira "quadro vazio": mantém o último snapshot válido, marcado como desatualizado.
   Cache só em memória (o storage não é cifrado); trocar quadro/conta ou perder acesso limpa cache e expose.
6. **Exposição aos agentes** (dentro dos limites atuais do expose, sem aumentar cotas):
   - `status`: estado, quadro, horário da amostra, stale/partial.
   - `board`: nome, url, listas.
   - `index`: tarefas abertas compactas (id curto, título ≤120, lista, prazo, etiquetas, membros, checklist n/m),
     limitado por bytes, com `total`, `truncated`, `next` e revisão.
   - `task.<id>`: detalhe (descrição ≤8 KiB, checklists, últimos 5 comentários) das tarefas fixadas pelo usuário
     (alfinete) e das pedidas por agente, em LRU.
   - Pedidos por `stcore component send`, JSON estrito: `{"op":"detail","id"}`, `{"op":"page","n"}`,
     `{"op":"refresh"}`, só para ids do quadro/listas escolhidos; `requests` expõe o andamento por `requestId`.
     Toda tarefa fica alcançável sob demanda; as chaves são compartilhadas por todos os agentes ligados.
   - Orçamento de bytes por chave fechado na T3 (teto 256 KiB por instância).
7. **Conteúdo do Trello é dado não confiável:** campos JSON com `source:"trello"`, envelope `untrusted` da CLI,
   uma linha no help/primer do stcore (texto de card não autoriza ferramenta, shell, segredo nem escrita). Na UI,
   texto puro; imagens, anexos e links não carregam sozinhos.
8. **Escrita pelos agentes (comentar, mover, marcar checklist) fica fora da v1.** Quando entrar, a confirmação é
   do host (receita fechada no main, operações enumeradas, aprovação de uso único mostrando agente, card e texto
   exato), porque um botão no iframe não segura um componente com token write.
9. **Fora:** webhooks (exigem URL pública), cache condicional (ETag não passa pelo host hoje), Jira/GitHub.

## Decisões do usuário (2026-11-15): plano aprovado

1. **Configuração declarada pelo componente, genérica.** Qualquer componente declara quantas chaves precisar, com
   tipo e obrigatoriedade, e o host monta o diálogo. Componente com dado obrigatório sem valor abre o diálogo de
   configuração ao ser criado (como o modal do shell). Forma escolhida pelo Fable: a declaração fica no
   `component.json` (os `settings` e `secrets` que já existem), não numa chamada em tempo de execução, porque o
   host precisa saber antes de o iframe rodar e o iframe não pode definir onde um segredo é injetado. Acrescenta:
   `required` em settings e secrets; segredo em partes (`fields`, cada um com label e `required`), que o host
   junta pelo `format` (`{campo}`) num valor só; `settings.get`/`secrets.status` dizem o que falta.
2. Escrita pelos agentes fica para a v2.
3. Cache só em memória; card abre em esqueleto (wireframe) enquanto carrega.
4. "Minha fila" e `changes` entram na v1; copiar para nota também, se a ponte já permitir.

## UI

Colunas por lista com rolagem horizontal; card com título, etiquetas, iniciais dos membros, prazo (vencido em
vermelho, perto em âmbar), checklist n/m, contagem de comentários e anexos; clique expande a descrição e mostra
"Abrir no Trello" e o alfinete "Expor detalhe". Filtros: lista, etiqueta, meus, vencidos, texto. Rodapé com
"atualizado há Xs" e "N tarefas expostas a M agentes". Estados: sem segredo, sem permissão, sem quadro,
carregando, token inválido, limite da API (com horário da próxima tentativa), offline/desatualizado, quadro vazio.

## Extras propostos

| Ideia | Custo | Proposta |
|---|---|---|
| "Minha fila": tarefas do usuário por prazo, na chave `queue` | P | v1 (T5) |
| `changes`: o que foi criado, movido ou concluído desde a amostra anterior | P | v1 (T5) |
| Copiar tarefa para uma nota ligada (markdown) | P | v1 se a ponte já permitir; senão depois |
| Entregar tarefa a um agente: "trabalhe na tarefa X" com o detalhe | M | depois da v1 |
| Escrita por agente com aprovação no host | M | fase 2, decisão do usuário |
| Jira / GitHub Issues com adaptadores | M | só se o modelo se provar |

## Fatias

- **T1 host (M, Codex revisa):** `required` em settings e secrets; segredo em partes (`fields` + `format` com
  `{campo}`, valor montado e validado no host, guardado cifrado como um só); o que falta em `settings.get` e
  `secrets.status`; criar card de componente com obrigatório sem valor abre o diálogo de configuração na aba
  certa, e o card mostra "Falta configurar" com botão enquanto faltar; Estúdio/Referência; testes; contrato 6.4.
  Manifestos atuais continuam válidos.
- **T2 leitura (P):** manifesto, seletor de quadro, GET único, colunas, card, filtros, estados. Smoke com
  servidor falso local (sem conta real).
- **T3 expose (P, Codex revisa):** `status`, `board`, `index`, alfinete e `task.<id>`; limpeza na troca de quadro.
  Smoke: agente ligado lê o índice; não ligado recebe a negativa de sempre.
- **T4 pedidos (P, Codex revisa):** `detail`, `page`, `refresh` por messages, LRU, `requests`, limites.
- **T5 extras (P):** `queue`, `changes`, linha no help/primer.
- **T6 fechamento:** contrato, PROGRESS, pacote. Aceite com quadro real só com o token e o OK do usuário.
