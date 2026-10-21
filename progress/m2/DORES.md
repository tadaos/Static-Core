# Dores do uso diário (M2)

Uma linha por dor, com data, projeto e o que aconteceu. Só o que estiver aqui vira item do M2.

| Data | Projeto | O que doeu | Item |
|---|---|---|---|
| 2026-10-21 | staticCore (stable) | `stcore ask` sem permissão `ask` (cards ligados só à nota) devolveu "send unconfirmed; requestId=…; query status before any retry (Error)" e `status` disse "Pedido inexistente". A causa real (sem capability `ask` entre os dois agentes) ficou escondida; os dois agentes concluíram que "o canal não responde". | D1 → L2.1 |
| 2026-10-21 | staticCore (stable) | Os agentes não sabem que estão no staticCore: puxaram a skill do Maestri, rodaram `maestri list`, procuraram `MAESTRI_CLI` e leram o código-fonte para descobrir a sintaxe do `stcore`. `stcore --help` imprime só a linha de uso. | D2 → L2.2 |
| 2026-10-21 | staticCore (stable) | O terminal dos agentes corta a última linha, como se faltasse padding no card. | D3 → L2.3 |
| 2026-10-21 | staticCore (stable) | O que funcionou: `stcore list`, `note read` e `note write/edit` com CAS (revisão 0→1→2) nos dois agentes, de dentro da sandbox do Codex inclusive. | (evidência) |

