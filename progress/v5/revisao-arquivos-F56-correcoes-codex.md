# F5–F6 · Correções da revisão de segurança

- **A1.** A proposta DOCX congela as partes do pacote por igualdade de bytes. A edição fica nas histórias de texto já vinculadas e no acréscimo de comentários nativos, com as relações e os overrides correspondentes. A receita S4 usa `w:ins` e `w:del`. `settings.xml` fica congelado. Os campos permitidos são `PAGE`, `NUMPAGES`, `DATE`, `TIME`, `REF`, `PAGEREF`, `TOC`, `SEQ`, `STYLEREF`, `SECTION`, `SECTIONPAGES` e `HYPERLINK` HTTP(S) ou para âncora interna. Campos idênticos da base são preservados. Os testes cobrem LINK, DATABASE, INCLUDE, IMPORT, QUOTE aninhado, webextension, mailMerge e webVideoPr.
- **B1 e B4.** As flags de recálculo e a remoção de `calcChain` exigem uma base XLSX sem fórmulas ou nomes definidos inseguros. O contrato registra que OLE, conexões e links externos preexistentes ficam congelados na proposta.
- **B2 e B3.** `file read` entrega `anchor64`, único formato recomendado para `--anchor`. O card permite até 40 observações por autor e 160 no conjunto dos agentes, com 40 vagas reservadas à pessoa. As propostas pendentes têm cota de duas por autor e oito por card. A pessoa pode salvar ou descartar uma proposta existente mesmo com as cotas cheias.
- **B5.** `file:ask-agent` exige o hash da prévia. O fluxo do renderer já enviava esse hash. Seu ajuste foi só de tipos, para distinguir prévia de envio.

## Verificação

Typecheck e 118 testes focados passaram. Os testes do extrator foram repetidos após o último ajuste. A proposta DOCX que a receita PowerShell do S4 gerou sobre cópias em `.cache` passou no validador com revisão e comentário nativo. O gate, o smoke completo e a abertura no Office ficaram fora da verificação. Sem commit.
