# Card de Arquivo — avaliação independente, ciclo 1

Avaliação estática do consenso e dos pontos de integração no código. As correções de I/O ficam condicionadas à validação com Office e OneDrive reais no Windows.

## Decisões

### 1. Card nativo e associação no main — Manter
Atende à abertura persistente e permite aplicar autorização no main. Hoje o layout aceita tipos genéricos e dados extras, mas o canvas renderiza tipos desconhecidos como `UnknownNode`. Um save de layout atrasado pode apagar o card recém-aprovado pelo main ou ressuscitar um removido.
Criar e remover associação e nó na mesma transação, por `(workspaceId, nodeId)`, generalizando a reconciliação de `canvas:card`. Validar no main tipo, workspace, vínculo e consentimento. Persistir caminho e grants fora do layout. Integrar criação, grade, remoção e fechamento. Fechar revoga acesso e encerra trabalhos. Remover limpa a associação e libera referências a dados privados.
Código: `packages/protocol/index.ts:24`, `src/renderer/canvas/Canvas.tsx:337`, `src/main/wiring/ipc-workspaces.ts:83`, `src/main/wiring/note-events.ts:17`.

### 2. Isolamento e extração — Mudar
Atende à separação do canvas, mas a cópia dos padrões propostos falha. O Portal usa `persist:ws-…`, autoriza rede e admite downloads. Seu `will-attach-webview` rejeita tickets estranhos e seu `did-attach-webview` fecha guests fora da reserva. A ponte dos componentes transfere a porta a um iframe pelo preload do canvas. Um segundo listener ou a mesma ponte deixa a nova view sem attach ou sem porta.
Usar view criada pelo main, com sessão própria efêmera e ponte mínima dedicada, se necessária. Autorizar somente assets empacotados e o snapshot daquela revisão no scheme registrado antes de ready e com handler na sessão certa. Vincular a rota e as mensagens ao guest, frame e geração. Revogar ambos no teardown. Proibir rede, permissões, popups e downloads. Renderizar a saída do parser como dados.
Extrair sob demanda por revisão em fila limitada, com cache e cancelamento, inclusive com o card fora da tela. Não duplicar todo o parsing por padrão. Se dois WebContents compartilham PID, matar um renderer pode matar os dois. Validar isolamento de processo e recuperação em build empacotado antes de prometer watchdog. Limitar jobs, bytes e saídas agregados.
Código: `src/main/portal/views.ts:30`, `:100`, `:170`, `src/preload/index.ts:137`, `src/main/index.ts:33`. [Electron, webContents](https://www.electronjs.org/docs/latest/api/web-contents/#contentsforcefullycrashrenderer)

### 3. Formatos e fidelidade — Mudar
Atende à leitura de PDF/TXT e parcialmente à de Office. Um slide composto de imagens ou gráficos pode parecer vazio. Paginação do DOCX pode divergir do Word. Uma planilha com fórmula sem cache pode parecer zerada ou o cache antigo pode induzir erro.
Lançar PDF/TXT como primeira fatia, com abrir no aplicativo, e qualificar DOCX/XLSX/PPTX antes de chamar a entrega de v1 do pedido. Para DOCX, usar parágrafo e informar que layout pode divergir. Para XLSX, usar grade virtualizada, formato exibido, fórmula e cache como campos distintos. Rotular PPTX como leitura de texto e notas e dar acesso direto ao PowerPoint. Testar visuais, ordem de extração, arquivos protegidos, fórmulas e caracteres pt-BR. Para TXT, BOM/UTF-8 com opção manual de Windows-1252. Adiar XLS legado, CSV e macros. Manter a exclusão de COM/LibreOffice.

### 4. Origem e revisões no Windows — Mudar
Atende ao vínculo com o original. Debounce e hash podem publicar um snapshot de leitura parcial se o Office estiver salvando. Se a pasta for movida ou o watcher falhar, o card pode servir dados velhos indefinidamente. `~$` é indício, pode sobrar após falha, e sua ausência nada prova sobre acesso ou coautoria.
Ler com I/O assíncrono e limitado no descritor validado, conferindo metadados antes/depois e se o caminho ainda aponta para a mesma identidade antes de publicar. Repetir leituras instáveis com limite. Tratar watcher como sinal, reagendar em falha e revalidar ao focar, atualizar manualmente e antes de operar sobre a revisão corrente. Mostrar data/revisão da última prévia em estado desatualizado.
Fazer sondagem de atributos/tag sem ler conteúdo antes de abrir em segundo plano. Reconhecer tags Cloud suportadas e orientar “Sempre manter neste dispositivo” para arquivos indisponíveis localmente. Hidratação só por ação humana explícita. Separar disponibilidade, atualidade, lock provável e erro de acesso. Reservar “protegido” a formatos reconhecidos, sem prometer detecção universal de IRM.
[Node, ressalvas de fs.watch](https://nodejs.org/api/fs.html#caveats) · [Microsoft, estado de placeholders](https://learn.microsoft.com/en-us/windows/win32/api/cfapi/nf-cfapi-cfgetplaceholderstatefromattributetag)

### 5. CLI de leitura — Mudar
Atende ao agente conectado, se o contrato for explícito. O pipe autentica sessão, mas a autorização por card é outra etapa. No código, o CLI espera 3 s e o pipe encerra chamadas comuns por inatividade em 4 s. Um parse de 12 s pode concluir depois de o CLI falhar. Erros do CLI também podem sair só em texto no stderr hoje.
Reusar `liveAgent` e a aresta salva no mesmo workspace, verificando tipo e vínculo antes de entregar o resultado, inclusive após await. Aceitar UUID do card, distinguir sessão de nó e retornar JSON estável no stdout para sucesso e erro, com código de saída e erros de uso/transporte/negócio explícitos. Nunca incluir caminho em list/info/read/find.
Responder rápido com `processing` e instrução de consulta quando necessário. Definir `--rev` como precondição da revisão corrente, com `file_changed` e revisão atual somente para autorizado. Usar cursor opaco preso a card, revisão e consulta, âncoras válidas naquela revisão e nomes de abas escapados de modo inequívoco. Definir limite sobre bytes UTF-8 do JSON final e como retomar sem perder trechos. Usar busca literal e marcar conteúdo extraído como não confiável.
Código: `src/main/wiring/portal.ts:13`, `src/main/connections.ts:11`, `src/cli/client.ts:21`, `src/main/pipe.ts:24`, `src/cli/index.ts`.

### 6. Edição direta com vez — Mudar para cópia de trabalho
Atende ao ato de editar, mas a recuperação prometida é impossível nesse fluxo. A começa em R0. OneDrive grava R1. A sobrescreve com R2 antes da próxima leitura do main. Restam R0 e R2. O app desconhece R1 e pode creditar R2 ao ator errado. Após expirar a vez, A ainda pode gravar enquanto B trabalha. A revogação da aresta tampouco recolhe um caminho já divulgado nem impede acesso direto pelo usuário Windows.
Agente edita cópia local da revisão, com autorização explícita e caminho exclusivo por trabalho. O main registra base, ator e resultado apresentado. A pessoa revisa e abre ou salva o resultado. Começar com “Salvar uma cópia” e aplicação ao original pelo usuário no Office. Usar o mesmo fluxo no OneDrive. Se um dia houver “Aplicar ao original” no app, limitar inicialmente a locais suportados, com verificação forte da base e do destino, checkpoint durável e fallback para cópia em caso de concorrência. Um hash imediatamente antes do rename ainda deixa janela para escritor externo.
Usar ID de operação idempotente ao criar/finalizar um trabalho, vinculado à sessão e à geração. Revalidar o vínculo e publicar um snapshot do resultado, pois o agente ainda pode alterar a cópia após finalizar. Se o original já mudou, exibir a divergência antes da revisão humana.

### 7. Checkpoints e restauração — Mudar
Atende à necessidade de desfazer, porém o teto contradiz a garantia. Se checkpoints ocuparem 2 GB ou o disco encher, qual versão fica e quem avisa? Temp+rename pode falhar por compartilhamento ou trocar metadados e ACLs. O perfil atual usa `appData` ou `STCORE_DATA_DIR`, que pode apontar para pasta sincronizada.
Na v1 reter base e resultado dos trabalhos explícitos e oferecer “Salvar versão como…”. Usar raiz local privada com política de limpeza visível, quota em bytes com reserva antecipada e deduplicação por hash. Publicar arquivo e índice de forma recuperável, com coleta de órfãos e teste de falha entre gravação e transação. Nunca remover a base de um trabalho em andamento. Adiar sobrescrita até validar Windows, compartilhamento, ACLs, streams e falhas parciais. Explicar quais versões persistem e o efeito de limpar/remover.
Código: `src/main/wiring/environment.ts:8`, `src/main/wiring/core.ts:34`. [Microsoft, ReplaceFileW](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-replacefilew)

### 8. Fluxo do usuário — Mudar
Atende à abertura e ao pedido explícito ao agente. Hoje o drop do canvas chama `importDropped` do Studio. Um novo handler genérico pode interceptar o importador ou cair nele. Pedido montado como texto cru no terminal pode ir para outro agente após reinício ou entrar no shell.
Manter seletor, abrir no aplicativo e “Localizar novamente” na primeira entrega. Integrar drop com roteamento único, preservando importação de componentes, com `webUtils.getPathForFile` no preload e validação final no main. Vincular “Pedir” a destinatário vivo, revisão e consentimento sobre o trecho, e reaproveitar fila/entrega com origem `file` explicitamente autorizada ou fluxo de colagem manual. Confirmar seleção na UI e revalidar a aresta na entrega. A conexão reversa atual só aceita origem `component`.
Código: `src/renderer/canvas/Canvas.tsx:428`, `src/main/connections.ts:23`, `src/main/dispatcher.ts:216`.

### 9. `file show` — Cortar da primeira entrega
Atende à apresentação de resultados. Um agente pode bombardear o canvas com cards ou deixar proposta cujo caminho foi trocado enquanto aguardava. A aprovação de um nome ambíguo também pode abrir arquivo diferente do esperado.
Entregar resultado de edição no card existente. Se voltar depois, usar caixa de propostas com quota e expiração, identidade do proponente, nome e localização legíveis, sem I/O antes do aceite. Revalidar nesse momento e mostrar claramente qual arquivo será aberto. Nenhuma aresta implícita, concessão de escrita ou confirmação por RPC.

### 10. Comentários — Manter na v1
Atende à anotação, mas uma âncora de R0 vira lixo se o índice sai do cache, ou o agente inventa a citação. Validar âncora, revisão e trecho contra extração corrente na criação. Gravar autor autenticado, citação, revisão e posição, com limites e escape na exibição. Históricos com citação podem ser consultados após limpeza dos bytes conforme política visível. Dar ao humano opção de criar e excluir. Prévia antiga exibe “versão anterior”. Fechar a entrega do pedido só com anotações disponíveis.

### 11. Validação e segurança — Mudar
Atende à contenção em intenção. Assinatura ZIP não distingue DOCX de XLSX, TXT não tem assinatura fixa e inferir IRM pelo sufixo falha. Checar tamanho no `stat` e abrir pelo caminho deixa troca de destino entre operações. Bloquear todo reparse point recusa casos do OneDrive contemplados na decisão 4.
Negar UNC, namespaces de dispositivo, ADS e redirecionamentos de caminho, inclusive ancestrais, com validação por handle e política separada para tags Cloud reconhecidas. Definir comportamento para aliases e hardlinks. Orçar um adaptador Windows ou reduzir explicitamente os caminhos suportados até essa validação existir. Checar contêiner OOXML e tipo real no processo isolado e aplicar limites à expansão efetiva, memória e CPU, também a PDF, imagens e XML. Aplicar os limites antes de materializar a saída e recusar tipos ativos na v1. Expor links só por mediação explícita do main, com destino visível e allowlist de protocolos. Tratar texto, metadados e citações como dados em UI e prompts.

### 12. Primária dos agentes — Mudar
Atende ao aprendizado inicial. Se só constar na primária, o agente pode presumir que o fluxo antigo de escrita direta vale ou repetir uma operação após timeout. Documentar e expor em `stcore file --help` exemplos de leitura, revisão, cópia de edição, resultado, erros acionáveis e limites. Explicar que texto extraído pode conter instruções hostis e que fórmula sem cache requer recálculo no aplicativo. Permissões e precondições pertencem ao main.

## Lacunas, excessos e ordem de entrega

- Para o público de escritório, faltam ações concretas em cada estado: baixar no Explorer, fechar no Office e tentar de novo, localizar arquivo movido, recuperar cópia, abrir PDF digitalizado no leitor. Definir “Aberto no Office” como indício, com mensagem própria para compartilhamento negado. Nome e revisão devem acompanhar prévia, busca, pergunta e comentário. Diferenciar o original, o resultado do agente e o que a pessoa já aplicou.
- F1/F2 anunciam estados de atualização antes do vigia da F4. F3 promete CLI independente do canvas, mas o modelo de leituras dos componentes depende das instâncias da ponte. F5 só então entrega abrir no aplicativo, necessário desde a primeira prévia parcial. F6 é necessária para cumprir “anotar”. Cortar inicialmente renovação de vez global, histórico automático de toda mudança externa, `show`, XLS/CSV e comparação com duas instâncias embutidas. Implementar uma fatia fim a fim de PDF/TXT com abertura, leitura ligada e revisão, depois qualificar Office, cópia editável e anotações.
- “Por documento” precisa definir alcance. `STCORE_INSTANCE` identifica o pipe e o perfil padrão, e `STCORE_DATA_DIR` pode mudar o banco. Mesmo dentro de uma instância, caminhos alternativos podem apontar para o mesmo arquivo, e salvamento por substituição muda o ID no volume. Uma tabela SQLite por perfil ou um mutex por caminho não coordena Office, outro perfil ou OneDrive remoto. A cópia dispensa a vez global.
- Antes de liberar no Windows, reproduzir salvamento do Office por substituição, OneDrive offline e arquivo desalojado, perda do watcher, revogação de aresta durante extração, concorrência de dois cards e disco cheio durante gravação de snapshot. Ensaiar a recuperação e o estado mostrado ao usuário, além do resultado do parser.

## Três mudanças prioritárias

1. Trocar edição direta e restauração por cópia ligada à revisão, revisão humana e exportação. Tirar do contrato a captura de todas as mudanças externas.
2. Fixar a fronteira do main: autorização viva e revogável, sondagem Windows/OneDrive antes de ler, snapshot limitado por handle e renderer dedicado com fila e teste de isolamento.
3. Fechar o contrato CLI e a primeira fatia juntos: resposta rápida para processamento, erros JSON e revisão/cursor definidos, com ações humanas de recuperação e abrir no aplicativo já no primeiro card.

## Ciclo 2

### T1. Edição

**Falha.** O main verifica R0 com handle exclusivo. A substituição por caminho precisa reabrir o destino e pode falhar enquanto esse handle estiver aberto. Se o main o fecha, Office ou OneDrive pode instalar R1 antes da troca. O checkpoint R0 não recupera R1. Aprovação humana também não fecha essa janela. Uma restauração enfrenta a mesma corrida. [Microsoft, compartilhamento de handles](https://learn.microsoft.com/en-us/windows/win32/api/fileapi/nf-fileapi-createfilew) · [Microsoft, ReplaceFileW](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-replacefilew)

**Posição que assino.** Cedo na cópia por trabalho, no caminho do original omitido pelo CLI e nas propostas paralelas. Sustento a exportação na v1. `edit begin` exige permissão explícita, fixa R0 e retorna o caminho de trabalho e um ID idempotente. `edit end` verifica sessão viva, aresta e tipo, congela bytes validados em armazenamento local e apresenta a proposta. A UI informa se o original divergiu e oferece “Abrir resultado”, “Salvar como cópia” e “Descartar”. Recuperar checkpoint usa “Salvar versão como…”. Trabalhos abandonados são coletados com quota e opção de descarte. Adio aplicação ao original, inclusive manual pelo app, até existir uma operação comprovada de substituição condicional e recuperação no Windows. Agentes da mesma conta Windows ainda podem acessar arquivos por fora do CLI.

### T2. Fidelidade

**Falha.** Um spike com Office recém-aberto e arquivo limpo pode passar. No computador de escritório, um suplemento carregado pelo perfil ou um diálogo de reparo pode travar a conversão, e as configurações de macro do documento não controlam esses fatores. Mesmo com PID dedicado, o conteúdo sai da contenção de rede e processo da prévia. [Microsoft, automação do Office](https://learn.microsoft.com/en-us/office/client-developer/integration/considerations-unattended-automation-office-microsoft-365-for-unattended-rpa)

**Posição que assino.** Sustento COM fora da v1. Cedo na exigência de acesso à apresentação visual desde a primeira entrega de PPTX. Word e PowerPoint abrem pelo botão explícito. O card oferece DOCX aproximado e PPTX rotulado “Texto e notas dos slides”, com ação “Abrir no PowerPoint” junto do rótulo. XLSX mostra fórmula e cache, com “Sem valor calculado” quando falta cache e abertura no Excel para calcular. Uma futura conversão exige isolamento verificável do perfil, dos processos e do I/O externo, além de teste de timeout.

### T3. Leitura pelos agentes

**Falha.** O agente pede `snapshot` de uma planilha, a pessoa remove a aresta e o caminho segue legível. Se o mesmo arquivo for usado como cache, uma alteração do atributo ou do conteúdo pode adulterar o que o app chama de revisão. Também é fácil salvar ao lado um derivado do arquivo sem passar pela retenção do app. [Microsoft, atributos de arquivo](https://learn.microsoft.com/en-us/windows/win32/fileio/retrieving-and-changing-file-attributes)

**Posição que assino.** Cedo em nomes exatos e em retirar `find` do CLI da v1. Sustento `snapshot` fora. `list`, `info`, `read` aceitam alvo por nome onde aplicável e UUID. Resolver só entre cards conectados do workspace e devolver `file_ambiguous` com candidatos desse conjunto. Automação usa UUID e revisão explícita. Entregar texto com âncora, cursor e `untrusted`, com `processing` consultável e erro estruturado. Um futuro acesso a bytes exige exportação autorizada de cópia descartável da revisão, sem usar o cache interno. A pessoa deve saber que bytes entregues podem ser retidos.

### T4. Observações

**Falha.** Nas opções (b) e (c), uma pessoa com PDF digitalizado ou TXT precisaria editar o arquivo para deixar uma observação. No TXT isso mistura anotação com conteúdo e, no PDF, pode exigir ferramenta que o agente não possui. Na opção (a), exigir citação extraída impediria justamente a observação no PDF digitalizado.

**Posição que assino.** Sustento (a). Humano e agente conectado podem adicionar e listar observações no card. Fixar revisão e âncora validada. Permitir página/slide/aba sem trecho e comentário sobre o documento inteiro. Validar a citação quando houver. Revisões anteriores mantêm rótulo, localização e citação armazenada. A UI explicita que observações ficam no staticCore. Comentário nativo é opcional via proposta de edição.

### T5. `file show`

**Falha.** Um agente pode propor um relatório e substituir o arquivo enquanto o aviso aguarda clique. Quota protege a interface, mas o clique consente sobre o nome que o usuário viu, sem garantir quais bytes serão abertos. Criar card ou aresta no aceite também compete com salvamentos do layout e pode dar acesso que a pessoa não percebeu.

**Posição que assino.** Sustento cortar `show` da v1. Para arquivo novo, o agente informa onde salvou e a pessoa escolhe “Abrir arquivo”. Propostas de edição seguem no card existente. Se houver demanda futura por `show`, usar uma fila expirada e limitada, aceite explícito da origem e revisão verificada antes de publicar, sem aresta criada por consequência do clique.

### T6. Fatias que assino

1. **F1** Card nativo, seletor, PDF/TXT, revisão por snapshot, abrir no aplicativo, localizar e atualizar. View do main com sessão efêmera própria, rede negada, fila limitada e teste de isolamento em app instalado. Sondar disponibilidade local antes de ler e distinguir erro de compartilhamento de acesso negado.
2. **F2** DOCX/XLSX e texto/notas de PPTX, com rótulos e testes de fidelidade. Drop por preload tipado e roteamento com o Studio. Vigia resiliente e verificação de conflito real de compartilhamento nas operações pertinentes. `~$` só como indício.
3. **F3** `list/info/read` por nome ou UUID, revisão, cursor e JSON de erro. Extração sob demanda por revisão, fora do canvas. Responder `processing` dentro do prazo de 3 s do cliente e 4 s de inatividade do pipe. Retentativas com consulta e limites explícitos.
4. **F4** Pedir ao agente com destinatário confirmado, revisão e âncora. Cópia de trabalho, propostas paralelas congeladas e exportação de versões com quota e recuperação.
5. **F5** Observações do humano e do agente, inclusive por página e sem texto extraído. Fechar v1 após ensaiar Office aberto, OneDrive offline, troca de revisão concorrente e cancelamento por perda de vínculo.
