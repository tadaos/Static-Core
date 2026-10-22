# Spike B3.0: `<webview>` vs `WebContentsView` (2026-10-22)

Harness: `scripts/spike/portal/` (Codex), dirigido por `drive.mjs` (Playwright + Electron 44.9.2, Windows 11, escala 100%, janela 1440×950). Fixture local; xterm.js real ao lado; 100 caracteres digitados em três momentos (inicial, durante carga de 1,5 s, durante pan/zoom); 2× 30 s de pan/zoom (1 e 2 Portais, cards redimensionados); modal; workspace oculto; minimizar/restaurar; redimensionar janela; popup, download, permissões (notificações, câmera), navegação externa, F12/Ctrl+Shift+I e `openDevTools` por API. JSON agregado em `scripts/spike/portal/out/*.json`; capturas em scratchpad do Fable (`spike-out/<variant>/*.png`, `*-screen.png` = tela real).

| métrica | webview | contents-view |
|---|---|---|
| caracteres recebidos / esperados (última medição) | 100 / 100 | 100 / 100 |
| foco roubado (blur com intenção de digitar) | 0 | 0 |
| chamadas setBounds por frame | 0 | 1,40 |
| latência IPC p50 / p95 (ms) | 0,8 / 1,8 | 1,9 / 4,9–5,5 |
| frames > 16,7 ms (com capturas do driver) | 1859 / 5486 | 1821–2051 / 5456–6014 |
| popup | bloqueado (webview sem `allowpopups`; handler não chamado) | `popup_denied` ×2 |
| download / permissões / navegação externa / DevTools | todos negados | todos negados |
| recorte no pan/zoom | DOM recorta e **escala** o conteúdo | interseção **redimensiona o viewport**; página não escala, refaz layout |
| modal / menus por cima | ordem do DOM resolve | view nativa fica acima de todo o DOM; só esconder resolve |
| workspace oculto | `visibility:hidden` | `setVisible(false)` por frame |

Limites: latência é ACK de IPC, não apresentação; `capturePage` não compõe `WebContentsView` (por isso as capturas `*-screen.png`); frames lentos incluem as capturas do driver; 150% não medido.

**Decisão do Fable: `<webview>`.** Motivos: zero IPC por frame e metade da latência; recorte, escala e oclusão (menus, modais, escudo de ativação, faixa "Agente dirigindo") resolvidos pelo DOM; `WebContentsView` exigiria regra de visibilidade por oclusão e imagem estática ao esconder, e não escala com o zoom do canvas. Condições (revisão do Claude #2 sobre o §6.3): `will-attach-webview` endurecido no main (remove preload, força `partition` `persist:ws-<id>`, webPreferences do §2, `allowpopups` ausente) com token de uma vez emitido por `PortalViews.create(binding)` e validado no attach; canvases de workspaces ocultos continuam montados (ou Portais num host fora do Canvas) para o guest não ser destruído na troca; `setBackgroundThrottling(false)` ou `portal_not_ready` para comandos com o Portal fora da tela; foco só por clique do usuário no card ativo, Esc tratado em `before-input-event`.
