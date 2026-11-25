# Parecer sobre Markdown no card de nota

**Decisão recomendada.** Renderizar no card, manter Markdown como fonte canônica e começar com links copiáveis, imagens representadas pelo texto alternativo e tarefas somente para leitura. Essa versão cabe no renderer e preserva o formato no SQLite, o preload e os contratos de IPC/CLI.

## Origem e fronteira de confiança

O usuário edita pelo card. Agentes ligados à nota substituem o texto com `stcore note write` ou alteram a primeira ocorrência com `edit`. Componentes com a capacidade `notes` podem anexar texto externo a uma nota vinculada. O append relê a revisão e tenta o CAS até três vezes. Autorização para escrever não torna o conteúdo confiável.

O Markdown aparece na janela principal, onde há APIs do preload. Aceitar somente elementos de apresentação conhecidos. Descartar HTML cru, atributos de evento, estilos fornecidos pela nota, SVG, iframe e webview. Para imagens, inclusive por referência, emitir apenas texto, sem criar elemento com `src`. Uma imagem remota poderia revelar IP e horário de leitura sem clique.

Exibir destinos como texto. Não resolver URLs relativas, `//host`, caminhos de disco ou UNC contra a origem do app. Bloquear `file:`, `javascript:`, `data:` e protocolos internos. Se o usuário quiser links ativos, mostrar o destino e abrir somente por gesto explícito, no navegador do sistema. Isso pede IPC estreito, validação do remetente e do URL absoluto no main com `new URL`, esquema `https:`, host presente e sem credenciais, antes de `shell.openExternal`. O abridor de componentes tem permissões próprias.

## Renderização e proteções existentes

O package.json usa React 19.2.0 e não declara renderizador Markdown. Recomendo `react-markdown` com `skipHtml`, lista explícita de elementos e componentes de link/imagem que emitam texto. Um parser próprio teria de manter regras de escape, referências e aninhamento. Usar nós React, sem `innerHTML` nem plugins de HTML cru. DOMPurify só faria sentido se HTML se tornasse requisito, com política restrita de tags, atributos e URLs antes da inserção.

Fixar versão exata compatível, revisar dependências transitivas, scripts e avisos de segurança, versionar o package-lock e instalar com `npm ci`. Evitar plugins dispensáveis e carregamento via CDN.

A CSP em `src/renderer/index.html` restringe scripts a `self` e barra scripts inline, eval e imagens HTTP(S) de outra origem. Ainda admite imagens/fontes `self` e `data:`, estilos inline, conexões `self` e `ws:`, e frames `stcore-component:`. A política do card precisa ser mais restrita que a CSP. Manter a CSP atual.

Em `wiring/core.ts`, a janela tem isolamento de contexto e sandbox ativos, Node desativado e webview habilitado. Em `wiring/shutdown.ts`, o main cancela `will-navigate` e nega `window.open`. Preservar ambos os bloqueios também se houver abertura externa.

## Limites e concorrência

O teto previsto é 65.536 unidades UTF-16. O IPC de save, o CLI write e o append verificam o tamanho. Há uma lacuna em `session-services.ts`: edit limita os operandos separadamente, mas pode compor uma nota acima do teto. `Store.saveNote` não valida o resultado. Recomendo guarda comum antes da mutação, sem alterar o contrato. Para notas legadas acima do teto, oferecer leitura em texto simples limitada, preservando o original.

`note:changed` leva o conteúdo inteiro após o CAS. Manter o filtro por workspace/card, adotar apenas revisão mais nova com rascunho limpo e agrupar rajadas para renderizar a última revisão aceita. Memorizar por texto. Antes do parse, verificar tamanho. Para entradas patológicas dentro do teto, medir tempo e profundidade, limitar a árvore antes de montar o DOM e, se o parse bloquear a janela, movê-lo para worker cancelável com prazo e fallback textual.

Se tarefas forem clicáveis, alterar apenas o marcador na posição da fonte que gerou o item. Verificar texto e revisão exibidos, invalidar cliques em prévia desatualizada e passar pela fila de `saveNote` existente. Em conflito, preservar o rascunho e exigir reconciliação explícita. Reaplicar um clique por índice após escrita externa pode marcar outra tarefa.

## Testes obrigatórios para implementação

- Usar HTML cru, atributos de evento, SVG e frames nas entradas por editor, CLI e append. No Electron, verificar DOM permitido, ausência de execução e de chamadas ao preload ao visualizar.
- Cobrir links e imagens inline/por referência, esquemas com caixa mista e caracteres de controle, caminhos relativos, UNC e disco. Observar rede, navegação, criação de janelas e abertura externa. A leitura deve produzir zero efeitos. Se links ativos forem aprovados, testar a rejeição também no main.
- Exercitar o teto exato, uma unidade acima, Unicode, edit cujo resultado excede o teto e nota legada grande. Medir responsividade com aninhamento profundo, muitos itens e rajada de revisões. Conferir a última revisão visível.
- Concorrer autosave, append e edit externos. Verificar isolamento de workspace/card, eventos atrasados, preservação do rascunho e, se houver checkbox, itens repetidos e clique em revisão obsoleta.

## Decisões do usuário

O card abre em leitura ou edição? Como se alterna entre os modos? Links ficam copiáveis ou abrem HTTPS no navegador? Tarefas são indicativas ou o clique deve persistir imediatamente? Há necessidade de imagens que justifique definir uma política de anexos locais?
