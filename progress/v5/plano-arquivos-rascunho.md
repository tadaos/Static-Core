# Rascunho: card de Arquivo (visualizador de documentos para usuário e agentes)

2026-11-27, Fable. Rascunho para ser atacado, não para ser aceito.

## Pedido do usuário

Um componente novo (não precisa ser custom) em que o usuário abre um arquivo da máquina (docx, pdf, pptx, xlsx, txt), o card lê e mostra, e dá o máximo de ferramentas para o usuário e os agentes trabalharem nele: ler, editar, anotar. Público: pessoa de escritório, não programadora, que usa Claude Code com Office e PDF e quer vários agentes no mesmo documento.

## Proposta inicial

### A. Tipo de card nativo, não componente custom
Card `file` do core. Motivo: precisa de disco, vigia de arquivo, parsers pesados e comandos próprios no CLI; a ponte de componentes não tem nada disso e cada peça viraria uma capacidade nova. O conteúdo do documento é não confiável, então o render fica isolado mesmo sendo nativo (frame sandbox sem rede, ou processo utilitário).

### B. O arquivo fica onde está
O card guarda o caminho; nada é importado para o SQLite. Os agentes (Claude Code, Codex) editam o arquivo real com as ferramentas deles (já têm skills de docx/xlsx/pptx/pdf); o staticCore vigia o arquivo e recarrega. O staticCore não implementa escrita em formatos Office na v1.

### C. Render por formato
- pdf: pdf.js com camada de texto (seleção, busca, âncoras por página).
- docx e pptx: converter para PDF e reusar o mesmo visualizador. Cadeia: Office instalado (COM, macros desligadas) → LibreOffice headless → prévia JS de baixa fidelidade (docx-preview; pptx só texto por slide).
- xlsx: grade própria só leitura (abas, células, fórmula e valor), virtualizada. Biblioteca a decidir (SheetJS CE fora do npm, ExcelJS).
- txt, md, csv: CodeMirror que já está nas dependências; editável pelo usuário.

### D. Ferramentas dos agentes (CLI `stcore file ...`, só para cards ligados)
- `info`: caminho, tipo, páginas/abas/slides, tamanho, revisão (hash).
- `read`: texto extraído endereçável (`--page`, `--sheet --range`, `--slide`), com teto.
- `find`: busca com âncoras.
- `selection`: o que o usuário selecionou ou está vendo agora.
- `comment add|list|resolve`: observações ancoradas (página+trecho, célula, slide), guardadas pelo staticCore, fora do arquivo. Exportar para comentário nativo do Word/PDF fica para depois.
- `goto` / `highlight`: o agente leva o usuário a um ponto.
- Edição: pelo caminho real, com as ferramentas do agente; o card recarrega.

### E. Ferramentas do usuário
Abrir (diálogo nativo ou arrastar), zoom, busca, navegação, selecionar trecho → "Enviar ao agente" (entrega o trecho com a âncora), comentar seleção, abrir no aplicativo nativo, mostrar na pasta, histórico de versões com restaurar, editar txt.

### F. Versões
A cada mudança detectada no arquivo, o staticCore guarda uma cópia (teto por quantidade e tamanho) e mostra o diff do texto extraído. É a rede de segurança contra agente que estraga a formatação.

### G. Segurança
Só caminhos escolhidos pelo usuário; agente só alcança arquivo de card ligado. Limites contra zip bomb; macro nunca roda; conversão com prazo e sem diálogo; nada de rede no render.

## Perguntas abertas
1. Nativo ou custom com capacidades novas na ponte?
2. Conversão por Office COM/LibreOffice é confiável o bastante (travas, diálogos, macros, máquina sem Office)? Alternativa?
3. Arquivo no lugar ou cópia de trabalho? Arquivo aberto no Word fica bloqueado; OneDrive/SharePoint sincroniza por baixo.
4. Dois agentes editando o mesmo docx ao mesmo tempo: quem ganha?
5. Âncoras de comentário sobrevivem a uma edição? Como?
6. O staticCore deve ter operações de escrita próprias (trocar texto preservando formatação, gravar célula) ou isso fica com o agente?
7. O que é a v1 mínima que já serve ao amigo do usuário?
8. Peso do pacote e licenças das bibliotecas.
