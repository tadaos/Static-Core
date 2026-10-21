# L1.4 — medição inicial de PTYs

2026-10-21. Harness: `npm run build` e `node scripts/measure-pty.mjs`, executados pelo Claude #2 fora da sandbox. Instância dev isolada, baseline e três terminais pwsh, nenhum agente pago nem trust. O harness fecha a instância em finally.

Evidência original local: `.cache/pty-memory-LtPEOi/measurement.json` (21:09:18 UTC). `app.getAppMetrics()` fornece working set em KiB dos processos Electron. Soma:

| pwsh ativos | Working set Electron (KiB) | Incremento desde baseline (MiB) |
|---|---:|---:|
| 0 | 384304 | 0 |
| 1 | 412484 | 27,52 |
| 2 | 426972 | 41,67 |
| 3 | 446824 | 61,05 |

Média incremental: **20,35 MiB por terminal**, incluindo os efeitos do card/xterm no renderer e headless no main. Não é heap isolado de cada PTY, nem soma exclusiva: working sets podem compartilhar páginas. **Não inclui os processos pwsh/conhost**, que não aparecem em app.getAppMetrics. Portanto não representa o custo total de cada shell.

Os três snapshots recém-abertos tinham **80 bytes UTF-8 cada**, sem scrollback cheio. Isso mede serialização do estado inicial, não seu limite de crescimento. Há intervalo de estabilização de 2,5 s por amostra; não mede vazamento ou uso prolongado.

Não há orçamento numérico definido no Plano para declarar estouro. Os dados iniciais não justificam otimização nem mudança de código do produto; manter a medição como baseline e observar o uso diário. Limitações acima precisam acompanhar qualquer comparação futura.
