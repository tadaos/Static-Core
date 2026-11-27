# Avaliação independente: Card de Arquivo (ciclo 2), Opus

2026-11-27. Li só `plano-arquivos-consenso.md` e o código. Foco: pessoa de escritório, fidelidade de render, fluxo usuário+agentes, escopo.

## Conferido no código
- Notas: `store.ts:132/146` cria e apaga a nota junto com o layout. A tabela própria da decisão 1 segue um padrão que já existe. Viável.
- Pipe: `pipe.ts:24` derruba o socket em 4 s. A decisão 5 está certa ao responder `processing` com `retry_after`.
- Portal: `portal/views.ts` usa `<webview>` + `will-attach-webview` e força a partição `persist:ws-*`. Dá para reusar o mecanismo com partição não persistente.
- `--add-dir`: só aparece como argumento do usuário (`agent-invocation.ts:35/80/86`). `prepareCodexLaunch` e o launch do Claude não o injetam. Também falta no resume.
- Nenhuma dependência nativa além do `node-pty`: não há koffi nem addon próprio.
- O drop de arquivos já existe no canvas (`Canvas.tsx:21,428-429`, `importDropped`). Hoje ele importa componente.

## Por decisão
1. **Card `file`.** Atende. Falha: a identidade é o caminho, então quando a pessoa renomeia ou move o arquivo no Explorer o card cai em "Não encontrado", e "Localizar…" cria uma associação nova. Aí as observações (decisão 9) e os checkpoints (decisão 7) presos ao caminho antigo ficam órfãos. Correção: "Localizar" migra a associação, a nota e os checkpoints para o caminho novo. AJUSTE.
2. **Isolamento.** Atende. Risco: "view criada pelo main" lida como `WebContentsView` fica acima do DOM. Ela tampa menus, a grade, o maximizar e as linhas de ligação, e não acompanha zoom nem pan. Correção: dizer que é `<webview>` anexado como o Portal, com partição sem `persist:` e handler de scheme próprio. AJUSTE.
3. **Render.** Falhas concretas:
   - (a) PPTX só em texto: a pessoa pede para "mostrar" a apresentação e recebe uma lista. Isso precisa estar dito antes de ela abrir.
   - (b) O docx-preview não pagina como o Word: campos, sumário, numeração e quebras saem diferentes. O rótulo "aproximada" resolve a visualização, mas não a revisão de proposta (ver bloqueador B1).
   - (c) O XLSX gravado pelo agente com `fullCalcOnLoad` (decisão 12) normalmente sai sem valores em cache. A prévia da proposta mostra "Sem valor calculado" em toda fórmula e a pessoa não confere nada. Isso contradiz as decisões 3 e 12.

   Correção: na proposta de XLSX, mostrar a diferença de células, valores literais e fórmulas, não a grade calculada. AJUSTE.
4. **Revisões e OneDrive.** O desenho está certo, mas três peças não existem na pilha:
   - ler o atributo "só online" (`FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS`), que o `fs.stat` do Node não expõe;
   - abrir com compartilhamento 0 para detectar "aberto no Office", que o `fs.open` não faz porque abre com compartilhamento total. O `r+` acusa EBUSY, mas pode disparar sincronização;
   - `ReplaceFileW`, porque o `fs.rename` é `MoveFileEx` e não preserva os atributos e a identidade que o OneDrive usa.

   Ver bloqueador B2.
5. **CLI.** Atende. Falhas:
   - "Nenhum verbo revela o caminho" não é fronteira: o agente roda como o mesmo usuário do Windows e acha `Contrato.pdf` em Downloads sozinho. A ajuda tem de dizer que isso é higiene, não segurança.
   - A paginação de `read` por "parágrafo" em DOCX não tem página estável. A âncora `p:12` muda a cada edição e as observações antigas apontam para o lugar errado. Ancorar com trecho citado mais deslocamento, como já se faz na decisão 9. AJUSTE.
6. **Edição por proposta.** É o núcleo do pedido e o ponto mais fraco na prática:
   - (a) O agente precisa de ferramenta para escrever OOXML. Numa máquina de escritório não há Python, `python-docx` nem `openpyxl`. Sobra o Codex ou o Claude reescrevendo o XML dentro do zip por PowerShell, o que quebra estilos, numeração e relações, ou corrompe o arquivo. O spike da F4 só testa `--add-dir`, não testa se a edição sai íntegra. Correção: o spike da F4 faz ida e volta real (docx com controle de alterações, xlsx com fórmula) numa máquina sem Python e mede a taxa de arquivo que o Word abre sem reparo. AJUSTE de fatia, mas com força de pré-condição.
   - (b) O `propose --work` não diz qual arquivo do diretório vale. Bibliotecas salvam com outro nome (`Contrato_v2.docx`). Correção: vale o arquivo da cópia com o nome original; se ele não mudou e há exatamente um arquivo novo do mesmo tipo, perguntar no card; senão, erro JSON. AJUSTE.
   - (c) Aplicar exige o Word fechado. A pessoa de escritório deixa o Word aberto o dia todo, então o fluxo vira pedir → esperar → fechar o Word → Aplicar → reabrir. É aceitável se o card disser isso antes, e "Salvar como cópia" deve ser a ação padrão (botão primário), não Aplicar. AJUSTE.
   - (d) Ver bloqueador B1.
7. **Checkpoints.** Atende, mas é escopo de v2: 10 por arquivo, quota global, reserva e "Limpar histórico" servem só a Aplicar. Se a v1 tiver só "Salvar como cópia", isso tudo sai. Ver Escopo.
8. **Usuário.** O drop precisa decidir por extensão antes do `importDropped`: hoje `.json` vira componente, e um `.json` de dados da pessoa vira tentativa de importar componente. "Pedir ao agente" está bom. Falta dizer o que a pessoa vê enquanto o agente trabalha (link aceso já existe) e onde a resposta chega: no terminal. Para quem não é programador, a resposta deveria voltar como observação ou proposta no próprio card. AJUSTE.
9. **Observações em nota.** Viável (reusa nota e aresta). Falha: a nota é texto livre e a pessoa pode editar a entrada e quebrar a âncora. Clicar na âncora pede link clicável no markdown da nota, que hoje não existe para esse destino. Correção: âncora como link `stcore-file:` tratado no NoteCard; entrada corrompida vira texto comum, sem erro. AJUSTE. A pessoa de escritório espera comentário do Word. A UI deve dizer que a observação fica no staticCore, não no documento.
10. **`show`.** Bom e corretamente por último.
11. **Segurança.** Limites razoáveis. O tempo de 20 s por job estoura com PDF de 300 páginas no `read` completo, então os 20 s valem por página ou fatia, não por documento. AJUSTE.
12. **Primária.** Precisa dizer ao agente que não tem Python garantido e qual caminho de edição usar (ver 6a). Sem isso, cada agente improvisa.

## Bloqueadores
- **B1. A revisão da proposta não mostra o que importa para decidir Aplicar.** O docx-preview é aproximado, o PPTX é só texto, o XLSX não tem valor calculado e o resumo é do texto extraído. Uma tabela desalinhada, numeração perdida ou slide quebrado passam despercebidos e só aparecem depois de sobrescrever o contrato. Correção barata: "Abrir proposta no aplicativo" (os bytes congelados abertos no Word, Excel ou PowerPoint como cópia temporária só leitura) ao lado de Aplicar, e docx-preview com `renderChanges` ligado e testado, já que a primária manda usar controle de alterações.
- **B2. As primitivas Windows das decisões 4 e 6 não existem na pilha.** São quatro: atributo de nuvem, abertura exclusiva, `ReplaceFileW` e handle validado. O plano escreve como se fossem chamadas disponíveis. A F1 já depende das três primeiras. Correção: decidir antes da F1 o mecanismo, um addon próprio ou koffi empacotado como o `node-pty`. Um helper `pwsh` por chamada custa ~300 ms e não serve para o foco. E provar no app instalado que a sondagem não hidrata.

## Falta / sobra para o público
- **Falta:** a resposta do agente chegar no card e não só no terminal; o caminho de edição sem Python; prévia fiel da proposta (B1); renomear ou mover sem perder histórico.
- **Sobra na v1:** Aplicar com `ReplaceFileW` + checkpoints + Desfazer + quota (decisões 6 e 7), `show` e a seleção manual de codificação no TXT.

## Escopo
São seis fatias que somam visualizador de quatro formatos, sandbox, OneDrive, CLI, edição transacional, histórico e notas: um produto inteiro. A maior parte do valor para o escritório é "o agente lê meu PDF ou DOCX e responde" (F1, F2, F3) e "o agente me entrega uma versão revisada ao lado" (proposta + Salvar como cópia).

Recomendo:
- **v1:** F1 a F3; F4 sem Aplicar, só com Salvar como cópia e Abrir proposta no aplicativo; F5.
- **Depois:** Aplicar no lugar, checkpoints e Desfazer, entrando como F7 só se a cópia ao lado se mostrar insuficiente no aceite.
- **Fatiamento:** a F3 junta três formatos e o drag. Separar XLSX, que tem a grade virtualizada e o SheetJS.

## Veredito
**Não** está pronto para virar plano. B1 e B2 precisam entrar no texto. Com B1 corrigido, B2 decidido e o corte de escopo acima (Aplicar fora da v1), fica pronto. Os demais itens cabem como ressalvas nas fatias.
