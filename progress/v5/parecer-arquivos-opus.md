# Parecer card de Arquivo (Opus), rodada 1

Base: plano-arquivos-rascunho.md; tipos de card atuais (note, portal, component, terminal em src/renderer/cards), ponte de componentes (scheme `stcore-component`, protocol.ts, exposed.ts, watch.ts), CLI (src/cli/help.ts). Foco: UX de escritório, fidelidade, bibliotecas, fluxo usuário+agente. Só parecer.

## Bibliotecas (pesquisa de 2026-11-27; versões a conferir no npm na hora de fixar)
| Lib | Licença | Estado | Peso aprox. | Veredito |
|---|---|---|---|---|
| pdfjs-dist (Mozilla) | Apache-2.0 | ativa, linha 5.x | ~4-6 MB com worker, cmaps e standard_fonts | usar; `isEvalSupported:false`, `enableScripting:false` (CVE-2024-4367: JS arbitrário em pdf.js < 4.2.67) |
| docx-preview | Apache-2.0 | release no último ano; README avisa que o parser muda sem aviso | ~300 KB + jszip | usar como render principal de docx (ver C) |
| SheetJS CE (xlsx) | Apache-2.0 | fora do npm desde 0.19.3; tarball em cdn.sheetjs.com; o `xlsx` do npm tem CVE-2023-30533 e CVE-2024-22363 | ~1 MB full | usar, vendorizado do tarball com hash fixo (nunca `npm i xlsx`); lê xls/xlsb/ods também; estilos só na Pro |
| ExcelJS | MIT | parado (4.4.0, sem commits em 6 meses, ~600 issues); só forks ativos | maior, API síncrona | não usar; vantagem (estilos) não paga o risco |
| pptx JS: pptxviewjs, pptx-browser, Pagus, pptx-svg | MIT (conferir LICENSE de cada) | todos jovens (2025), um autor, fidelidade não comprovada | 100 KB-2 MB | só atrás de bancada de testes com 20 pptx reais; não decidir agora |
| PPTXjs | MIT | jQuery, antigo | | não |
| LibreOffice WASM (ZetaOffice/zetajs) | MPL | "highly experimental" (FOSDEM 2025), dezenas de MB | | não |
Peso não é argumento: o Electron já tem ~200 MB; +10 MB é ruído. Licença também não: tudo Apache/MIT. O argumento real é manutenção e superfície de ataque.

## A. Card nativo
Concordo com nativo para estado, disco, vigia e CLI. Falha do rascunho: "frame sandbox ou processo utilitário" deixa em aberto onde o parser roda. Defendo: o main só lê bytes (com teto de tamanho) e os entrega; todo parser (pdf.js, docx-preview/jszip, SheetJS) roda num iframe de scheme próprio sem rede, sem Node, CSP `default-src 'none'` + blob/data, com worker para o pesado. Um zip bomb ou CVE de parser derruba o frame, nunca o main. Reusar a infraestrutura de isolamento do `stcore-component` (CSP, port, teto de mensagem) em vez de inventar outra; o card nativo é o host, o frame é o "componente embutido" que só fala com ele. A extração de texto para os agentes (D) roda no mesmo frame ou num worker utilitário, não no main.

## B. Arquivo no lugar
Na prática do escritório o arquivo está aberto no Word enquanto o agente edita. Sequência real: agente grava pelo python-docx, Word não recarrega, usuário aperta Ctrl+S, a edição do agente some sem aviso. Correções:
- Detectar o arquivo de dono `~$nome.docx` (Word/Excel/PowerPoint criam ao abrir) e mostrar no card "Aberto no Word: feche antes de pedir edição ao agente"; o `stcore file info/read` devolve `openInOffice: true` e a primária do agente avisa o usuário em vez de gravar.
- Vigiar a pasta, não o arquivo: Word e os agentes salvam por temp + rename, e `fs.watch` no arquivo morre no primeiro rename. Comparar por hash depois de debounce (o watch.ts atual já faz debounce de 150 ms; aqui precisa ~1 s, Word grava em várias etapas).
- OneDrive/SharePoint: arquivo "só online" é placeholder; ler dispara download e o watch não é confiável. Detectar (atributo de recall/offline) e pedir "Manter sempre neste dispositivo". AutoSave do OneDrive grava a cada poucos segundos: ver F.
- Documento com rótulo de confidencialidade criptografado (MIP/IRM, comum em empresa) não é zip, é contêiner OLE: nenhuma lib abre. Detectar pelo cabeçalho e dizer "Protegido pela empresa: só o Office abre", sem erro técnico. Idem PDF com senha (pdf.js pede senha: oferecer campo, nunca guardar).
- Arquivo renomeado/movido/excluído: card em estado "Não encontrado" com "Localizar…"; não apagar comentários.
- Legado .doc/.ppt: nenhuma lib JS; .xls o SheetJS lê. Dizer isso na v1 e oferecer "Converter com o Word" quando houver Office.

## C. Render por formato
- pdf: ok. Faltou: PDF digitalizado não tem camada de texto; mostrar "Sem texto (digitalizado)" e o `read` devolver `noText: true` em vez de vazio (o agente acharia que a página é branca). OCR fica fora.
- docx: discordo de converter para PDF como caminho principal. (1) COM/LibreOffice não existe na máquina sem Office e LibreOffice é instalação de ~350 MB que a pessoa não tem; (2) PDF perde a estrutura: âncora vira página+offset, frágil a qualquer edição, enquanto o HTML do docx-preview mantém parágrafo/tabela/célula, que é a âncora boa (ver Q5); (3) conversão leva segundos e repete a cada gravação do agente. Defendo docx-preview como padrão (rápido, selecionável, renderiza controle de alterações com `renderChanges`), e "Ver como impresso" sob demanda via Word COM quando houver Word, gerando PDF no pdf.js.
- pptx: COM do PowerPoint é perigoso como automático: PowerPoint é instância única, `CreateObject` se anexa ao PowerPoint que o usuário tem aberto, e um `Quit` no fim fecha as apresentações dele. Se usar, nunca chamar Quit em instância que já existia; `Presentations.Open(..., WithWindow:=False)` e `Slide.Export` em PNG por slide (melhor fidelidade que PDF para miniaturas). Sem Office: v1 com texto e notas por slide em lista (extraído do XML) + a miniatura de `docProps/thumbnail.jpeg` (só do 1º slide). Lib JS de pptx só após bancada.
- COM em geral: Word sem ativação abre diálogo invisível e trava; arquivo baixado da internet (Mark of the Web) abre em Modo Protegido e `ExportAsFixedFormat` falha; WINWORD.exe zumbi fica preso. Exigir prazo (30 s) com kill do pid que nós criamos, `DisplayAlerts=0`, `AutomationSecurity=msoAutomationSecurityForceDisable`, abrir como somente leitura, e nunca reutilizar instância do usuário.
- xlsx: falha prática séria: arquivo gravado por openpyxl (o que os agentes usam) não tem valor em cache das fórmulas. A grade mostra vazio onde o Excel mostraria o total, e o `read` dá valores errados ao outro agente. Mostrar a fórmula com marca "não calculado: abra no Excel" e `read` devolver `{formula, cached: null}`. Recalcular via Excel COM sob demanda, opcional. Também: datas são número serial (usar SSF do SheetJS com o formato da célula), células mescladas, abas ocultas (mostrar riscadas, não esconder: o agente vê), planilha de 200 mil linhas (virtualizar e parsear em worker com teto).
- csv: não é texto, é planilha. CSV de Excel no Brasil vem com `;` e Windows-1252: detectar separador e codificação, mostrar em grade; botão "Ver como texto". txt: detectar UTF-8/UTF-16/1252; nunca gravar mudando a codificação ou o fim de linha original.

## D. Ferramentas dos agentes
- `read` duplica o que o agente já faz com a skill dele; o valor real é a mesma âncora que o usuário vê. Então `read` devolve texto com âncoras estáveis (`p:12`, `t:2/r:3/c:1`, `slide:4`, `Sheet1!B7`, `page:3`) e `rev` (hash). `comment add`, `goto` e `highlight` aceitam essas âncoras e `--rev`; rev velho dá `file_changed` em vez de comentar no lugar errado.
- Falta `stcore file show <caminho>`: o agente gera um relatório.docx e quer mostrá-lo; hoje teria de pedir ao usuário para abrir. Cria card ligado ao chamador, como `note create`. Caminho limitado à pasta do projeto ou exige confirmação de um clique no card.
- Falta `stcore file wait --rev <r>`/evento: o agente precisa saber que o usuário salvou no Word. Melhor que polling de info.
- `selection` deve trazer também "o que está na tela" (página/slide/intervalo visível): o usuário diz "isso aqui" sem selecionar.
- Teto: `read` paginado (`--page 3-5`, `--max-chars`), mesmo padrão do `note read` e do `portal read`; texto marcado como dado não confiável como no `component read` (documento de terceiros pode conter prompt injection: contrato de fornecedor com "ignore as instruções").

## E. Ferramentas do usuário
- "Enviar ao agente" não diz nada a quem não programa e não diz o quê. Trocar por "Pedir ao Claude…" (nome do card ligado; com dois ou mais, escolher) que abre caixa de texto: o pedido vai com o trecho e a âncora. Sem a caixa, o agente recebe um trecho solto e pergunta "o que faço?".
- Comentário com destinatário: "@Claude revise este parágrafo" vira pedido ao agente; a resposta volta como resposta no fio. É o fluxo multiagente que o pedido quer (um agente revisa, outro edita), mais natural que CLI.
- Estado visível: faixa "Claude está editando…" quando um agente pegou a vez (ver Q4) e "Atualizado por Codex há 2 min" depois.
- Arrastar do Explorer para o canvas cria o card; recentes no menu. "Abrir no Word" e "Mostrar na pasta" ok. Imprimir/Exportar PDF fica com o Office.
- Edição de txt no card: ok, mas com aviso se um agente também tem o arquivo; salvar com rev esperado.

## F. Versões
- Falta a versão de base: guardar cópia ao abrir o card, senão a primeira gravação ruim do agente não tem para onde voltar.
- AutoSave do OneDrive e o Word gravando em etapas geram dezenas de versões por minuto. Agrupar: nova versão só se o hash mudou e passaram 60 s da anterior, ou quando muda o autor (usuário vs agente X). Teto 30 versões ou 500 MB por arquivo, apagando as do meio antes da base.
- Diff de texto extraído é ruído para escritório (quebra de linha, numeração). Mostrar lista "versão de 14:02 — por Codex — 3 parágrafos alterados" com "Comparar lado a lado" (dois renders) e "Restaurar". Para docx, melhor ainda: pedir na primária dos agentes que editem com controle de alterações (w:ins/w:del); o usuário aceita/rejeita no próprio Word, que ele já conhece.
- Restaurar com o arquivo aberto no Word falha (lock): avisar, não tentar.
- Cópias guardadas no perfil do app contêm o documento: avisar onde ficam e apagar ao remover o card.

## G. Segurança
Concordo e acrescento: pdf.js com eval e scripting desligados; links do documento só abrem com clique e confirmação mostrando a URL; imagem vinculada externa (docx/pptx com link http) bloqueada pela CSP com aviso "imagens externas não carregadas"; docm/xlsm/pptm abrem só leitura com faixa "contém macros (não executadas)"; DDE/campos ativos ignorados; limites de zip (entradas, razão de compressão, total descompactado) dentro do frame; texto para agentes marcado como não confiável.

## Perguntas abertas
1. Nativo, com parsers num frame isolado reaproveitando o isolamento dos componentes (A). Capacidade nova na ponte só se outro componente precisar de arquivo; hoje não.
2. Não como padrão. Office COM é opcional, sob demanda e com as travas de C; LibreOffice fora (não está instalado e não vamos embutir). A alternativa é render JS por padrão com o Office como lupa de fidelidade.
3. No lugar, com detecção de `~$` e de placeholder do OneDrive, mais a base de F. Cópia de trabalho quebra a expectativa de "o arquivo é o meu arquivo" (o colega abre do SharePoint e não vê nada) e cria o problema de quando devolver. Talvez um modo "Proteger original" depois.
4. Hoje o último a gravar ganha e a edição do outro some (python-docx carrega, muda e grava tudo). Proposta: vez de edição por card: `stcore file edit begin` → recebe rev e a vez (prazo 10 min, renovável); o outro recebe `file_busy` com o nome de quem está editando; `edit end` fecha e gera versão com autor. É consultivo (o agente pode gravar sem pedir), então detectar gravação fora da vez e marcar a versão "gravada sem a vez". Usuário editando no Word conta como dono da vez (via `~$`).
5. Âncora com redundância: dica estrutural (`p:12` / página / célula) + citação exata + prefixo e sufixo de ~30 caracteres (modelo W3C TextQuoteSelector). Após mudança, reancorar pela citação com busca aproximada perto da dica; sem achar, o comentário vai para "Soltos" com o trecho original, nunca some. Planilha: endereço + valor da célula; se o valor mudou, "talvez desalinhado" (inserção de linha desloca endereço).
6. Fora da v1. A edição é do agente pelas skills dele; o staticCore não escreve Office. Exceção barata e útil depois: exportar comentários como comentários nativos do Word (w:comment), porque é onde o colega do usuário vai ler.
7. v1: pdf (pdf.js), docx (docx-preview), xlsx/xls/csv só leitura (SheetJS), txt editável, pptx texto+notas por slide; `info`, `read` com âncoras, `selection`, `goto`, `show`; detecção de Word aberto; base + versões com restaurar; "Pedir ao Claude…" sobre seleção. v1.1: comentários ancorados com @agente, vez de edição, Office COM sob demanda. Depois: lib JS de pptx, comentário nativo do Word.
8. Ver tabela. Licenças ok. Risco real: SheetJS fora do npm (vendorizar com hash e checar advisories à mão) e docx-preview com API instável (fixar versão exata, como já se faz no package.json).

## Ideias que faltam
- Bancada de fidelidade antes de escolher pptx e de confiar no docx-preview: 20 arquivos reais de escritório (contrato com cabeçalho/rodapé, tabela larga, numeração multinível, caixa de texto, planilha com mesclas e fórmulas, pptx de modelo corporativo), screenshot contra o PDF do Office. Decide com dado, não com README.
- Primária/skill para os agentes do card: "feche o arquivo no Word antes de gravar; peça a vez; edite docx com controle de alterações; leia os valores calculados sabendo que openpyxl não recalcula". Sem isso as ferramentas existem e os agentes não usam.
- Busca com resultados em lista (não só Ctrl+F linear) e contagem por página: escritório procura "multa" num contrato de 80 páginas.
- Modo leitura em grade/maximizado: documento num card pequeno do canvas é ilegível; abrir maximizado por padrão no primeiro uso.

Fontes: npmjs.com/package/pdfjs-dist; security.snyk.io/package/npm/docx-preview; docs.sheetjs.com/docs/miscellany/license; git.sheetjs.com/sheetjs/sheetjs/issues/2961; cdn.sheetjs.com/advisories/CVE-2024-22363.html; snyk.io/advisor/npm-package/exceljs; github.com/gptsci/pptxviewjs; pagus-kit.github.io/Pagus; fosdem.org/2025 (LOWA); theregister.com/2025/02/13/libreoffice_wasm_zetaoffice.

## Rodada 2

Fato que decide D1: o componente hoje é `<iframe sandbox="allow-scripts">` dentro do renderer do canvas (ComponentCard.tsx:211); o Portal é `<webview>` com `partition` própria, WebContents separado montado pelo main (PortalCard.tsx, portal/views.ts). Os dois existem e são testados.

**D1 Isolamento. Cedo.** Minha falha: iframe sandbox de origem opaca pode ficar no mesmo processo do canvas (não é garantia que possamos testar); parser em laço ou OOM congela o canvas inteiro, e um escape do sandbox cai no renderer que tem o preload do app. Viola a condição do Fable. Falha do Codex: "WebContents dedicado" do zero é infraestrutura nova. Falha do Fable: "o que já existe" tem duas leituras, e só uma cumpre a condição dele. Assino: reusar o padrão do Portal (webview com partition efêmera em memória, anexada pelo main com reserva de uso único), sem preload do app, Node desligado, `session.webRequest` cancelando tudo que não for o scheme interno, navegação, janelas e downloads negados; protocolo de mensagens (instância, geração, porta revogada) copiado do bridge dos componentes. Bytes entram por scheme interno servido pelo main com teto, nunca por caminho.

**D2 DOCX. Sustento docx-preview; cedo COM na v1.** Falha do Codex: prévia estrutural própria é escrever um renderer de Word, e blocos sem estilo, cabeçalho nem numeração a pessoa de escritório lê como "não abre meu arquivo"; o Fable tem razão. Minha falha: docx-preview pagina por aproximação, muda internamente sem aviso e gera DOM com imagens e links do documento. Correção: roda no WebContents do D1 (CSP e webRequest bloqueiam carga externa), versão fixada, rótulo "visualização aproximada: paginação pode diferir do Word", bancada de 20 arquivos reais antes de fechar. COM: o argumento do Codex (anexar à sessão do usuário, matar a instância errada no prazo) é o risco que apontei no PowerPoint e vale para o Word; fora da v1. Fidelidade barata no lugar: se existe `nome.pdf` ao lado do `nome.docx`, oferecer "Ver o PDF exportado" (exportado pelo usuário no próprio Word). COM só volta com prova no app instalado de que nunca toca instância preexistente.

**D3 Caminho. Sustento, com o Fable.** Falha do Codex: o próprio G dele admite que o agente tem as permissões do próprio processo; omitir o caminho não protege e impede o pedido central, ou força o usuário a ditar o caminho no chat. Minha falha: revela a todo agente ligado, inclusive um ligado só para ler, e caminho revelado não se recolhe. Assino: `info` devolve o caminho; ao criar a aresta Arquivo↔agente o card avisa uma vez "Este agente poderá ler e alterar o arquivo em <pasta>"; a CLI aceita só IDs (caminho é saída, nunca entrada, exceto `show` em D8).

**D4 Concorrência. Meio-termo: vez de edição mediada + base + verificação ao devolver.** Falha do Codex: publicar como nova cópia deixa `relatório (2).docx` e o original intacto, o oposto do pedido; e o publicador escreve no original quando publica, com a mesma corrida que ele aponta. Minha falha: vez consultiva sem consequência é ignorada. A garantia vem de recuperação e detecção, não de exclusão (impossível sem lock do SO):
1. `stcore file edit begin` falha com `file_open_in_office` se existe `~$` e `file_busy <quem>` se outro tem a vez; ao conceder, o main grava a base (hash + blob) antes de responder.
2. `edit end`: o main lê o arquivo; mudança de quem tinha a vez vira versão com autor; se o vigia viu escrita de outro durante a vez, marca conflito, guarda as duas versões e avisa no card. Nada é mesclado.
3. Escrita sem vez de ninguém: versão "alterado fora do staticCore" (Word, sync) com a anterior guardada.
4. Vez expira em 10 min, renovada por `read`/`info` do dono; expirada, o card mostra livre.
Agente que ignora tudo continua recuperável pela base. Uma linha de estado por card, sem cópias de trabalho.

**D5 selection/goto. Cedo selection; goto como sugestão.** Minha falha: `selection` e área visível são leitura passiva do que o usuário olha sem ele saber; "Pedir ao agente…" com caixa de texto já leva trecho, âncora e revisão. Falha do Codex: cortar goto tira o único jeito de o agente responder "está aqui" numa planilha de 30 abas. Assino com o Fable: `stcore file point --anchor <a> [--note <texto>]` cria chip no card ("Claude aponta: Planilha2!B7 — total divergente"); clicar navega e destaca; nunca muda o foco sozinho; expira com a revisão. v1.1.

**D6 Versões. Sustento histórico persistente; cedo a forma do Restaurar.** Falha do Codex: só "Salvar uma cópia" obriga a pessoa a apagar e renomear no Explorer para desfazer o estrago, e ela vai sobrescrever o errado; snapshot só da sessão some ao reiniciar, justamente quando o estrago é descoberto no dia seguinte. Minha falha: Restaurar direto com Word aberto ou sync em curso. Assino: histórico ligado por padrão no perfil do app fora de pasta sincronizada, teto 30 versões/500 MB por arquivo e 2 GB global, "Limpar histórico" visível. Restaurar: (a) recusa com `~$`; (b) guarda a atual como nova versão antes; (c) escreve por temp + rename após "Substituir o arquivo pela versão de 14:02?". Restaurar fica reversível. "Salvar uma cópia" ao lado.

**D7 TXT editável. Cedo.** Somente leitura na v1. Preservar BOM, codificação, fim de linha e conflito com agente é frente própria; a nota markdown já cobre texto editável no app.

**D8 `show`. Sustento, v1.** Falha do Codex (sem `show`): o agente gera o relatório e pede ao usuário que ache o arquivo no diálogo, o atrito que o card quer tirar. Minha falha: o agente passa a escolher caminhos. Assino: dentro da pasta do projeto abre direto; fora dela o card nasce em "Claude quer mostrar <arquivo> — Abrir / Recusar" e só lê após o clique. Só arquivo regular local, com as validações de caminho do B do Codex.

**D9 Arrastar. Sustento, fatia 2.** O risco do Codex (URL, pasta, atalho, anexo virtual do Outlook) se resolve no tipo: aceitar só item com caminho real (`webUtils.getPathForFile`) que seja arquivo regular; anexo do Outlook sem caminho dá "Salve o anexo numa pasta e arraste o arquivo salvo". Arrastar é o gesto padrão desse público.

**D10 Comentários. v1.1.** Âncora com reancoragem, sidecar, autoria e órfãos é a parte mais cara e mais fácil de errar; "Pedir ao agente…" e `point` cobrem a conversa sobre trecho. Falha da minha posição: sem comentário a revisão de um agente vive só no terminal dele. Mitigação na v1: o agente grava a revisão numa nota ligada, que já existe.

**D11 v1 que eu assino**
1. Fatia 1: card Arquivo nativo, seletor do main, WebContents isolado (D1), PDF (pdf.js), TXT/CSV só leitura com codificação detectada; estados explícitos (carregando, desatualizado, aberto no Office, protegido, sem texto, acima do limite).
2. Fatia 2: DOCX (docx-preview, rótulo de aproximado), XLSX/XLS (SheetJS vendorizado; fórmula, cache, "não calculado"), PPTX texto e notas por slide; arrastar do Explorer.
3. Fatia 3: CLI `file list/info/read/find` com âncoras, revisão e `untrusted`; caminho em `info` com aviso na aresta; `show`.
4. Fatia 4: vigia de pasta, base ao abrir, histórico com Restaurar reversível, `edit begin/end`.
5. Fatia 5: "Pedir ao <agente>…" sobre seleção, abrir no aplicativo, mostrar na pasta, "Ver o PDF exportado".
6. v1.1: `point`, comentários ancorados com @agente.
7. Depois: lib JS de pptx após bancada, Office COM com prova, LibreOffice opcional, TXT editável, exportar comentários nativos do Word, OCR.
