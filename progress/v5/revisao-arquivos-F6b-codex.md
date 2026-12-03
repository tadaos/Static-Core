# F6b · XLSX no main e na CLI

O SheetJS 0.20.3 declara um tipo padrão de XLSB habilitado para macros na extensão `.bin`, mesmo quando o ZIP não contém partes desse tipo. A validação agora resolve o tipo efetivo das partes presentes e continua recusando VBA e outros tipos de macro existentes. A comparação com a revisão base mantém a proteção contra OLE, conexões de dados e links externos novos ou alterados.

A captura verifica o ZIP, a estrutura das abas e a proteção em fluxo, sem montar um mapa de células. `file info` obtém as dimensões em fluxo. `file read` entrega ao extrator apenas a aba e a página do intervalo pedido. Ele consulta os textos compartilhados usados na página e resolve a origem de fórmulas compartilhadas quando necessário. Cada cursor, inclusive dentro de uma linha, continua vinculado à revisão.

| Etapa | Limites |
|---|---|
| Abertura | 50 MiB de entrada, 200 MiB expandidos, 5.000 membros, 200 abas e razão DEFLATE de 1.000:1 por parte acima de 1 MiB expandido. |
| Prévia | 100.000 linhas por aba e orçamento de 1 milhão de células para a pasta, com aviso de corte. |
| CLI | 20 linhas por padrão, até 100 por página, 512 células candidatas e 64 KiB na resposta. `file_xlsx_part_limit` indica XML maior que 24 MiB na aba selecionada ou na tabela de textos necessária. A captura e a leitura das demais abas seguem disponíveis. |
| Proposta | Até 100.000 elementos de célula e 8 MiB extraídos por revisão. Limite de 24 MiB para cada parte XML de planilha analisada e de 100 mudanças ou 40 KiB na diferença. |

O leitor SAX usa o pacote já resolvido no lockfile, declarado como dependência de desenvolvimento e empacotado apenas no extrator isolado. O typecheck, 61 testes focados e o build isolado do extrator passaram. Os testes cobrem exportação via `XLSX.write`, partes comuns de escritório, uma planilha com 100.050 células, leitura além da linha 100.000 e erro localizado para parte acima de 24 MiB. O bundle também validou a cópia real em `.cache`. Gate e smoke completo ficaram fora da verificação. Sem commit.
