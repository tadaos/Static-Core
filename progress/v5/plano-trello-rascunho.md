# Rascunho: componente Trello (2026-11-15, Fable)

Pedido do usuário: "um visualizador de tarefas do Trello; além de exibir os cards com as informações, expor cada
tarefa para que fiquem acessíveis para os agentes conectados ao componente". Ele quer também ideias do que
acrescentar de interessante e como implementar. Sai daqui um plano final para ele aprovar; nada de código ainda.

## Ponto de partida (o que a plataforma já tem)

- Componente de fábrica em `components/<id>/` (iframe + SDK), como `tasks`, `usage`, `hello`.
- `requests.http` (origens permitidas) + `secrets` (chave preenchida pelo usuário no host, cifrada, injetada num
  cabeçalho por origem; o iframe nunca vê o valor).
- `expose` (v1.2): ≤32 chaves, ≤64 KiB por valor, ≤256 KiB por instância; agentes ligados por aresta leem com
  `stcore component list|read`. Saída marcada como dado não confiável.
- `messages` (v1.3): agente ligado manda mensagem ao componente (`stcore component send`).
- `storage`, settings por (componente, workspace).

## Hipótese inicial (para criticar)

1. Componente de fábrica `components/trello`, sem código novo no main se a plataforma atual bastar.
2. Autenticação: API key + token do Trello como secrets, origem `https://api.trello.com`. A API aceita
   `Authorization: OAuth oauth_consumer_key="<key>", oauth_token="<token>"`; hoje o manifesto exige um secret por
   (origem, cabeçalho). Ver se cabe sem mudar o host ou qual a menor mudança.
3. Settings: quadro (board) e listas visíveis. UI: colunas por lista, cards com título, etiquetas, membros, prazo,
   checklist (n/m), anexos/comentários (contagem), link para abrir no Trello.
4. Expor aos agentes: "cada tarefa" não cabe em 32 chaves. Opções: (a) chave `index` (id curto, título, lista,
   prazo, etiquetas) + chaves por tarefa só para as "selecionadas/fixadas" pelo usuário; (b) índice + detalhe sob
   demanda por `component send` ("detalhe <id>" → componente publica `task.<id>`); (c) mudar o host (leitura
   paginada/por item, limites maiores). Qual?
5. Escrita pelos agentes (comentar, mover de lista, marcar checklist) via `messages`: entra na v1 ou fica para
   depois? Com que confirmação do usuário?
6. Atualização: polling com intervalo e só quando visível; webhooks do Trello ficam fora (exigem URL pública).

## Restrições

- Token/chave nunca chegam ao iframe, a log, a expose nem a agente. Conteúdo do Trello é dado não confiável
  (texto de card pode conter instruções: injeção de prompt em quem lê).
- Nada de número/dado inventado: sem rede ou sem permissão, estado claro.
- Custo baixo: fatias pequenas, reaproveitar o que existe.
