# T3 — Codex: observações para o detector (parcial)

Status: observações coletadas durante T5/T6/T6a; suíte completa de prontidão ainda pendente. Não declarar zero falsos positivos aprovado.

Ambiente: Codex 0.163.0 TUI via node-pty/headless do harness, 120x36, `--no-alt-screen`, read-only. Não generalizar para modo alternate-screen, outro tamanho/versão/tema.

## Evidências já disponíveis
- `spike/codex/evidence/queue-live-result.json`: busyScreen contém **ao mesmo tempo** `Working (...)` e `› Ask Codex to do anything`, cursor x=2 (input vazio), alt=false. Logo prompt/placeholder visível e input vazio **não provam idle**. TUI aceita área de entrada enquanto trabalha.
- Na T5, escrever `/status\r` no mesmo chunk deixou `/status` na área de entrada; foi necessário um Enter separado depois da inspeção para executar. Não usar mera escrita+tempo como ack.
- No home isolado não autenticado, harness inicial enviou `/hooks` por espera fixa e caiu no wizard de API key. Corrigido para não enviar na ausência de prontidão validada. Não houve credencial enviada/login concluído.
- SessionStart(startup) dos hooks inline confiados só apareceu no primeiro prompt, não ao abrir TUI idle. Sem esse evento, tela inicial real pode estar pronta; não confundir falta de hook com busy ou assumir que já temos o UUID.
- Hooks e queue permitem transportar tarefas Codex sem paste; priorizar essa via para versão validada. O detector ainda importa para interação manual, estado visual e outros agentes.

## Pendências da suíte
Permissão, picker, slash menu, input parcial/multiline, resize/alternate screen, output tardio, tecla humana entre paste/Enter, crash/reconexão, processo errado e interações com outros hooks. T3 não está concluída.
