# Rascunho: Trello v2 (2026-11-16, Fable)

v1 aprovada pelo usuário e fechada em `main` (commits d68c63b, 8552708, ee5cf28, d1bf11a). Plano da v1:
`plano-trello.md`; contrato: `contratos/6.4-componentes.md` §19; código: `components/trello/`.
O usuário pediu o plano da v2. Sem código agora.

## Candidatos (do que ficou de fora da v1)

1. **Escrita pelos agentes** (comentar, mover de lista, marcar item de checklist; talvez criar card, atribuir,
   mudar prazo). O Codex exigiu na v1: aprovação no host, não num botão do iframe (componente com token write e
   http genérico escreve direto); operações enumeradas; aprovação de uso único mostrando agente, card e texto
   exato; sem retry automático; `delivered` não é sucesso. Perguntas: receita fechada no main específica do
   Trello, ou mecanismo genérico de "ações declaradas pelo componente e aprovadas no host"? Onde aparece a
   aprovação (card, diálogo, fila)? Token write separado do read? Regras "aprovar sempre" por agente/operação?
2. **Escrita pelo próprio usuário** no card (mover, comentar, marcar checklist): hoje é só leitura. Mesma
   fronteira?
3. **Entregar tarefa a um agente:** "trabalhe na tarefa X" com o detalhe, a partir do card do Trello, para um
   agente ligado; o card mostra quem pegou. Como: capacidade `agents` já existente? ponte nova?
4. **Copiar tarefa para nota ligada** (ficou pendente: a ponte não dá notas a componentes).
5. **Contagem de leitores** no rodapé ("N tarefas expostas a M agentes").
6. **Jira / GitHub Issues** com adaptadores sobre o mesmo modelo de expose.
7. **Qualidade de vida:** vários quadros num card, busca, anexos/imagens sob clique, leitura direta por item no
   host se o modelo índice+pedido incomodar.

## O que quero de cada um

Prioridade e custo (P/M/G) de cada candidato, o que cortaria, o desenho mínimo seguro do item 1, riscos, e
fatias. O usuário valoriza custo baixo e que mecanismos do host sirvam a qualquer componente, não só ao Trello.
