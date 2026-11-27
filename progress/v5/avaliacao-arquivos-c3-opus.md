# Avaliação independente: Card de Arquivo (ciclo 3), Opus

2026-11-27. Li só `plano-arquivos-consenso.md` e o código (launch, agent-invocation, Canvas drop, Portal webview, fila).
Foco: pessoa de escritório, fidelidade de render, fluxo usuário+agentes, tamanho.

## 1. Bloqueadores

**B1. Edição em sequência perde o trabalho anterior.** Cenário: a pessoa pede "corrija a ortografia", recebe a proposta,
clica Salvar como cópia ("Relatório (Claude).docx"); depois pede "agora encurte a introdução". O card continua preso ao
original, então `copy` parte da revisão original e a segunda proposta não tem a ortografia corrigida. Salvar de novo gera
uma terceira cópia que contradiz a segunda. Para quem não é programador, isso parece o agente "desfazendo" o pedido.
Correção (dentro da F5): depois de Salvar como cópia, perguntar "Continuar trabalhando na cópia salva?". Se sim, o card
passa a acompanhar o novo arquivo pelo mesmo caminho do Localizar (migra observações e propostas, nova revisão base).
Alternativa mínima: `copy --from-proposal <id>`, e "baseada em versão anterior" passa a comparar com a proposta de origem.

**B2. A edição pelo agente depende de `--add-dir`, e o launch hoje proíbe esse flag.** `claude-launch.test.ts:28` afirma
que o launch não leva `--add-dir`. O plano é injetar a raiz de trabalho "no launch e no resume", mas sessões unbound
(comando digitado pela pessoa, L4.4) e terminais já abertos antes do card ficam sem a raiz. O `copy` funciona, mas o agente
esbarra num pedido de permissão ou numa recusa do sandbox do Codex, e a pessoa vê um diálogo técnico no terminal.
Correção: o S3 precisa cobrir também a sessão já aberta e a unbound. O `copy` responde `work_root_not_granted`, com uma
ação humana ("Reiniciar o agente com acesso aos arquivos"), em vez de deixar o agente tentar e falhar. Registrar a quebra
da invariante do teste como decisão explícita.

## 2. Ajustes (um por linha)
1. DOCX "visual aproximado" não tem páginas. A pessoa diz "na página 3" e a âncora é por parágrafo. Mostrar o número do parágrafo/seção e avisar que a paginação é a do Word.
2. A proposta de PDF ("o agente gera outro PDF") não está no S4. Numa máquina sem Python ela é a mais difícil: incluir no S4 ou cortar da v1 (PDF = ler e anotar).
3. XLSX gerado pelo agente costuma vir sem valores em cache. A diferença mostra a fórmula com o valor vazio: marcar "valor recalculado ao abrir no Excel" em vez de mostrar uma célula em branco.
4. "O agente responde no terminal": a pessoa de escritório não olha o terminal. O card precisa mostrar o pedido como "enviado / em andamento / respondido" (o estado da fila já existe) e avisar quando não chegou observação nem proposta.
5. Registrar a resposta como observação depende de o agente obedecer à skill. Incluir no texto enviado pelo "Pedir ao…" a linha de retorno (`stcore file comment add …`/`propose`) com a âncora já preenchida.
6. PPTX com proposta e prévia só de texto: com "Abrir proposta no aplicativo" como único jeito de conferir o visual, esse botão deve ser o primário no PPTX, não Salvar.
7. O nome sugerido em Salvar como cópia deve ser legível e estável ("Relatório - revisado por Claude.docx"), sem hash nem ID, e mostrar a pasta.
8. "Pode estar aberto no Word" + proposta: avisar que salvar a cópia não fecha nem atualiza o documento aberto no Word.
9. As observações não vão junto com o arquivo. Ao Salvar como cópia, oferecer levar as observações como comentários nativos (via proposta) ou deixar explícito que ficam para trás.
10. Arrastar do Explorer só funciona na área vazia (`Canvas.tsx:425`). Sobre um card a pessoa não vê nada acontecer: dar retorno visual ("solte fora dos cards").
11. Estados "só online"/Baixar: o OneDrive com Arquivos sob Demanda é o padrão no escritório, então o S2 decide a v1 inteira. Se o S2 falhar, cortar a leitura de arquivos só online em vez de hidratar escondido.
12. Escopo: F0+F1..F6 com webview próprio, extrator isolado, SheetJS, diff de células e de texto é grande para uma v1. Ordenar F6 (Pedir/Observações) antes de F4 (XLSX), porque "anotar com agentes" é o pedido central e XLSX só leitura já serve via `read`.

## 3. O recorte atende o pedido?
Atende ler (todos os formatos, com ressalvas de fidelidade no DOCX/PPTX) e anotar (observações no staticCore). Atende
editar só pela metade: nada volta ao original, e sem B1 não dá para iterar. A pessoa precisa decidir pessoalmente:
- se aceita uma v1 em que editar = "gerar uma cópia revisada", com o original intocado e a troca manual no Explorer/OneDrive;
- se as observações podem ficar só no staticCore ou se precisa de comentário/realce dentro do arquivo (Word/PDF) já na v1;
- se PPTX visual (só texto na v1) e proposta de PDF são necessários agora ou podem cair;
- a ordem XLSX vs Pedir/Observações;
- se aceita reiniciar os agentes abertos para eles ganharem acesso à raiz de trabalho (B2).

## 4. Veredito
Não, ainda não. Falta corrigir B1 (iteração sobre a proposta salva) e B2 (acesso à raiz de trabalho em sessões já
abertas ou unbound). As duas correções são pequenas e cabem na F5 e no S3; feitas, o plano pode ir para o usuário.
