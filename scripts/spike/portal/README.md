# B3.0 — comparação isolada do Portal

Não executa staticCore, shell, PTY ou agente. Usa o Electron e xterm já instalados no projeto. HTTP efêmero em 127.0.0.1 serve somente quatro assets locais, download descartável e resposta lenta; sessões do controller e dos Portais bloqueiam requisições fora dessa origem. Não usa remote-debugging-port, conta web real ou rede externa. A tentativa de navegação externa é bloqueada antes da rede. Chromium usa perfil isolado em `%TEMP%/staticcore-portal-spike/<variante>`, nunca o userData do aplicativo; caches locais desse perfil podem permanecer após o teste.

## Executar fora da sandbox (Fable)

Na raiz do repositório, PowerShell:

```powershell
# Sem npm install/build; usa Electron 44 do node_modules.
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
& .\node_modules\.bin\electron.cmd scripts/spike/portal/main.mjs --variant=webview
# Feche a janela antes da segunda variante.
& .\node_modules\.bin\electron.cmd scripts/spike/portal/main.mjs --variant=contents-view
```

Não execute `npm start`/`npm run dev`: estes abrem o aplicativo real. Se Electron não estiver instalado, interrompa; não é necessário baixar nada para este teste. Diretório de saída criado só ao clicar **Save JSON**: `scripts/spike/portal/out/webview.json` ou `contents-view.json`. Sobrescreve o resultado anterior dessa variante; copie/renomeie manualmente entre cenários (100%/150%, 1/2 Portais). Fechar sem salvar não grava relatório.

## Roteiro idêntico para cada variante

1. Registre manualmente SO, escala de tela 100% ou 150%, tamanho da janela, variante e se há gravação de vídeo. A escala no JSON é devicePixelRatio, não prova da configuração do SO. Use somente a fixture local, sem credenciais ou texto privado.
2. Clique **Reset typing counters / focus xterm**. Digite manualmente exatamente 100 caracteres ASCII (por exemplo, dez vezes uma sequência de dez letras). Não use Enter/backspace/paste/IME nesta medição. O xterm só ecoa localmente: nenhum processo recebe os caracteres. O teste usa contagem esperada declarada, não compara nem persiste o texto. Verifique xtermChars=100/missingChars=0 ao salvar.
3. Clique **Local load 1.5 s** no Portal e volte imediatamente por **Focus xterm**. Faça novamente o passo de 100 caracteres durante a carga. O carregamento inicial também faz fetch lento. Marque manualmente se a carga rouba foco ou se algum caractere foi para o input do Portal. unexpectedFocus conta blur enquanto o usuário pretendia digitar no terminal; minimizar/trocar de app nessa fase também conta, então registre separadamente.
4. Clique no input do Portal e volte ao xterm por clique direto. Teste seleção de texto, roda, IME/composição e paste no xterm/Portal separadamente; estes são qualitativos, não entram na medição ASCII. Reset antes de repetir a contagem.
5. Clique **Pan/zoom 30 s** e **Focus xterm**; digite durante a animação. Observe bordas vermelha/verde/ciano e texto: nenhum pixel do Portal pode escapar do card/stage. Clique **Resize cards**, alterne 1/2 Portais e repita 30 s. Dois Portais podem sair parcialmente do stage durante pan: isso é intencional para testar recorte.
6. Abra **Modal**, clique nele para fechar, alterne **Hide / show workspace**, minimize/restaure e redimensione a janela. Portal não pode aparecer sobre o modal nem em workspace oculto. Observe flashes de um frame (bounds/visibility são assíncronos), roubo de foco e erros de hit-test; anote/vídeo, não são detectados automaticamente.
7. Em cada Portal visível, clique **Popup**, **Download**, **Permission: notifications**, **Permission: camera**, **External navigation (deny)**. Nenhuma janela, arquivo, prompt nativo de permissão, câmera ou navegação externa deve acontecer. Notificações/câmera podem cair no permission-check antes do request: ambos contam como recusa. O texto da fixture e o JSON devem indicar recusas; confira counts/events. Câmera pode ser recusada pelo próprio Chromium/OS antes do handler: anote se não houver contador.
8. Com input do Portal focado, pressione F12 e Ctrl+Shift+I; depois clique **Attempt DevTools API**. Nenhuma janela DevTools deve surgir. `devTools:false` bloqueia a API; before-input-event registra atalhos; devtools-opened fecha como defesa e conta uma falha visível se chegou a abrir. Não habilite DevTools para inspecionar o harness durante a medição.
9. Clique **Save JSON**, espere a confirmação e guarde os dois JSONs + notas/vídeo. Registre também o resultado visual de foco/clip/menus/scroll e qualquer falha no console de lançamento (não há URLs/texto digitado nos logs próprios). Repita 100% e 150%, sempre mesma janela e mesmos passos. A decisão webview vs WebContentsView é do Fable.

## Interpretação e limites

- `latencyP50/P95` em ms mede round-trip renderer → main → ACK, incluindo setBounds síncrono. Não é latência até pintura/apresentação nativa; medir pixels exige vídeo/tracing fora deste harness. Ambas variantes fazem o mesmo IPC por frame: webview retorna zero setBounds e usa transform CSS; contents-view chama setBounds por view visível a cada frame, inclusive bounds idênticos, para medir o teto simples.
- `boundsCallsPerFrame`, `frames`, `slowFrames` (>16,7 ms), `pendingFrames` e `durationMs` cobrem toda a execução, inclusive pausas/minimização. Resultados com app minimizado não são benchmark de renderização contínua: anote ou faça outra execução só de performance. Amostras de latência têm teto 120 mil; pendências 1000 e eventos 2000. JSON só agrega números e códigos fixos, sem timestamps identificáveis, URLs, teclas ou texto da página.
- Webview herda transform/clip DOM; WebContentsView usa interseção do rect com stage e **redimensiona o viewport**, sem recorte nativo com offset nem escala do conteúdo. Essa diferença é deliberadamente exposta, não prova de paridade: confira deslocamento/reflow/hit-test no pan/zoom. Se inaceitável, B3.1 exige outra estratégia ou escolha webview.
- Root controller é uma página local confiável com Node/IPC habilitado exclusivamente neste harness de quatro arquivos. Os dois tipos de Portal remoto têm nodeIntegration=false, contextIsolation=true, sandbox=true, webSecurity=true e devTools=false; não carregam preload nem recebem IPC. Não copiar as preferências do controller para o app ou para páginas remotas. Sessão de Portal é em memória e separada do app; nenhuma identidade web do usuário é usada aqui.
- Recusas são log de eventos codificados, não prova automatizada de todos os caminhos de Chromium. Popup/download/permissões requerem os cliques acima. Sem Electron executado pelo Codex: só validação estática/sintática; números e decisão dependem da execução do Fable.

Referências para o spike: [Web embeds](https://www.electronjs.org/docs/latest/tutorial/web-embeds), [WebContentsView](https://www.electronjs.org/docs/latest/api/web-contents-view), [WebPreferences](https://www.electronjs.org/docs/latest/api/structures/web-preferences). As APIs também estão declaradas no `node_modules/electron/electron.d.ts` instalado; a execução alvo é a versão 44 do projeto.
