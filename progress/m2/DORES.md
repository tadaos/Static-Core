# Dores do uso diário (M2)

Uma linha por dor, com data, projeto e o que aconteceu. Só o que estiver aqui vira item do M2.

| Data | Projeto | O que doeu | Item |
|---|---|---|---|
| 2026-10-21 | staticCore (stable) | `stcore ask` sem permissão `ask` (cards ligados só à nota) devolveu "send unconfirmed; requestId=…; query status before any retry (Error)" e `status` disse "Pedido inexistente". A causa real (sem capability `ask` entre os dois agentes) ficou escondida; os dois agentes concluíram que "o canal não responde". | D1 → L2.1 |
| 2026-10-21 | staticCore (stable) | Os agentes não sabem que estão no staticCore: puxaram a skill do Maestri, rodaram `maestri list`, procuraram `MAESTRI_CLI` e leram o código-fonte para descobrir a sintaxe do `stcore`. `stcore --help` imprime só a linha de uso. | D2 → L2.2 |
| 2026-10-21 | staticCore (stable) | O terminal dos agentes corta a última linha, como se faltasse padding no card. | D3 → L2.3 |
| 2026-10-21 | staticCore (stable) | O que funcionou: `stcore list`, `note read` e `note write/edit` com CAS (revisão 0→1→2) nos dois agentes, de dentro da sandbox do Codex inclusive. | (evidência) |
| 2026-10-22 | staticCore (stable) | Os agentes só conseguiram interagir entre si depois de o usuário mandar ao menos uma mensagem para cada um. Hoje a entrega ao Codex espera um turno humano (UserPromptSubmit + Stop) e a ao Claude espera prontidão positiva; sem isso a fila fica parada. | D4 → L4.1 |
| 2026-10-22 | staticCore (stable) | Ter de marcar permissões na conexão incomoda: "só conectar já deveria ser o suficiente". | D5 → L4.2 |
| 2026-10-22 | staticCore (stable) | Ligar cards arrastando de uma bolinha minúscula até outra é horrível. | D6 → L4.3 |
| 2026-10-22 | staticCore (stable) | Botões "claude"/"codex" não agradam: o usuário prefere o modelo do Maestri, um botão que abre um terminal e, ao escolher o agente, deixa o comando pronto para editar (ex.: `claude --model opus --advisor opus`) antes de rodar. | D7 → L4.4 |
| 2026-10-22 | staticCore (stable) | Usuário não encontrou como renomear terminais e notas (o clique no nome existe desde o lote 1, mas não é descoberto). | D8 → L4.5 |
| 2026-10-22 | staticCore (stable) | Não é possível redimensionar os componentes | D9 → 5.7 |
| 2026-10-22 | staticCore (stable) | Quarto passo do roteiro de uso: Dois agentes conversando. Mandei "stcore ask Codex "diga oi"" para o claude, ele começou a pensar mas não conseguiu interagir com o Codex | D10 → 5.7 |
| 2026-10-22 | staticCore (stable) | Auto-resume: Fechei a janela com 3 terminais (Claude, Codes e um shell), ao reabrir, claude abriu primeiro com --resume, voltou a conversa anterior, mas ficou com status de iniciando e travou o reinicio dos outros terminais. Quando codex conseguiu abrir, ficou preso na tela de review hooks | D11 → 5.7 |
| 2026-10-23 | staticCore (stable) | Auto-resume: Claude retomou, mas o card ficou em "Aguardando o agente ficar pronto… tela do Claude não reconhecida" até os 60 s. | D12 → 5.8 |
| 2026-10-23 | staticCore (stable) | Codex retomado e pronto na tela, mas o card ficou em "Entrega desligada: o agente ainda está iniciando"; o stcore ask do Claude ficou queued até expirar (id 666d35fa). | D13 → 5.8 |
| 2026-10-23 | staticCore (stable) | Redimensionar funciona, mas os terminais ficaram com vários bugs visuais depois. | D14 → 5.8 |
| 2026-10-23 | staticCore (stable) | Modo Maestri: cards prontos na hora e auto-resume voltou tudo; mas o stcore ask colou o prompt no Codex e não apertou Enter. | D15 → 5.11 |
| 2026-10-23 | staticCore (stable) | Quando os terminais interagem, cola um prompt gigantesco ensinando a usar o stcore; o usuário quer uma skill instalada, como o Maestri faz, e um envelope curto. | D16 → 5.11 |
