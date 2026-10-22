# L3.2 — contrato da versão do Codex

Detecção no launch e no reabrir/continuar: `detectCodexVersion()` resolve o comando pelo mesmo resolvedor do terminal e executa diretamente `--version`, sem shell, com timeout de 5 s e stdout limitado a 4096 bytes. Recusa `.cmd`, `.bat`, pwsh, powershell e cmd. Falha de resolução, execução, timeout ou formato resulta em `null`; não inicia sessão nem aceita trust. A versão fica no campo `version` já existente do registry e no resultado de launch.

`CODEX_VERSIONS` em `src/main/codex-launch.ts`: `['0.163.0']`. Confirmado nesta máquina por `codex --version`: `codex-cli 0.163.0` (2026-10-21).

Para Claude Code #2: ler o novo campo opcional `snapshot.delivery.codexVersion` do retorno de `window.stcore.queue(sessionId)` (mesmo IPC `queue:state` que transporta `delivery.trust` do Claude). Tipo exportado em `packages/protocol/index.ts`: `CodexVersionInfo = { state: 'known' | 'untested' | 'unavailable'; version: string | null }`.

- `known`: versão detectada presente em CODEX_VERSIONS; `version` é string.
- `untested`: versão detectada fora da lista; `version` é string.
- `unavailable`: detecção indisponível; `version` é null.
- Campo ausente para Claude e pwsh. Presente para Codex inclusive quando o pipe ainda não está pronto ou a sessão encerrou.

O ponto de leitura no renderer é o refresh que hoje copia `snapshot.delivery.trust` para o estado do painel; copiar `codexVersion` pelo mesmo caminho e apresentar o rótulo no card é a parte do Claude #2. Nenhum botão de trust é necessário para Codex.

O campo é informativo: não altera `delivery.enabled`, `reason`, bootstrap, readiness ou `codex queue`. Versão não testada e detecção indisponível nunca bloqueiam a fila por si mesmas. Teste de entrega parametrizado cobre versão conhecida, desconhecida e ausente sem executar Codex real.
