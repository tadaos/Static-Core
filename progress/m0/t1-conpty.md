# T1: ConPTY via node-pty + empacotamento

**Dono:** Claude Code #2 · **Status:** ✅ (Node ✅, Electron dev ✅, empacotado ✅) · ressalva: kill sem console

## Objetivo
Validar node-pty (ConPTY) no Windows: PT-BR, caminhos com espaço, paste multiline, resize, Ctrl-C. Empacotar node-pty + better-sqlite3 com electron-builder.

## Parte 1: Node puro: ✅ passou (2026-10-20)
- Script: `spike/claude/t1/t1-node.cjs` (node-pty 1.1.0, prebuild win32-x64 incluso no pacote; o install script não rodou por causa do allow-scripts do npm 11 e não fez falta).
- Shell: `pwsh.exe -NoLogo -NoProfile`, cwd em diretório temporário com espaço e acento (`stcore t1 ação XXXX`).
- O teste força `[Console]::OutputEncoding/InputEncoding = UTF8` no pwsh. ⚠ Sem isso, o default do console pode não ser UTF-8; o app deve definir o encoding (ou `chcp 65001`) no start do shell.

Resultado:
```json
{ "ptbr_echo": true, "path_spaces": true, "emoji": true,
  "multiline_paste": true, "multiline_raw": "MARK3:2",
  "resize": true, "ctrl_c": true, "exit": {"exitCode":0} }
```

### Achados
1. **`AttachConsole failed`** em `node-pty/lib/conpty_console_list_agent.js` ao chamar `kill()` quando o processo pai não tem console (Bash tool / processo oculto). É o helper que lista os processos do console para matar a árvore; ele crasha, mas o shell encerra. Também reproduzido pelo Codex no harness (T6). Mitigação: encerrar com `exit`/Ctrl-C + timeout antes do `kill()`; no Electron (main com ou sem console) re-testar; verificar órfãos com `Get-Process`. **Pendente:** confirmar se a árvore de filhos (ex.: node → codex.exe) morre com o kill.
2. `fs.rmSync` do cwd falha com EPERM se o pwsh ainda está vivo: esperar `onExit` antes de limpar.
3. Rodando a partir do Bash tool (Git Bash) o kill crasha; a partir do PowerShell tool também imprime o erro, mas não quebra o teste.

## Parte 2: Electron + empacotamento: ✅ passou (2026-10-20)
- Spike: `spike/claude/t1e/` (electron 44.9.2 = Node 24.22.0, ABI 149; electron-builder 26.15.3, target `dir`).
- Relatório dev (`report-dev.json`) e empacotado (`report-packaged.json`): `pty.ok=true` (pwsh UTF-8 PT-BR, exit 0) e `sqlite.ok=true`.

### Decisão proposta: **trocar better-sqlite3 por `node:sqlite` embutido**
- **better-sqlite3 13.0.3 não tem prebuild para Electron 44** (prebuild-install deu 404 para `electron-v149-win32-x64`). Build a partir do fonte falhou: o VS 2019 pede o Windows SDK 10.0.19041 (só existe o 22621); forçando o SDK, o gyp gerou um projeto `Utility` vazio. Daria para resolver, mas é atrito recorrente a cada Electron novo.
- **`node:sqlite` (DatabaseSync) do Node 24 dentro do Electron funciona dev e empacotado**: SQLite 3.53.4, WAL ok, CAS de notas (`UPDATE … WHERE rev = ?`: primeira escrita changes=1, escrita obsoleta changes=0). Zero addon nativo.
- Ressalva: verificar a estabilidade da API `node:sqlite` na versão do Node do Electron escolhido (fixar a versão do Electron) e se faltam recursos (backup online, funções custom). Para o M1 basta.

### node-pty no Electron
- node-pty 1.1.0 usa **N-API com prebuilds**: funciona no Electron sem rebuild. O `@electron/rebuild` do electron-builder tenta compilar do fonte e falha (mesmo problema de SDK) → **`build.npmRebuild=false`** + `asarUnpack: node_modules/node-pty/**`.
- O pacote inclui prebuilds darwin/arm64 desnecessários (376 MB no `win-unpacked`); filtrar no M1.
- O electron-builder assina os .exe do node-pty com signtool se houver certificado; aqui rodou sem erro.
