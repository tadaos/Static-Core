# Fixtures de uso (U1)

- `claude-2.1.322.json`: `control_response` real de `get_usage` (2026-11-15), com campos internos sem uso cortados.
- `codex-0.167.1.json`: resposta real de `account/rateLimits/read` (2026-11-15), sem `accountId` e `rateLimitsByLimitId`.
- `antigravity-1.5.5.json`: **montado** a partir do formato do provider do Maestri e dos números que ele leu
  (`~/.maestri/usage/providers/.status.json`), não capturado: rodar `agy -p /usage --output-format json` à mão
  num shell comum tratou `/usage` como prompt e chamou o modelo (~9 mil tokens).
- `antigravity-1.5.5-prompt.json`: essa resposta real (sem `conversation_id`), que o leitor recusa.
