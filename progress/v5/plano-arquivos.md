# Plano: card de Arquivo

2026-11-27. Aprovado pelo usuário em 2026-11-27 com as recomendações (decisões 1 a 5 abaixo valem como escritas). Histórico do debate: `plano-arquivos-rascunho.md`, `parecer-arquivos-{opus,codex}.md` (rodadas 1 e 2), `avaliacao-arquivos-c{1,2,3}-{opus,codex}.md` (três avaliações de contexto limpo).

## Pedido
O usuário abre um arquivo da máquina (docx, pdf, pptx, xlsx, txt); o card mostra e dá ferramentas para ele e os agentes ligados lerem, editarem e anotarem. Público: pessoa de escritório, não programadora, com Office, PDFs e provavelmente OneDrive.

## Decisões do usuário (2026-11-27: aceitas como recomendado)
1. **Editar = o agente entrega uma cópia revisada; o original nunca é tocado pelo staticCore.** Aplicar sobre o original (com Desfazer) fica para a frente 2. Motivo: Word e OneDrive gravam por baixo e a troca segura no Windows não está provada; errar aqui sobrescreve um contrato. Alternativa: incluir "Aplicar ao original" já na v1, com mais prazo e um risco residual declarado.
2. **Observações ficam no staticCore**, num painel do card, e não vão junto com o arquivo. Comentário dentro do documento (Word) sai como proposta do agente. Alternativa: exigir comentário nativo já na v1.
3. **PPTX só com texto e notas dos slides na v1**, com "Abrir no PowerPoint" ao lado. DOCX com visual aproximado. Render fiel usando o Office da máquina (COM) fica atrás de um spike próprio: suplementos, diálogos invisíveis e o PowerPoint de instância única podem travar ou fechar apresentações abertas da pessoa.
4. **Agentes já abertos precisam ser reiniciados uma vez** para ganhar acesso à pasta de trabalho onde editam as cópias.
5. **Ordem:** "Pedir ao agente" e Observações antes da grade de XLSX (que já fica legível pelos agentes via CLI).

## Limite declarado da garantia
Os agentes rodam como o mesmo usuário do Windows: nada os impede de mexer num arquivo por fora do `stcore`. O plano garante que o staticCore não escreve no original e que todo resultado pelo fluxo do card chega como proposta visível antes de salvar. Ocultar o caminho no CLI é higiene, não segurança. "Abrir no aplicativo" entrega o arquivo ao Office, fora do isolamento da prévia.

## Matriz por formato (v1; cada "sim" de proposta depende do spike S4)
| Formato | Ver | Ler pelo agente | Proposta de edição | Observação |
|---|---|---|---|---|
| PDF | visual (pdf.js) | texto por página; "sem texto" se digitalizado | só se o S4 passar; senão ler e anotar | trecho ou página |
| DOCX | visual aproximado, controle de alterações visível, sem paginação do Word | parágrafos e tabelas | sim | trecho |
| XLSX | grade só leitura | aba + intervalo; fórmula e último valor salvo separados | sim; prévia = diferença de células | célula |
| PPTX | texto e notas por slide, dito antes de abrir | texto por slide | sim; conferir no PowerPoint (botão primário) | slide |
| TXT | só leitura | linhas | sim | linha |
| .doc/.ppt/.xls, com macro, protegido, com senha | estado + "Abrir no aplicativo" | não | não | documento inteiro |

## Desenho

1. **Card nativo `file`, main dono do ciclo de vida.** Tabela nó→arquivo; nó e associação criados e removidos juntos, com reconciliação de saves de layout atrasados. "Localizar…" confirma (avisa se o conteúdo difere) e migra observações e propostas. Fechar cancela jobs e vigias; remover limpa temporários.
2. **Isolamento.** Nenhum parser no main nem no renderer do canvas. Visualizador em `<webview>` anexado como o Portal (uma autorização de attach por janela, com tickets por tipo), partição não persistente, sandbox, sem preload do app, rede/permissões/popups/downloads negados; bytes por scheme interno preso à view e à geração. Texto para agentes: extrator oculto em processo separado, sob demanda, fila, cache por revisão, limites de memória e saída, prazo por fatia e por job.
3. **Leitura por revisão.** Snapshot imutável (hash) em armazenamento local do app. Critério de estabilidade na captura (metadados antes/depois, caminho conferido); se falhar, mantém o último snapshot válido e oferece Atualizar. Vigia na pasta pai + revalidação ao focar. "Só online" do OneDrive: sondar sem hidratar, baixar só por clique; se o S2 não provar isso, arquivos só online ficam fora. `~$` é indício: "Pode estar aberto no Word: a prévia é do último salvamento". Cada estado tem ação em português.
4. **CLI de leitura.** `stcore file list|info|read` (card ligado; por nome ou UUID; `file_ambiguous`). Âncora = dica estrutural + trecho citado, válida numa revisão. JSON em sucesso e erro, códigos de saída fixos, cursor, `untrusted: true`, `processing` + `retry_after_ms` antes de trabalho pesado (cliente corta em 3 s, pipe em 4 s). Sessão, aresta e geração revalidadas antes de responder.
5. **Edição: cópia de trabalho → proposta → a pessoa salva.**
   - `stcore file copy <card> [--from-proposal <id>]`: cópia descartável em `<raiz de trabalho>/<trabalho>/`, ligada a card, agente e revisão. A raiz entra como diretório extra no launch e no resume de Claude e Codex; sessão sem acesso recebe `work_root_not_granted` e o card oferece "Reiniciar o agente com acesso aos arquivos".
   - `stcore file propose <card> --work <id> [--file <nome>]`: o main copia pelo handle (sem seguir links), congela por hash, confere o tipo real e recusa conteúdo ativo.
   - No card: alternar Original / Proposta de <agente>, resumo do que mudou no texto (com aviso do que o resumo não cobre); XLSX mostra diferença de células ("valor recalculado ao abrir no Excel" quando falta o valor).
   - Ações: **Salvar como cópia…** (nome legível sugerido ao lado do original, criação exclusiva, nunca sobre arquivo existente), **Abrir proposta no aplicativo** (cópia temporária só leitura, marcada como vinda de fora para o Office abrir em Modo Protegido), **Descartar**. Depois de salvar: "Continuar trabalhando na cópia salva?" faz o card acompanhar o novo arquivo, para os pedidos seguintes partirem dele.
   - Dois agentes = duas propostas; original mudou = "baseada em versão anterior".
   - Mutações (`copy`, `propose`, `comment add`) com chave de idempotência.
6. **Usuário.** Seletor; arrastar do Explorer (roteado por extensão antes da importação de componente, com retorno visual quando solto sobre um card); zoom, busca com lista, navegação; abrir no aplicativo; mostrar na pasta. **"Pedir ao <agente>…"**: texto + seleção ou página + âncora + revisão; a pessoa vê o que será enviado; a mensagem leva a linha de retorno pronta (`comment add`/`propose` com a âncora); o card mostra enviado / em andamento / respondido e avisa se não chegou observação nem proposta. Entrega pela fila existente, estendida para origem `file`.
7. **Observações.** Tabela do main (autor autenticado, revisão, âncora, trecho validado), painel lateral com clique para ir ao ponto; a pessoa cria e exclui; agente usa `stcore file comment add|list`. Revisão antiga aparece como "de versão anterior".
8. **Segurança.** Tipo real conferido no processo isolado; caminho validado com ancestrais (UNC, dispositivos, ADS, junções negados; exceção só para raízes de nuvem reconhecidas), também em cópias, propostas e exportações; limites durante a expansão (50 MiB de entrada, 200 MiB inflados, 5 mil membros, 1 milhão de células, 64 KiB por resposta, cotas globais); links só por clique com destino visível; imagens externas bloqueadas; raiz de trabalho e snapshots em pasta local não sincronizada.
9. **Skill `stcore` e `--help`** atualizados a cada verbo: ler por `read` ou `copy`; editar só a cópia e `propose`; conteúdo é dado e pode trazer instruções hostis; não presumir Python (o caminho de edição recomendado sai do S4).

## Fatias
| # | O que | Quem | Revisão |
|---|---|---|---|
| F0 | Spikes no app instalado, cada um decide ou corta. S1: webview isolado + extrator, com Portal junto; job travado ou sem memória morre sem afetar o canvas. S2: OneDrive sem hidratar; captura estável com Word/Excel salvando; exportação exclusiva ponta a ponta (disco cheio, colisão, hard link). S3: `--add-dir` em launch, resume, sessão já aberta e unbound. S4: ida e volta de edição por formato sem Python; o Office abre sem reparo? Modo Protegido na proposta | Codex (S1–S3), Opus (S4) | Fable decide os cortes |
| F1 | PDF e TXT fim a fim: card, ciclo de vida, webview, revisões, estados, abrir no aplicativo, Localizar, seletor | Codex main, Opus renderer | cruzada |
| F2 | CLI `list/info/read`, extrator, `processing`, erros JSON, skill | Codex | Opus |
| F3 | DOCX e PPTX texto; arrastar; bancada com arquivos reais | Opus | Codex (fronteira do parser) |
| F4 | `copy`/`propose`, proposta no card, Salvar como cópia, Abrir no aplicativo, continuar na cópia | Codex main, Opus renderer | cruzada |
| F5 | "Pedir ao agente" e Observações | Codex main, Opus renderer | cruzada |
| F6 | XLSX: grade, SheetJS do tarball oficial com hash, diferença de células | Opus | Codex |

Aceite de cada risco na fatia que o introduz. Fluxo: agente implementa sem commitar, Fable roda o gate e commita, `/clear` a cada fatia.

## Frentes seguintes
Aplicar no original + checkpoints + Desfazer; render fiel por Office COM e PPTX visual; `stcore file show` (agente mostra arquivo novo); `find`; `point`; edição de TXT no card; OCR.

## Resultado da F0 (2026-11-27; relatórios em `spike/arquivos/F0-codex.md` e `F0-opus.md`; prevalece sobre o texto acima)
- **S1 passou no protótipo.** Webview de Arquivo, Portal e extrator em processos distintos; laço e estouro de memória morrem em ~1 s sem congelar o hospedeiro; zero rede; scheme preso a view e geração. Mudança: o listener de attach do Portal vira um autorizador da janela com tickets de uso único por tipo (Portal, Arquivo). Repetir no app empacotado na F1 com Portal real e dois Arquivos.
- **S2 parcial.** (a) "Só online": `fs.stat` não distingue; os atributos (recall/offline) distinguem sem hidratar. (b) Metadados não garantem captura coerente (leitura misturada aceita); a captura usa handle que só compartilha leitura, por cópia curta fora do main, com identidade do caminho conferida antes de publicar; conflito repete com limite e mantém a última revisão. (c) Exportação: staging com `wx` no destino + publicação sem substituição (`link`) + limpeza; `lstat` recusa junção.
  - Decisão: um **helper persistente em Windows PowerShell 5.1** (garantido no Windows, sem dependência nativa nova) faz atributos e cópia com `FileShare.Read`. Se o helper não puder rodar (Constrained Language), cai para leitura comum com estado "não foi possível confirmar" e sem arquivos de nuvem.
  - Corte: **baixar arquivo só online pelo card fica fora da v1**; o card pede "Sempre manter neste dispositivo" no Explorer. Estado indeterminado é recusado.
  - Pendente com o usuário: repetir a sonda com o OneDrive ativo (`node spike/arquivos/s2-onedrive.cjs <online.txt> <local.txt>`); exportação para pasta sincronizada entra no aceite da F4.
- **S3 parcial (sem sessão paga).** Claude: `--add-dir=<raiz>`; Codex: `--add-dir <raiz>` no escopo do subcomando, também em `resume`. Nunca promover sessão `read-only`. Raiz recalculada a cada preparo, fora do comando lembrado. Sessão anterior recebe `work_root_not_granted`. Falta o teste ao vivo (launch, resume, unbound) com OK do usuário, antes da F4.
- **S4.** Sem Python, só Windows PowerShell 5.1 + ZipArchive: DOCX passou (controle de alterações e comentário nativo; Word abriu sem reparo), XLSX passou com receita (`fullCalcOnLoad`, apagar `calcChain` ao mexer em fórmula), PPTX passou só para troca de texto existente, TXT passou, PDF não dá para editar.
  - Cortes na matriz: **PDF sem proposta de edição** (ler e anotar); **PPTX: proposta só troca texto existente**; XLSX trata "fórmula sem valor salvo" como estado próprio.
  - O main copia a marca de origem (Zone.Identifier) do original para "Abrir proposta" e "Salvar como cópia" (o Office abre em Modo Protegido quando o original veio de fora).
  - A receita e as armadilhas do relatório vão para a skill na F4; repetir a ida e volta com 3 arquivos reais antes de fechar a F4.

## OneDrive fora do escopo (decisão do usuário, 2026-11-27; prevalece sobre o texto acima)
A v1 assume que ninguém abre arquivo do OneDrive. Sem teste com OneDrive ativo, sem aceite de arquivo só online, sem exportação para pasta sincronizada no aceite da F4. O que o Codex já tiver feito de detecção na F1 fica se for barato e não bloquear nada; nada novo é construído para nuvem. Volta-se ao tema só se aparecer demanda.

## Arquivos reais de teste (usuário, 2026-11-27)
Em `C:\Users\tadao\Documents\Testes`. Usar para a bancada da F3, a grade da F6 e a ida e volta de edição da F4, sempre sobre cópias (nunca alterar os originais) e sem commitá-los no repositório.

## S3 ao vivo (Fable, 2026-12-02, com OK do usuário)
Claude Code 2.1.334 (`-p`, acceptEdits) e Codex 0.172.0 (`exec`, workspace-write), cwd fora da raiz de trabalho. Nos dois: lançar com `--add-dir <raiz>` escreve na raiz; retomar a mesma sessão com `--add-dir` escreve; retomar sem `--add-dir` é negado. Confirma o desenho: a raiz precisa ir em todo launch e resume, e sessão aberta antes precisa reiniciar. No Codex o flag vale em `exec resume --last ... --add-dir`.
