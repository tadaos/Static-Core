# F5 · Card de Arquivo · main e CLI

- A migração v18 cria `file_comments`. O main registra autor autenticado, revisão, âncora e trecho conferidos no extrator isolado, texto e data. Observações de revisões anteriores continuam visíveis com `stale`. Remover o card apaga as observações ligadas a ele.
- `stcore file comment add|list` usa a sessão e a aresta do card, responde em JSON e permite continuar uma lista limitada a 64 KiB. A pessoa pode criar ou excluir pelo IPC. O evento de mudança invalida a lista após criação, exclusão ou troca de revisão.
- «Pedir ao agente» confere a execução ligada, deixa revisar a mensagem e usa a fila existente com origem no card de Arquivo. A seleção validada acompanha a mensagem como dado não confiável. O `--request-id` permite associar uma observação ou proposta ao pedido. Os canais, tipos e estados para o renderer estão no contrato 6.6.
- A skill e a ajuda incluem os verbos de observação. O bloco de smoke usa o agente falso para criar e listar, e os canais do renderer para a pessoa criar e excluir.

Typecheck, 100 testes Vitest focados e a verificação de sintaxe do smoke passaram. O smoke desktop e o gate completo ficaram sem execução. Sem commit ou sessão paga.
