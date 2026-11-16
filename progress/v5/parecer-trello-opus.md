# Parecer Trello (Opus, 2026-11-15): componente, SDK, UX

## 1. Plataforma atual basta? Quase; um nó real
- Leitura cabe em http + secrets + settings + expose + messages + storage, sem main novo.
- Nó: o Trello quer key E token no mesmo `Authorization: OAuth oauth_consumer_key="..", oauth_token=".."`.
  Hoje é um secret por (origem, cabeçalho) e `{value}` aparece uma vez só. A query `?key=&token=` sairia do
  iframe e está fora de questão.
  - Sem mudar o host: secret único `trello_auth`, format `{value}`, e o usuário cola o cabeçalho inteiro
    (o rótulo e a ajuda mostram o molde). Funciona, mas a UX é ruim e fácil de colar errado.
  - Mudança mínima (recomendo): `inject.format` aceita `{secret:<outra_key>}` de secrets do mesmo manifesto,
    todos com a mesma origem e decisão por chave. São ~30 linhas no protocolo e no injetor, mais testes.
    Também serve a outros serviços que pedem par key/token.
- Falta também: settings `select` com opções vindas do componente (o quadro). Sem isso o board vira texto
  (id/URL colado). v1 aceita texto; com o board já salvo, o componente lista os quadros e o usuário copia o id.
- Webhooks fora (precisam de URL pública). Polling resolve.

## 2. UI e estados
- Colunas por lista (rolagem horizontal) e card compacto: título, etiquetas (cor), avatares/iniciais, prazo
  (vencido em vermelho, perto em âmbar), checklist n/m, ícones com contagem de comentários e anexos.
  Clique expande no próprio card (descrição em texto puro, sem HTML nem markdown ativo) e mostra "Abrir no Trello".
- Filtros no topo: lista, etiqueta, "meus", vencidos, texto. Botão atualizar e "há Xs".
- Estados, cada um com texto claro e sem dado inventado: sem segredo (botão para os segredos do host); sem
  permissão http/secret; sem quadro configurado; carregando (esqueleto); 401/403 (token inválido ou sem acesso);
  429 (backoff, e mostra quando tenta de novo); offline/erro (mantém o último snapshot do storage com selo
  "desatualizado, de hh:mm"); quadro vazio.
- Polling de 60 s só com o card visível; pausa oculto. Um GET `/boards/{id}?cards=open&lists=open&labels=all&
  members=all&checklists=all` por ciclo; nada de requisição por card.

## 3. Expor "cada tarefa" dentro do expose
- Proposta (a) + (b) combinadas, sem mexer no host:
  - `board`: nome, url, listas, hora do snapshot.
  - `index`: todas as tarefas abertas, compactas (id curto de 8, título truncado em 120, lista, prazo,
    etiquetas, membros, n/m). Uns 150 B por tarefa: ~400 tarefas em 64 KiB. Acima disso, recorta pelos filtros
    ativos e marca `truncated:true` com o total.
  - `task.<id8>`: detalhe completo (descrição ≤8 KiB, checklists, últimos 5 comentários). Até ~24 chaves,
    em LRU: tarefas fixadas pelo usuário (alfinete no card) + as pedidas por agente.
  - messages: `{"op":"detail","id":"<id8>"}` publica `task.<id8>` e responde pelo próprio expose
    (`requests.<agentId>` com status). `{"op":"refresh"}` força a leitura.
- Tudo saneado: texto do Trello entra como dado, campo `source:"trello"`; o host já marca não confiável.
- Mudança de host só se doer: `expose` por prefixo com leitura `stcore component read <card> task.*`. Hoje não
  precisa.

## 4. Ideias além do pedido (custo)
- P: "Minha fila": tarefas atribuídas ao usuário ou ao agente, ordenadas por prazo, num `queue` exposto.
- P: `changes`: diff desde o último snapshot (criadas, movidas, concluídas), que o agente lê sem reler tudo.
- P: cópia para nota: botão que gera markdown da tarefa numa nota ligada (o agente já lê notas).
- M: escrita por agente via messages (comentar, mover de lista, marcar item de checklist), com fila de
  aprovação no card (Aprovar/Recusar por ação, mostrando o agente e o diff) e log no storage. Nunca automático
  na v1. Pede o token com escopo write; leitura continua com read.
- M: vínculo tarefa↔agente: arrastar o card do Trello para um terminal manda "trabalhe na tarefa X" com o
  detalhe (reusa Enviar para e messages), e o card mostra quem pegou.
- M: Jira/GitHub Issues no mesmo componente, com adaptadores. Só se o modelo de expose se provar aqui.
- G: webhooks via túnel ou relay. Fora até haver servidor.

## 5. Fatias
1. T1 (host, P): placeholder `{secret:<key>}` no format + testes + nota no contrato 6.4. Se o usuário
   preferir não mexer no host, pula e usa o cabeçalho colado.
2. T2 (P): leitura só para humanos: manifesto, settings (board id, intervalo), GET único, colunas, card,
   estados e snapshot no storage. Smoke com fixture (sem rede paga).
3. T3 (P): expose `board` + `index` + `task.<id>` fixados e alfinete. Smoke: agente ligado lê o index.
4. T4 (P): messages `detail`/`refresh` com LRU e limites. Smoke com o remetente de teste do Estúdio.
5. T5 (P): `changes` + "Minha fila".
6. T6 (M, decisão do usuário): escrita com aprovação no card.
Teste real com quadro de verdade só no fim, com OK do usuário (token dele).
