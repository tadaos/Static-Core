# Arquivo F2 · Codex

2026-11-27

- `stcore file list|info|read` usa a identidade autenticada e as arestas do layout salvo. A resposta contém somente metadados públicos e texto da revisão capturada. O cursor autenticado vincula projeto, card, geração, revisão e consulta. O corte de 64 KiB mede o JSON final e pode retomar no meio de uma página ou linha.
- `src/file-extractor/` usa pdf.js para PDF e decodificação de texto para TXT em uma janela oculta sandboxed, com sessão não persistente própria. A fila serial deduplica por card e revisão. Os limites de entrada, saída e duração e as regras de revogação estão no contrato 6.6. A leitura aguarda a extração da revisão para poder distinguir PDF sem texto.
- Atualizados `stcore file --help`, o primer da skill e o contrato 6.6. O bloco F2 do smoke cobre os três formatos de resultado, a consulta por título e UUID, a recusa sem aresta, o cursor e o processo de extração.

Passaram `npm run typecheck`, 21 testes Vitest direcionados em seis arquivos e `node scripts/build.mjs`. O teste da captura PowerShell da F1 passou na repetição fora do sandbox. O bloco F2 passou isoladamente no Electron com o mesmo runner falso em um Terminal de teste, incluindo a confirmação do processo separado e da revogação por aresta. O smoke integral e a execução no app empacotado ficaram pendentes. Sem commit.
