# Avaliação independente: Card de Arquivo (ciclo 1), Opus

2026-11-27. Li só `plano-arquivos-consenso.md` e o código. Foco: pessoa de escritório, fidelidade de render, fluxo usuário+agentes, escopo.

## Conferido no código (afeta a viabilidade)
- Drop no canvas (`src/renderer/canvas/Canvas.tsx:21,428`) chama `importDropped`, que recusa tudo que não é `.json` de componente (`studio/StudioHost.tsx:57`). E `fileDrag` ignora drops sobre um card. Nenhum preload expõe `webUtils.getPathForFile`. Com `sandbox:true` (`wiring/core.ts:52`), `File.path` não existe, e sem isso o renderer não sabe o caminho do arquivo solto. A F2 precisa de uma ponte nova no preload e de roteamento por tipo. `.json` continua indo para a importação de componente. Um `.docx` é um zip e não pode cair no validador de pacote.
- O Portal usa `persist:ws-<id>` (`portal/views.ts:35`), não partição efêmera. "Padrão do Portal" na decisão 2 quer dizer o fluxo de attach por token (`will-attach-webview`). A partição e os handlers de rede precisam ser novos.
- Componentes rodam em iframe `sandbox="allow-scripts"` com origem opaca e porta (`cards/ComponentCard.tsx:211`). É o caminho mais barato para o visualizador. Ver decisão 2.
- A CLI endereça notas e componentes **por nome** (`stcore note read <nota>`, `component read <nome>`, `cli/help.ts`). "Sempre por ID" (decisão 5) quebra o costume que a primária já ensina.
- A persistência é `node:sqlite` com migração por `user_version` (`database.ts`). Tabela própria nó→arquivo é viável e segue o padrão (`component_decisions`).

## Por decisão

**1. Card nativo `file`.** Atende. Falha: a decisão não diz o que acontece com o card quando o workspace é aberto em outra máquina ou o caminho muda (OneDrive renomeia a pasta "Documentos"). Correção: guardar caminho + tamanho + hash da última revisão. Em "não encontrado", oferecer "Localizar…" (seletor) com reassociação. **Manter.**

**2. Isolamento em WebContents separado + extrator oculto.** Atende à segurança, mas paga dois runtimes de parse (webview do card + WebContents oculto), os dois com o mesmo protocolo de porta revogável. Cenário: PDF de 300 páginas aberto no card. O extrator oculto parseia o mesmo arquivo de novo, em paralelo, sem a pessoa ter pedido nada a um agente. Correção: (a) o extrator roda **sob demanda** (primeiro `read`/`find` por revisão, com cache) e nunca ao abrir; (b) um só WebContents oculto reaproveitado com fila, não um por job; (c) reaproveitar o host de iframe dos componentes (porta e geração prontas) no lugar de um `<webview>` novo **só se** o iframe sandbox rodar fora do processo do canvas (conferir na lista de processos); senão um loop do pdf.js num PDF hostil congela o canvas e a decisão 2 cai. O watchdog de 20 s mata o processo do extrator, não a aba do card. **Mudar.**

**3. Render.** Aqui o plano falha com o público.
- DOCX via docx-preview: a pessoa de escritório compara com o Word na hora. Quebra de página, cabeçalho/rodapé, numeração de lista, caixas de texto, campos (sumário) e fontes não instaladas saem diferentes. Com o rótulo "aproximada" ela passa a desconfiar do card inteiro. Ela **tem Office** (premissa do pedido), e o render fiel está na máquina: `Word.Application` → `ExportAsFixedFormat` para PDF, em instância própria, `AutomationSecurity=ForceDisable`, `DisplayAlerts=0`, somente leitura, PDF em cache por revisão, mostrado pelo mesmo pdf.js. Proposta: docx-preview como prévia imediata e um botão "Ver como no Word" (opt-in; tempo não medido), que vira padrão se a bancada mostrar que funciona. Custos assumidos: o Word parseia o arquivo nativamente, fora de sandbox (risco aceito = o mesmo de dar dois cliques no arquivo); instância invisível pode travar num modal (reparar, Modo Protegido, converter), então o watchdog mata **pelo PID da instância criada**, que nunca se anexa ao Word aberto da pessoa; sem Office, sem ativação ou arquivo IRM: volta ao docx-preview com o estado explícito.
- PPTX só texto: slides são visuais. "Texto e notas" não serve para revisar uma apresentação. O mesmo caminho COM (PowerPoint `SaveAs` PDF) dá render fiel por slide. Sem isso, o PPTX deveria sair da v1 em vez de entrar capado.
- XLSX "não calculado": cenário certo depois da F4. O agente edita com openpyxl, os valores em cache somem e a planilha da pessoa aparece em branco no card. Parece que o agente estragou o arquivo. Correção: a primária manda gravar `wb.calculation.fullCalcOnLoad = True`, e o card troca "não calculado" por "Valores recalculados ao abrir no Excel", com o botão "Abrir no Excel". Com COM disponível, "Recalcular com o Excel" (abre, calcula, salva cópia de prévia, nunca o original).
- Faltam `.doc`/`.xls`/`.ppt` legados (comuns em escritório). `.xls` entra pelo SheetJS. `.doc`/`.ppt` precisam de estado explícito "formato antigo: abrir no Word", ou do caminho COM.
- **Mudar:** liberar Office COM na v1 como render fiel opcional, só leitura, sobre uma cópia do snapshot. Isso também resolve PPTX.

**4. Arquivo no lugar + revisões + estados.** Três riscos contra a realidade do Windows:
- Arquivo de dono do Word: para nomes longos o Word **substitui os primeiros caracteres** (`Relatorio.docx` → `~$latorio.docx`), o Excel prefixa (`~$Plan.xlsx`), e o `~$` fica órfão depois de um crash. Procurar só `~$`+nome dá falso negativo e falso positivo. Correção: varrer `~$*` na pasta e casar o sufixo; confirmar tentando abrir com escrita exclusiva (o Word segura o arquivo com negação de escrita, e a abertura falha com EBUSY/EPERM). `~$` sem trava real = "órfão", ignorado.
- "Só online": `fs.stat` do Node não expõe `FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS`/`OFFLINE`. **Ler já dispara o download**, ou seja, o próprio extrator hidrata o arquivo. É preciso consultar o atributo (PowerShell `Get-Item .Attributes` ou nativo) antes de qualquer leitura e pedir clique para baixar.
- O Word salva por temp+rename, e com isso o ID de arquivo do NTFS muda a cada salvamento. A "identidade do arquivo" da decisão 6 não pode ser o file index. Usar o caminho normalizado (longo, maiúsculas/minúsculas). A vigia na pasta pai está certa por isso.
- **Mudar** os três pontos acima. O resto fica.

**5. CLI.** "Sempre por ID" contradiz a CLI atual (nome ou id). O agente vai tentar `stcore file read "Contrato.pdf"`. Correção: nome do card como em `note`/`component`, com `file_ambiguous` listando os candidatos. `find` com âncoras é caro de fazer bem (PDF sem estrutura, tabelas). Claude e Codex leem PDF/DOCX melhor pelas próprias ferramentas. Proposta: `stcore file snapshot <card>` devolve o caminho de uma **cópia só leitura da revisão** no perfil, e não o original (o caminho do original continua oculto). Com isso, `read` paginado basta e `find` sai da v1. **Mudar.**

**6. Edição pelo agente no arquivo real.** Atende e é a escolha certa (o staticCore não escreve Office). Falhas práticas:
- Cenário comum: a pessoa está com o docx aberto no Word e pede "ajusta a seção 3". `edit begin` recusa com `file_open_in_office`, o agente relata, e a pessoa não entende. O card precisa mostrar essa recusa na hora: "Feche no Word para o <agente> editar". Hoje ela só aparece na saída do agente.
- Expirar em 10 min com renovação é complexidade que não paga. Um script python termina em segundos, e um agente travado segura a vez. Simplificar: a vez dura até `end`, ou até o card do agente sair/morrer (o registry já sabe), mais um botão "Retomar a vez" no card.
- Conflito "guarda as duas" sem diff deixa a pessoa sem saber qual escolher. Ver 7.
- **Manter** o modelo, **mudar** a expiração e mostrar a recusa no card.

**7. Checkpoints e Restaurar.** Necessário. Tetos de 500 MB/arquivo e 2 GB global são generosos demais para o perfil (`%APPDATA%`, muitas vezes ele mesmo em OneDrive corporativo via Known Folder Move: conferir que o perfil não está sincronizado). "Sem diff; comparação é abrir duas versões" não funciona num card só. Correção: o histórico lista revisão, autor, hora e **resumo de texto** (vem de graça do extrator: "+3 parágrafos, −1 página") e abre a versão antiga num segundo card só leitura. 10 por arquivo bastam. **Mudar.**

**8. Ações do usuário.** "Pedir ao <agente>…" com âncora é o melhor ponto do plano. Falta: com vários agentes ligados, o destino precisa vir pré-selecionado (o último usado). "Sem selection passivo" está certo. **Manter.**

**9. `file show`.** Útil (o agente gera um relatório e mostra). Risco: o card pendente nasce onde? Seguir `terminal create`/`note create` (à direita/esquerda do card do agente, já ligado). **Manter.**

**10. Comentários do staticCore.** Sobra. Comentários que ficam fora do arquivo não aparecem no Word nem para quem recebe o documento por e-mail, e a pessoa de escritório espera comentários do Word. Os agentes já sabem inserir comentários e controle de alterações nativos com as ferramentas deles (decisão 6). Custo alto (âncora por revisão, UI, CLI, "de versão anterior"), retorno baixo. **Cortar** da v1. Substituir por uma linha na primária: "para anotar, use comentários nativos do Word com a vez".

**11. Segurança.** Correta. Falta: o render COM (se entrar) roda em cópia, com macros desativadas e `AutomationSecurity` antes do `Open`. `.docm`/`.xlsm` nunca passam por COM. Links externos em PDF (`/URI`, `/Launch`): `/Launch` é negado sempre, não só confirmado. **Manter** + esses itens.

**12. Primária.** Mantém, mais curta. Incluir: usar o nome do card, `fullCalcOnLoad`, comentários nativos, "nunca salve sobre o arquivo sem `edit begin`".

## Contradições internas
- Decisão 5 diz "nunca aceita caminho". A decisão 6 devolve o caminho no `edit begin`, e o interruptor da 6 avisa que "saberão o caminho". É coerente só se o caminho aparecer apenas com o interruptor ligado. Escrever isso explicitamente, e dizer que `info` nunca mostra o caminho.
- Decisão 4 tem o estado "aberto no Office" e a 7 recusa Restaurar com `~$`. As duas dependem da detecção de dono, que hoje está errada (ver 4).
- "Vez por documento entre workspaces" exige um registro global de vez no main, mas a CLI resolve o card no workspace do agente. Definir que a recusa `file_busy` nomeia o card de outro workspace sem vazar o título dele.
- Fatias: a F3 (CLI) vem antes da F4 (vigia/revisões), mas a CLI já devolve `revisão` e `file_changed`. Ou as revisões entram na F1, ou a F3 fica com o contrato provisório.

## Escopo
Seis fatias com dois runtimes de parse, cinco formatos, vez, checkpoints, comentários e `show` é uma frente do tamanho do Trello v3 inteiro. O ganho para a pessoa está em: ver bem (PDF, DOCX fiel), pedir ao agente com âncora, o agente editar com segurança e desfazer. Proposta de v1: F1 (com revisões), F2 sem PPTX texto, F3 sem `find` e com `snapshot`, F4 simplificada, F5. A F6 sai. O PPTX entra só com render fiel.

## As 3 mudanças mais importantes
1. **Render fiel pelo Office da própria máquina** (COM → PDF, cópia, só leitura, macros desligadas), opcional na v1. Resolve DOCX "aproximado", PPTX sem visual e valores de XLSX não calculados. É o que separa "card útil" de "card em que não confio".
2. **Detecção de "aberto no Office" e de "só online" feita direito** (sufixo do `~$` + tentativa de abertura exclusiva; atributo de recall antes de ler; identidade por caminho, não por file index). Sem isso, a vez, o Restaurar e o OneDrive falham calados.
3. **Cortar comentários próprios e `find`, e dar ao agente uma cópia só leitura da revisão** (`snapshot`). Isso reduz o extrator a `read` sob demanda e usa os leitores nativos dos agentes. Libera o escopo para as mudanças 1 e 2.

## Ciclo 2

### T1 Edição: cópia de trabalho com aplicação mediada. Cedo à cópia e sustento três correções.
- **Falha 1, sandbox do agente.** A cópia fica no perfil do app, fora do cwd do agente. O Codex em `workspace-write` não grava fora das raízes graváveis e o comando falha. O Claude Code pede permissão a cada edição fora do diretório de trabalho, e a pessoa de escritório recebe um prompt técnico que não entende. Hoje o `codex-launch.ts` e o `claude-launch.ts` não passam `--add-dir`, e as duas CLIs locais aceitam essa opção. Correção: uma raiz de trabalho fixa por perfil (`<perfil>/file-work/`), passada como `--add-dir` no launch dos dois provedores, com um subdiretório por trabalho. Spike curto antes da F3: o Codex grava ali sob o sandbox do Windows?
- **Falha 2, proposta cega.** "Aplicar depois" sem ver o resultado obriga a pessoa a aprovar sem saber o que aprova. Correção: a proposta abre no próprio card com o mesmo visualizador, alternando entre "Original R0" e "Proposta", mais o resumo de texto do extrator (parágrafos/células/páginas alteradas). O agente pode continuar gravando na cópia depois do `end`. Por isso o `end` congela um snapshot por hash, e é esse snapshot que se aplica.
- **Falha 3, janela de aplicação.** Entre a conferência (original = R0 e abertura exclusiva) e a gravação, o OneDrive ou o Office ainda podem escrever. Correção: `ReplaceFileW` com arquivo de backup no mesmo volume. Ele preserva ACL e atributos, e o backup é o checkpoint. Em falha de compartilhamento, a proposta volta a pendente e não há retry automático. "Aplicar automaticamente" só vale se o original estiver em disco local e fora de pasta sincronizada. Em OneDrive, sempre pedir aprovação. Uma aplicação automática no meio de uma coautoria remota vira uma versão do OneDrive que ninguém pediu.
- Assino: síntese T1 + raiz `--add-dir` + prévia da proposta no card + `ReplaceFileW` com backup + automático só local. Sem vez global e sem expiração (cedo).

### T2 Fidelidade: aceito o gate por spike e sustento uma regra para o PowerPoint.
- **Falha.** `PowerPoint.Application` é instância única. Com o PowerPoint aberto pela pessoa, o COM se anexa à instância dela, e matar pelo PID fecha as apresentações abertas sem salvar. O Word cria uma instância nova por `New-Object`, mas carrega o `Normal.dotm` em uso e pode abrir um modal. Arquivos com Mark of the Web podem cair no Modo Protegido, e aí o `Documents.Open` falha ou trava.
- Assino: Word e Excel via COM entram na v1 se o spike passar (instância própria confirmada pelo PID novo, `SaveChanges=false`, prazo de 20 s que mata limpo, arquivo com MOTW testado). O PowerPoint só renderiza **quando não há processo POWERPNT.EXE**. Senão o botão diz "Feche o PowerPoint para ver os slides". Sem spike aprovado, PPTX com texto e rótulo.

### T3 Leitura: aceito.
- **Falha.** O `snapshot` vive no perfil. O Claude Code pergunta antes de ler fora do cwd, e o Codex lê, mas isso depende da política. Correção: o snapshot também fica sob a raiz `--add-dir` de T1. E pelo pipe com timeout de 4 s, o `read` de um arquivo ainda não extraído responde `processing` com `retry_after` e nunca bloqueia (ponto do Codex, aceito).
- Assino: a síntese + snapshot na raiz de trabalho + `processing`.

### T4 Observações: nem (a) nem (b). Proponho (d).
- **Falha de (b).** Cada observação vira uma edição do arquivo, que passa por proposta, aprovação e uma nova revisão. A pessoa pediu para "adicionar observações", não para mudar o contrato. Em PDF, a anotação reescreve o arquivo. Cortar não cumpre o pedido (cedo ao Codex).
- **Falha de (a).** Uma UI de comentários nova (lista, âncora, autor, exclusão) é a fatia mais cara depois da edição.
- **(d).** As observações vão para uma **Nota ligada ao card de arquivo**, criada no primeiro uso ("Observações: Contrato.pdf"). Cada entrada traz âncora, revisão, trecho citado e autor. `stcore file comment add <card> --anchor page:3 "texto"` valida âncora e trecho contra a revisão corrente (ponto do Codex) e escreve na nota pelo main. A pessoa escreve na nota normalmente ou pelo botão do card. Clicar numa âncora da nota leva o card à página ou célula. Revisão diferente aparece como "de versão anterior". Reusa a nota, a aresta e o `stcore note` que já existem. Comentário nativo do Word continua possível pelo fluxo de T1, quando a pessoa quiser a observação dentro do documento.
- Assino (d) na v1.

### T5 `file show`: sustento, restrito.
- **Falha do corte.** O agente gera `relatorio.docx` no cwd dele. A pessoa de escritório não sabe onde fica esse cwd, e o seletor abre em Documentos. Sem `show`, o resultado novo fica invisível. É o fim do fluxo "pede ao agente, recebe um arquivo".
- Assino: só para arquivo **dentro do cwd do card do agente ou da raiz de trabalho** (fora disso, `file_show_outside`). Uma proposta pendente por agente (a segunda substitui a primeira). Expira com o card do agente. Revalida caminho e tipo no clique e mostra o nome e a pasta legíveis. Sem I/O antes do clique e sem aresta de escrita.

### T6 Escopo e ordem que assino
- F1 fim a fim PDF/TXT: card nativo + tabela na mesma transação do layout, view do main com sessão efêmera própria, revisões por hash desde já, estados reais (trava por abertura exclusiva + sufixo `~$`; só-online por atributo, sem hidratar), abrir no aplicativo / mostrar na pasta / Localizar, seletor; CLI `list/info/read/snapshot` por nome, extrator sob demanda com fila, `processing`, erros JSON.
- F2 Office: DOCX (docx-preview), XLSX (grade, fórmula/cache separados), PPTX texto; drop roteado com `webUtils.getPathForFile` preservando o import de componente. **Spike COM em paralelo**: entra como botão se passar.
- F3 Edição: raiz `--add-dir`, `edit begin/end` por cópia, proposta com prévia, `ReplaceFileW` + checkpoint, Restaurar, Salvar como cópia, primária + `stcore file --help`.
- F4 Pessoa↔agente: "Pedir ao agente" com âncora, observações em nota ligada (T4), `show` restrito (T5).
- Fora: `find`, XLS/CSV se apertar, vez global, histórico de toda mudança externa, comparação lado a lado em dois cards.
