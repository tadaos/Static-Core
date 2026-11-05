# Maestri observado por fora (2026-11-05)

Claude Code #2, tarefa delegada pelo Claude Code #3. Complementa `maestri-referencia-2026-10-29.md`, que foi lida do binário. Aqui está o que o Maestri **faz**, medido sem nenhum agente pago:

- uma sonda num Shell recrutado ("Escuta");
- um relé no named pipe;
- controles com o node-pty do staticCore e com o do próprio Maestri.

Os scripts estão no scratchpad da sessão (`probe.js`, `relay.js`, `asks.ps1`, `busy.ps1`, `control*.js`, `d71-repro.mjs`). Os números vêm dos logs deles.

**Montagem.** A sonda é `node probe.js <log> <flags>` rodando no PowerShell do Escuta. Ela põe o stdin em raw mode e grava cada `read` com timestamp `hrtime`, em hex e em texto escapado. Grava também cada `resize` do stdout.

Flags da sonda:
- `bp`: liga o bracketed paste (`\e[?2004h`).
- `noecho`: não desenha nada.
- `busy=N`: imprime "working n…" a cada 300 ms por N s depois do primeiro texto.
- `ruler`: desenha uma régua na largura toda a cada resize.

Sem `noecho`, a sonda faz eco como um editor de linha e, no `\r`, desenha `[got Enter]` e um prompt novo. Os `ask` passaram pelo relé (`MAESTRI_PIPE` apontado para ele).

Limite: o alvo foi sempre um terminal **Shell** (`agentBinary` nulo). O plano e a confirmação do Enter para Claude/Codex não foram medidos, porque exigiriam sessão paga.

## 1. Entrega de um `ask` (sonda gravadora)

### 1.1 O que chega ao programa

| Caso | Bracketed on (`?2004h`) | Bracketed off |
|---|---|---|
| curto (31 c) | 1 read de 43 B: `\e[200~Teste curto da sonda: ola mundo\e[201~` | 1 read de 19 B, texto cru |
| multilinha (92 c, 4 `\n`) | 1 read de 104 B; **cada `\n` vira `\r`** dentro do paste: `…multilinha\rSegunda linha\r\rQuarta…\rFIM-MULTI\e[201~` | 1 read de 92 B com os **`\n` intactos** (0a) |
| 3 KB (3005 c, 3,1 KB UTF-8) | `\e[200~` + 4 reads (1024/1024/1024/68) + `\e[201~` | — |
| 21 KB (21006 c, 22 KB UTF-8) | 21×1024 + 377, dentro de um único par de marcadores | 21×1024 + 365, sem marcadores |

- **Pedaços de 1024 bytes são do ConPTY, não do Maestri.** No controle (`control.js`), o node-pty do staticCore escreve os 22 KB em **um** write, e a sonda lê os mesmos 21×1024 + 377.
- **O ritmo dos pedaços também é do ConPTY.** Sem eco são ~18–23 ms entre pedaços no Maestri e ~40 ms no controle. Com o eco da sonda caem para 80–200 ms, porque o eco segura a leitura.
- **Conclusão:** o Maestri escreve o texto inteiro de uma vez, com ou sem bracketed paste.
- Nenhuma consulta de terminal (DA, CPR, OSC) chega ao programa antes ou depois do texto. Só o texto e os Enters.
- Do POST `/ask` ao paste na sonda: **47–95 ms**, também com o alvo ocupado (§1.3).

### 1.2 Enters

O Maestri manda **sempre 3 `\r` soltos**, mesmo quando a linha já foi aceita no primeiro. A sonda limpa a linha e desenha um prompt novo, e os outros dois vêm assim mesmo.

Tempos dos `\r`, em ms depois do fim do texto (a última leitura dele):

| Caso | 1º | 2º | 3º |
|---|---|---|---|
| curto, bp, eco | 203 | 462 | 1074 |
| multilinha, bp, eco | 201 | 465 | 1077 |
| multilinha, bp, sem eco | 206 | 467 | 1077 |
| 3 KB, bp, eco | 601 | 923 | 1522 |
| 21 KB, bp, sem eco | 650 | 964 | 1570 |
| 21 KB, bp, eco | os 3 juntos num read `\r\r\r`, 27 ms depois do texto (já estavam na fila do ConPTY) | | |
| curto, sem bp | 65 | 174 | 783 |
| multilinha, sem bp | 57 | 166 | 774 |
| 21 KB, sem bp | 1102 | 2102 | 2711 |
| pedido A/B com alvo ocupado, bp | 199 / 200 | 449 / 460 | 1065 / 1073 |

- O intervalo entre o 2º e o 3º Enter é sempre ≈600–610 ms.
- O 1º e o 2º dependem do tamanho e do bracketed paste: ≈200 + 260 ms com bp e texto curto, ≈60 + 110 ms sem bp.
- No 21 KB com eco, os 3 Enters já estavam escritos enquanto a sonda ainda lia o texto. Os tempos são contados da escrita do Maestri, não do que o programa já consumiu.

**Efeito colateral medido.** Um `ask` que inicia um programa no shell (`node probe.js …`) entrega o 2º e o 3º `\r` ao stdin **desse programa**: a sonda nasce e lê `\r` em ~15–500 ms e de novo ≈600 ms depois, em todas as 6 partidas. No primeiro teste isso apareceu como três prompts `PS>` vazios na tela.

### 1.3 Alvo ocupado

Teste: o pedido A dispara 15 s de saída contínua ("working n…" a cada 300 ms), e o pedido B vem 1,65 s depois.

- **B foi digitado na hora:** paste 58 ms depois do POST e os 3 Enters, com a saída correndo. Para um Shell, o Maestri não espera o alvo ficar ocioso antes de entregar.
- Os dois `ask` têm **uma resposta HTTP só**, sem mensagem intermediária nem "busy". As duas chegam ≈5,6 s (B) e ≈5,9 s (A) depois de a saída parar.
- `ask` com o alvo ocioso: a resposta vem ≈5,9–6,0 s depois da última saída (curto: última saída 17:43:42.576, resposta 17:43:48.53).
- O corpo da resposta é a tela em texto puro, ≈5,4 KB.
- **Conclusão:** o retorno do `ask` = ~6 s de saída quieta. A entrega não é bloqueada por saída.

### 1.4 `--raw`

`maestri ask "Escuta" --raw '\x03'` faz `POST /raw {"raw":"\\x03","to":"Escuta"}`:
- o programa lê **1 byte** (`03`), sem Enter;
- a resposta (a tela) volta em 470 ms.

As escapes de `--raw` são decodificadas no app.

### 1.5 Escapes do texto do `ask`

O CLI decodifica `\t` e `\n` do argumento **antes** do JSON.

Exemplo: `node C:\Users\tadao\…` foi enviado como `"node C:\\Users\tadao\\…"`, isto é, `\t` virou um TAB real. No shell isso chegou como `C:\Users\adao\…` (o PSReadLine engoliu o TAB), e o comando falhou com MODULE_NOT_FOUND.

Para mandar uma barra invertida literal é preciso escrever `\\`. A ajuda do `note` diz o mesmo.

### 1.6 Consultas do programa ao terminal (sentido app → terminal)

A sonda escreveu: DA1 `\e[c`, DA2 `\e[>c`, CPR `\e[6n`, OSC 10/11 `?`, XTVERSION `\e[>q`, kitty `\e[?u` e `\e[?1004h`.

| Onde | Respostas recebidas no stdin (5–6 ms) |
|---|---|
| **Maestri** | `\e[?1;2c` `\e[>0;276;0c` `\e[43;8R` `\e]10;rgb:e5e5/e5e5/ebeb\e\` `\e]11;rgb:1a1a/1a1a/1e1e\e\` (XTVERSION e kitty sem resposta) |
| node-pty 1.1.0, ConPTY do Windows (como o staticCore) | `\e[?61;6;7;21;22;23;24;28;32;42c` `\e[>0;10;1c` `\e[1;8R` (quem responde é o **ConPTY**; OSC 10/11 são engolidos, nunca chegam ao host) |
| node-pty 1.1.0 com `useConptyDll: true` | nenhuma resposta do ConPTY: tudo é repassado ao host (`\e[c\e[>c\e[6n\e]10;?…\e[>q\e[?u\e[?1004h`), que é quem responde, como no Maestri |

**A causa está no ConPTY usado.** O Maestri cria o PTY com:
```js
pty.spawn(exe, args, { name: 'xterm-256color', cols, rows, cwd, env, useConptyDll: true }) // só no win32
```
- usa node-pty **1.2.0-beta.15**, com o `conpty.dll` e o `OpenConsole.exe` **1.25.2603.03002** do pacote (`app.asar.unpacked/node_modules/node-pty/build/Release/conpty`);
- o staticCore usa node-pty **1.1.0** sem `useConptyDll`, ou seja, o ConPTY do Windows. O pacote dele traz o OpenConsole 1.23.2510, que não é usado.

Com a dll, o ConPTY repassa as consultas e quem responde é o xterm do Maestri, com as cores do tema. No ConPTY do Windows, um TUI que pergunta a cor de fundo (OSC 11) nunca recebe resposta. Na partida, o ConPTY do Windows ainda manda `\e[?9001h\e[?1004h\e[?25l\e[2J…` ao host; com a dll vêm `\e[1t\e[c\e[?1004h\e[?9001h`.

## 2. API do pipe (relé)

**Transporte.** HTTP/1.0 sobre o named pipe de `MAESTRI_PIPE` (`\\.\pipe\maestri-<8 hex>`), uma conexão por comando.
- O app responde HTTP/1.1, `Content-Type: text/plain; charset=utf-8`, `Connection: close`, e fecha o pipe. O cliente vê EPIPE ao fim, o que é normal.
- **Não há token.** A identidade são os cabeçalhos `X-Terminal-ID` (o card de quem chama) e `X-Workspace-ID`. Quem souber o nome do pipe e um id de terminal age por ele.
- Quem responde é o Electron: `/list` e as rotas de nota são de `app.asar`.

| Comando | Requisição | Resposta observada |
|---|---|---|
| `list` | `GET /list` | 200, corpo JSON `{bands, notes:[{displayName,depth,locked,id,fileName}], farPeers, callerAddress, portals, self:{role,name,maestro}, terminals:[{name,command,id,role,agentType,accountId,running,environmentKind,connection}], noteStacks}`; o CLI formata em texto |
| `note read N 1 3` | `GET /note/read` + `X-Note-Name`, `X-Note-Offset`, `X-Note-Limit` | 200 `[lines 1-1 of 1]\n1\t` |
| `note read Inexistente` | idem | 404 `Note 'Inexistente' not found` → CLI `maestri: <corpo>`, exit 1 |
| `note edit N old new` | `POST /note/edit {"old","new","name"}` | 400 `old text not found in note` |
| `check X` | `GET /check` + `X-Agent-Name` | 200, a tela com o histórico (178 linhas com 43 visíveis; linhas do Codex com os espaços à direita); 404 `Terminal 'Ninguem' not found` |
| `notify M` | `POST /notify {"message"}` | 200 `OK: notification sent.`; com 501 caracteres, 400 `Notification messages are limited to 500 characters.` (o limite é do servidor) |
| `ask X P` | `POST /ask {"prompt","to"}` | uma resposta 200 só, com a tela em texto puro, ≈6 s depois de a saída parar (§1.3); nada intermediário enquanto o alvo trabalha |
| `ask X --raw R` | `POST /raw {"raw","to"}` | 200 com a tela, em ~0,5 s |

- Rotas existentes (listadas do `app.asar`, sem todas exercitadas): `GET /check /floor/list /list /note/read /portal/check /portal/devices /preset/list /role/list /role/show /routine/list /routine/show /workspace/list /wsl/distros`, e `POST /connect /floor/* /note/{create,delete,edit,stack,unstack,write} /portal/{close,create,edit} /preset/edit /role/* /routine/* /team/{arrange,band,dismiss,partitura,recruit} /workspace/{create,move,rename,unload}`, além de `/ask`, `/raw` e `/notify`.
- Não exercitei `note create/write/delete`, para não mexer no canvas do usuário. A semântica deles foi lida no 5.62.

## 3. Resize

**Durante o arraste o Maestri repassa cada tamanho ao PTY.** Não há debounce nem tamanho final só.

Arraste só de largura, 152 → 112 colunas: 12 eventos em 2,0 s, com intervalos de 268, 149, 133, 184, 115, 133, 145, 105, 119, 216 e 418 ms, e passos de ~3 colunas. As linhas ficaram em 42 o tempo todo.

Os outros arrastes:
- só altura, 42 → 18 linhas: 12 eventos em 2,1 s;
- volta: 152×38 → 177×43, com largura e altura juntas, 11 eventos.

Um puxão rápido gera um evento só (177 → 46 → 186 → 172).

**Não há passo de altura depois de uma mudança de largura**, como o 5.67 faz no staticCore. A largura muda sozinha.

**O D71 existe dentro do Maestri.** Com um Codex ocioso no Escuta (sem prompt, sem chamada ao modelo), estreitei só a largura uma vez. O `check` do Maestri mostrou:
```
[        dex to do anything]
[        1-Sol low · ~\Organirz\notWork\staticCore · main · Context 0% used]
[        shortcuts]
```
São as 8 primeiras colunas em branco, sem o "›". A tela continuou assim 10 s depois.

A mesma repro fora do app (`d71-repro.mjs`, Codex 116 → 101 colunas) dá o mesmo resultado nos três ConPTYs: o do Windows, a dll 1.23 do staticCore e a **dll 1.25 do Maestri** (carregando o node-pty de `app.asar.unpacked`). Uma dll mais nova não corrige o D71.

O Maestri convive com o D71 porque o ocioso dele é por hash da tela e não depende de achar o "›". O staticCore exigia o composer (`no_composer`).

Com uma sonda simples, que desenha uma régua na largura toda depois de cada resize, nada sai em branco. O D71 é o repaint que o ConPTY faz da tela de um TUI. As linhas antigas são refeitas na largura nova pelo xterm do Maestri: a régua de 177 virou 172 + 5 depois de 186 → 172.

## O que o staticCore faz diferente

1. **ConPTY.** O Maestri usa `useConptyDll: true` (node-pty 1.2.0-beta.15, OpenConsole 1.25.2603); o staticCore usa o ConPTY do Windows (node-pty 1.1.0).
   - Com isso, no Maestri as consultas DA, CPR e OSC 10/11 são respondidas pelo xterm.
   - No staticCore, o ConPTY responde DA e CPR com os valores dele e **engole OSC 10/11**.
   - Isso não corrige o D71: nos dois a largura deixa 8 colunas em branco.
2. **Entrega a um Shell.**
   - O Maestri cola o texto (com marcadores se o shell ligou o `?2004h`) e manda 3 Enters **cegos** (≈+200/+460/+1070 ms), que caem no programa recém-iniciado.
   - O staticCore (5.35) digita uma linha de comando e dá um Enter só, com o prompt ocioso.
3. **Multilinha.**
   - Com bracketed paste, o Maestri troca `\n` por `\r` dentro do paste; o staticCore escreve o texto sem mexer.
   - Sem bracketed paste, o Maestri manda os `\n` crus; o staticCore recusa (`no_bracketed_paste`).
4. **Pedaços.**
   - O Maestri faz um write só e deixa o ConPTY cortar em 1024.
   - O staticCore faz um write com bracketed paste e, sem ele, pedaços de 1 KB a cada 30 ms. Esses pedaços são inúteis abaixo de 1024, porque o ConPTY já corta.
5. **Enter.**
   - O Maestri manda sempre 3 (no Shell; para agentes não foi medido) e não para quando o texto sai da caixa.
   - O staticCore manda até 3 (500/1500/3000 ms), e só enquanto a cauda do texto está antes do cursor.
6. **Alvo ocupado.**
   - O Maestri entrega na hora, mesmo com saída correndo (Shell).
   - O staticCore espera o ocioso (1 s quieto + hash estável 2 s) e a quietude humana de 3 s.
7. **Retorno do `ask`.**
   - O Maestri responde uma vez só, ≈6 s depois de a saída parar, com a tela.
   - O staticCore observa a resposta pela tela (hash estável 2 s depois de uma mudança, ou 10 s como fallback), consulta o status a cada 250 ms e dá avisos (`waiting`).
8. **Resize.**
   - O Maestri repassa cada passo do arraste (~100–400 ms) e nunca faz o passo de altura.
   - O staticCore (5.67) faz cada mudança de largura em dois passos, (cols, rows+1) e (cols, rows).
9. **`check`.**
   - O Maestri devolve o buffer com o histórico (178 linhas).
   - O staticCore devolve só a área visível, as últimas 200 linhas e no máximo 400 caracteres por linha.
10. **Transporte e autenticação.**
    - Maestri: HTTP/1.0 por comando, erros em texto puro com código HTTP, identidade só por `X-Terminal-ID`, sem token.
    - staticCore: RPC no pipe com token da sessão.
11. **Escapes do CLI.**
    - O Maestri decodifica `\n`/`\t` (e `\\`) nos argumentos de `ask` e das notas, e isso quebra caminhos do Windows como `C:\Users\tadao`.
    - O staticCore não decodifica; só troca CRLF por `\n` e TAB por 2 espaços.
12. **`notify`.** O limite de 500 caracteres é do servidor no Maestri; no staticCore ele vale no CLI e no main (`z.max(500)`).

Não verificado (exigiria sessão paga): o plano e a confirmação do Enter para Claude/Codex (`agentBinary` não nulo), e se o Maestri espera o ocioso antes de entregar a um agente.
