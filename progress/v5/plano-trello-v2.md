# Plano: Trello v2 (2026-11-16, aguardando aprovação do usuário)

Rascunho: `plano-trello-v2-rascunho.md`. Pareceres: `parecer-trello-v2-opus.md`, `parecer-trello-v2-codex.md`.
Opus implementa, Codex revisa host/segurança, Fable roda o gate e commita.

## Escopo proposto

Entra: leitores no rodapé e busca; escrita no Trello com aprovação no host (agentes e o próprio usuário);
entregar tarefa a um agente; copiar tarefa para nota (por último).
Fica fora: criar card, atribuir, prazo, "aprovar sempre", Jira/GitHub, vários quadros num card, anexos, leitura
direta por item no host.

## Escrita: desenho (consenso dos dois pareceres)

- **Aprovação é do host, de uso único.** Faixa sobre o card (fora do iframe) e fila do workspace com contador.
  Mostra quem pediu (agente autenticado pelo host, ou o usuário), conta/quadro/card, a operação e o texto exato.
  Aprovar uma vez / Negar; Esc nega; expira em 5 min; consumida antes do efeito.
- **Token de escrita separado do de leitura**, cifrado, usado só pelo executor de ações; nunca entra em
  `http.request`. Sem ele, a escrita falha antes de enviar; a leitura segue como na v1. Prévia do Estúdio não escreve.
- **Agente propõe direto ao host** (`stcore component act <card> <ação> ...`), não por mensagem ao iframe: a
  identidade vem da sessão do agente; o host confere aresta, instância e concessão, e revalida antes de enviar.
- **Operações da v2:** comentar, mover para lista, marcar/desmarcar item de checklist (valor explícito, sem toggle).
- **Sem repetição automática.** Estados: pendente, negado/expirado, enviando, confirmado, falhou sem envio,
  resultado incerto. Pedido repetido devolve o mesmo recibo. Diário mínimo em disco (sem token nem texto) para
  não reenviar após reinício. Trocar conta/quadro/pacote ou revogar invalida pendências.
- **Usuário escrevendo no card** passa pela mesma faixa (um Enter), porque clique dentro do iframe não prova
  intenção ao host.

## Decisão em aberto (divergência entre os pareceres)

**Como o host sabe executar a ação:**
- (A, Opus) **Ações declaradas no manifesto**, genéricas: o componente declara método, caminho com parâmetros
  tipados e origem; o host monta a requisição. Qualquer componente customizado ganha escrita com aprovação.
  Mais superfície; o host não sabe validar regra do serviço (ex.: se o card é do quadro escolhido), só mostra.
- (B, Codex) **Executor fechado do Trello no host**: aprovação, fila e recibos genéricos, mas as três operações
  codificadas e validadas no main (card pertence ao quadro, lista existe). Mais seguro e menor; outro serviço
  exige código novo no host.
- Recomendação do Fable: **A com as travas de B onde couber** (só POST/PUT, origem já declarada em
  `requests.http`, parâmetros tipados, token de escrita exclusivo, faixa mostrando método e caminho montado),
  pelo critério que o usuário deu na v1: mecanismo do host deve servir a qualquer componente.

## Decisões (2026-11-16): plano aprovado, usuário delegou as decisões às recomendações do Fable

1. **Opção A com travas:** ações declaradas no manifesto (`actions`), só POST/PUT, origem já declarada em
   `requests.http`, caminho como template só com `{param}`, parâmetros tipados (id, text com teto, bool, enum),
   token de escrita exclusivo das ações, faixa mostrando método e caminho montado. Sem executor específico do
   Trello no main.
2. **"Aprovar sempre" fica fora da v2.**
3. **Copiar para nota entra, como última fatia (V6).**

## Entregar tarefa a um agente

Menu "Entregar a…" na tarefa lista os agentes ligados ao card. Capacidade nova no host (envio a agente), com
aprovação na mesma faixa (destino e texto exato). O texto é um ponteiro fixo ("Tarefa Trello X: leia
`stcore component read <card> task.<id>`"), sem a descrição do card; o detalhe vai pelo expose, já marcado como
não confiável, e a tarefa é fixada. Selo "enviada a <agente>" (entrega, não aceite). Não mexe no Trello.

## Fatias

- **V1 leitores e busca (P, Codex revisa o host):** agregado de terminais ligados ao card para o rodapé
  ("N tarefas expostas a M terminais ligados"); busca por texto no componente.
- **V2 contrato de ações (G, Codex revisa):** manifesto, token de escrita exclusivo, `component act`, concessão,
  negação na prévia. Sem efeito ainda.
- **V3 aprovação e execução (G, Codex revisa):** faixa, fila, consumo único, diário, estados, três operações.
- **V4 Trello (M):** token write opcional, mover/comentar/checklist pela UI e pelos agentes, recibos no card.
- **V5 entregar tarefa (M, Codex revisa o host).**
- **V6 copiar para nota (M, Codex revisa o host):** anexa a uma nota ligada escolhida no host, com prévia.
- **V7 fechamento:** contrato, PROGRESS, pacote. Aceite com quadro real só com token e OK do usuário.
