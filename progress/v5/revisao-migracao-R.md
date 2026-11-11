# Revisão R — APROVO

Revisão contra `progress/v5/plano-migracao.md`, incluindo Decisões. Escopo: segurança/backend e corrida raw × entrega. A aresta permanece a permissão inteira, conforme decisão 1.

## P1 anterior — corrigido

`Requests.unresolvedForNode(workspaceId, nodeId)` consulta o histórico pelo workspace/nó estável de `target_binding`, sem depender da presença da invocação ou do PTY anterior no registry. Exclui pedidos com `resolution` ou `operator_resolved_at` e identifica unknown e tentativas pendentes não confirmadas.

O RPC raw combina essa consulta com `pendingTarget` de todas as sessões conhecidas do card, incluindo invocações anteriores. Autorização, geração, consulta de pendências, guardas e write continuam no mesmo trecho síncrono, sem await.

A nova regressão cobre unknown de invocação ausente do registry e de PTY anterior no mesmo nó: ambos recusam com `delivery_in_flight`, sem escritas, e a resolução libera raw. A consulta pelo nó também independe da identidade de uma eventual nova invocação B.

## Conferências mantidas

- `DeliveryHost.cards` cobre da primeira inspeção ao finally; `shellAttempts` cobre prepare/prefill/submit até o finally.
- Wiring usa `agentTerminal` e `terminals.write`, sem contar como digitação humana. Prefill/resizeHold e janela humana de 2 s estão presentes.
- Decodificação no main, limites por bytes, NUL e escapes inválidos recusados; CLI transporta escapes literais e stdin, sem criar pedido.
- Intervenção em pedido confirmado aparece em log e status; retorno aguarda 500 ms e usa check.

## Validação da revisão

`npm test -- src/main/raw-keys.test.ts src/main/dispatcher-raw.test.ts src/cli/commands.test.ts src/main/registry-raw.test.ts`: 4 arquivos, 37 testes aprovados, incluindo as corridas raw × entrega e Ctrl+C em pwsh real. `npm run typecheck`: aprovado.

Parecer: **APROVO**. P1 anterior encerrado; nenhum P1/P2 aberto identificado neste escopo.
