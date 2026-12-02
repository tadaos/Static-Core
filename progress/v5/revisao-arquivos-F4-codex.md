# F4 · Card de Arquivo · main e CLI

- Claude e Codex recebem a raiz de trabalho local por workspace em toda preparação gerenciada, inclusive na retomada. As opções de sandbox do agente são preservadas, e o argumento acrescentado pelo app fica fora do comando lembrado.
- `file copy` entrega uma cópia da revisão atual ao agente ligado. `file propose` congela a edição validada pelo extrator, guarda resumo, autor, revisão base e hash, e publica a proposta no estado do card. PDF aceita leitura e cópia. A proposta PPTX só aceita troca de texto existente e preserva dados de gráficos, layout e outros membros do pacote.
- O renderer recebe os canais do contrato 6.6 para listar, reservar a prévia isolada, salvar de forma exclusiva, abrir uma cópia temporária somente leitura, descartar e acompanhar uma cópia salva por escolha humana. No Windows, a publicação inclui `Zone.Identifier` quando presente.
- A skill e o `--help` descrevem edição por PowerShell 5.1 e ZipArchive. A receita XLSX está documentada para a F6.

Typecheck e 83 testes Vitest focados passaram. A bancada no Electron completou cópia, proposta, prévia isolada, exportação e descarte para TXT, DOCX e PPTX reais copiados para `.cache`. Conferiu os hashes e recusou uma alteração de forma no PPTX. No Vitest, o helper do Windows propagou `Zone.Identifier` para a cópia salva e para a aberta via shell simulado, e preservou um destino já existente.

O smoke inclui TXT e DOCX gerado, com o Codex falso editando as cópias e o diálogo de salvar substituído. A única execução completa parou antes da F4, no botão «Dev» do cenário «Legado» (`scripts/smoke.mjs:797`). A abertura dos resultados no Office ficou sem verificação nesta bancada. Nenhuma sessão paga, gate completo ou commit.
