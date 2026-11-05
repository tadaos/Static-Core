# Plano: do estado adivinhado pela tela ao estado declarado (2026-11-05)

Aprovado pelo usuário em 2026-11-05. Fontes: `maestri-observado-2026-11-05.md` (Claude Code #2), T3 Code (github.com/pingdotgg/t3code), Orca (github.com/stablyai/orca).

## Diagnóstico

As dores de entrega que voltam (D30–D33, D68–D71) vêm da mesma raiz: a prontidão do alvo é adivinhada pela tela (glifo do composer, cursor, hash estável, regex de spinner e de menu).

- O Maestri interpreta pouco: ocioso por hash, um write, 3 Enters cegos. Tem o mesmo D71 e não sofre.
- O Orca lê o estado que o agente declara no próprio terminal (OSC 7501), com hooks por cima.
- O T3 Code dispensa a TUI: Codex por app-server JSON-RPC, Claude por stream-json, mesmas sessões.

Direção: trocar "o que a tela mostra" por "o que o agente declarou" (OSC 7501). Hash fica como fallback para shells e agentes sem 7501. Driver por protocolo (T3) fica documentado, sem trabalho, e só volta se o 7501 não cobrir algum agente (conflita com "digitação como base" de 2026-10-22).

## Verificação de 2026-11-05 (binários reais, node-pty 1.1.0 do repo)

| Alvo | ConPTY da caixa | `useConptyDll: true` |
|---|---|---|
| Codex 0.166 | emite `state=idle/working` sem perguntar | idem; também pergunta OSC 10/11 |
| Claude Code 2.1.318 | faz o probe, mas o ConPTY responde o DA1 antes da nossa resposta: nunca reporta | probe respondido antes do DA1: reporta `state=idle` |

O OpenConsole já vem no node-pty 1.1.0; não há troca de dependência.

## Fases

0. Pacote refeito (`release/win-unpacked`, 2026-11-05 15:46, com 5.67). Captura da tela de pedido parado em motivo not-ready: D72 → 5.68.
1. Observar: `useConptyDll`, responder ao probe no xterm headless, estado por card no `list`/card/log, sem mudar a entrega: D73 → 5.69.
2. Decidir pelo estado declarado quando o log da fase 1 concordar: idle entrega, working enfileira, blocked+kind vira motivo explícito, fim da resposta = done/idle em vez de hash por 2 s; adapters de regex viram fallback.
3. Simplificações do Maestri: write único (sem pedaços de 1 KB), `check` com histórico.
