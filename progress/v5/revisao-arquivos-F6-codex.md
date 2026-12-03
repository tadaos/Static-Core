# F6 · XLSX no main e na CLI

- A migração v19 preserva revisões, propostas e observações. O seletor e o arrastar aceitam XLSX e mostram **Abrir no aplicativo** para formatos antigos, formatos com conteúdo ativo, arquivos cifrados e planilhas protegidas.
- O extrator isolado lê OOXML sem dependência nova no main. `file info` lista abas e dimensões. `file read --sheet --range` pagina por linhas, com fórmula, último valor salvo, estado de cache e âncora de célula. A mesma âncora funciona nas observações.
- Propostas usam a revisão base congelada. Aceitam edição de células em abas existentes, funções internas reconhecidas e a receita de recálculo do S4. As outras partes e relações ficam vinculadas à base, incluindo conexões, links externos e OLE. `xlsxDiff` chega ao renderer com até 100 alterações e 40 KiB. A diferença cobre conteúdo de célula.
- A listagem persistida dos pedidos e o evento `file:agent-request-changed` permitem restaurar a faixa após remontagem. Os canais e tipos para o renderer estão na [seção F6 do contrato](contratos/6.6-arquivo.md#f6--excel-e-pedidos-do-card).

## Verificação

Typecheck limpo. Vitest focado passou com 152 testes, incluindo leitura da planilha real copiada para `.cache/arquivo-f6/real.xlsx` e validação de uma mudança numérica em memória. O bloco de smoke da CLI gera o XLSX e cobre leitura, âncora de observação e diferença da proposta via IPC. `node --check scripts/smoke.mjs` e `git diff --check` passaram. O smoke completo, o gate e a abertura no Excel ficaram fora desta verificação. Sem commit ou sessão paga.
