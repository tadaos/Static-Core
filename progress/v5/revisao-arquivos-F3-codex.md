# Revisão F3 · Card de Arquivo · main

- A v16 amplia `file_cards` para DOCX e PPTX e preserva as revisões existentes. O seletor, Localizar e `file:open-dropped` usam a mesma validação de arquivo regular e caminho local. O preload resolve o `File` nativo com `webUtils.getPathForFile`.
- O extrator isolado valida o pacote OOXML antes de a captura liberar a revisão. Confere os tipos de conteúdo e a parte principal, conta os membros e mede a expansão. Os estados de formato legado, macro, criptografia e proteção oferecem **Abrir no aplicativo** e ficam sem revisão. A leitura CLI pagina DOCX por parágrafo ou célula e PPTX por slide com notas. Ajuda, skill e contrato 6.6 cobrem as âncoras e o cursor.
- A bancada usa cópias locais ignoradas pelo Git em `.cache/f3-bancada`. As variantes com tabela, notas e casos recusados foram geradas a partir dessas cópias. O XLSX permanece para a F6.
