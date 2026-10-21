# M1 — implementação

Referência: Plano v4.1, §11, e conclusões do M0 em `../m0/PROGRESS.md`.
Autorização: usuário pediu continuidade sem os agentes Claude, indisponíveis.

## Escopo e sequência

1. App Electron isolado por instância, protocolo validado e persistência SQLite.
2. Canvas, workspaces, terminais com snapshot/deltas e notas com CAS.
3. Roles sem alterar cwd, hooks e CLI autenticada, fila/edges/cancel/deadline.
4. Watchdog de saída, detector Claude e testes de corrida/limites.
5. Evidência de revisão manual, pacote Windows e aceite ponta a ponta.

Código de spike permanece separado. Nenhum resultado do M0 conta como teste do app.
Claude Code #2 retomou a revisão e integração; Fable coordena o M1. Verificação mecânica não substitui revisão independente.

## Estado

Etapas 1–2 implementadas, smoke corrigido e aprovado fora da sandbox pelo Claude Code #2 (ver `review-smoke.md`).
Etapa 3 em integração: roles, CLI/pipe autenticado, hooks, fila central e adapters implementados; main/preload/fila visual conectados pelo Claude. Capabilities explícitas e resolução de pedidos incertos em implementação/revisão.
Etapa 4 parcial: saída do PTY já classifica requests queued como failed e tentados como unknown/target_exited, sem retry.
Não declarar M1 concluído antes do aceite integral.

## Verificação desta implementação (2026-10-21)

- `npm run typecheck`: passou.
- `npm test`: 11 testes passaram, em 4 arquivos, incluindo ConPTY real com PowerShell descartável, Unicode, resize, snapshots e saída do alvo. Nenhum agente pago foi lançado.
- `npm run build`: passou, gera main/preload CJS e renderer. Aviso: bundle do renderer ~709 kB; SQLite ainda experimental no runtime.
- Empacotamento `electron-builder --win dir`: passou; artefato em `release/win-unpacked/staticCore.exe`. Isso não valida abertura/uso da interface.
- Build usa Vite programático para evitar o carregador de config do electron-vite/esbuild, que tentava ler ancestrais sem acesso no ambiente restrito. Dev também usa Vite diretamente; não há dependência do electron-vite.
- `node scripts/smoke.mjs`: **bloqueado antes de abrir a janela** pela checagem de ACL do Electron/Chromium no ambiente sandboxado. Não é evidência de aprovação da UI, nem de reload completo do renderer.
- Tentativa local limitada ao diretório `node_modules/electron/dist`: ACE `ALL APPLICATION PACKAGES` somente leitura/execução, conforme sugestão do próprio erro. A checagem continuou falhando. Nenhuma alteração no perfil global, nenhum `--no-sandbox`, nenhuma desativação de contextIsolation/sandbox.
- Test runner inicialmente alcançou testes legados dentro de `spike/`; corrigido com include explícito de `src/` e `packages/` em vitest.config.ts.
- Cache npm dentro do repo (`.cache/npm`) evita escrever fora do workspace.

## Próxima sequência

1. Revisar lote pipe/registro/CLI/dispatcher (detalhes em `pipe-cli-dispatcher.md`) e fechar capabilities/resolução na UI.
2. Validar acesso de cliente sandboxado ao app externo e pacote atualizado, sem lançar LLM.
3. Gate de revisão e opt-in de versão por binário/adapter; completar concorrência e limites.
4. Com autorização para os testes pagos/trust, validar hooks/adapters reais e round-trip no app. Não reutilizar evidência M0 como aceite M1.

Não foram alterados trusts globais, configurações Claude/Codex, AGENTS.md do projeto ou dados do M0.
