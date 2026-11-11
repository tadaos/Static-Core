# Revisão S — APROVO (backend)

Revisor: Codex stCore. Data: 2026-11-11. Revisão do diff não commitado dos cinco arquivos indicados, confrontado com a task S e as Decisões de `plano-migracao.md`. Escopo backend/segurança solicitado pelo Fable; gate e commit permanecem com o coordenador.

## Achados

Nenhum P1/P2 no backend revisado.

- **Relato velho e troca de invocação:** o handler captura `invocationOf(s.id)` com cada relato; o wiring resolve a invocação ativa do PTY. `declaredState` exige igualdade com a invocação consultada. Um relato anterior não rotula a próxima invocação. O caminho legado usa `null` dos dois lados. A deduplicação também compara a invocação, portanto um relato idêntico de outra invocação não é suprimido.
- **Volta ao prompt:** OSC 633;A apaga `reported` e `reportedInvocation` e emite `reported: null` antes dos listeners de prompt. O clear independe de o programa emitir OSC 7501 de encerramento.
- **Rótulos:** idle/done, working e blocked com permission/question/auth têm o mapeamento previsto. `error`, ausência e vínculo divergente caem na projeção anterior por tela/hash. Menu reconhecido na tela prevalece sobre relato idle.
- **OSC não autenticado e entrega:** o relato é uma declaração do programa, sem conferir identidade ou autorização. A nova leitura ocorre na projeção `targetVisibility`/`cliVisibility`, aplicada à resposta do dispatcher. Os caminhos de entrega e `settled` não consultam `reported` nem `declaredState`; o diff não altera gates, escrita, confirmação ou fila. Decisão 3 e S.5 preservadas.
- **Diagnóstico:** os logs de atualização OSC 7501 incluem `invocation=`, permitindo cruzar PTY e invocação. O clear por prompt tem mensagem própria; não decide entrega.

## Validação e limites

- `npm run typecheck`: passou.
- `npm test -- src/main/agent-visibility.test.ts src/main/agent-queue.test.ts src/main/agent-invocation.test.ts src/main/codex-delivery.test.ts src/main/claude-delivery.test.ts`: 5 arquivos, 26 testes passaram no sandbox.
- O teste novo de retorno ao prompt em `terminals.test.ts` foi revisado por leitura. Testes que sobem PowerShell/PTY real ficam para o gate do Fable, conforme instrução; a tentativa anterior da suíte completa encontrou `Get-CimInstance: Acesso negado` e não conta como validação aprovada.
- A cobertura nova de relato antigo usa inspeção sintética; não exercita uma troca real completa no mesmo PTY. Recomenda-se incluir essa sequência no smoke do gate.
- Este APROVO cobre o backend solicitado. O renderer ainda mantém o estado de conexão “Ativo” e o badge OSC separado (`use-terminal-view.ts`/`TerminalCard.tsx`); a apresentação do card citada em S.5 não foi homologada por este parecer.

Sem alterações de implementação e sem commit nesta revisão.
