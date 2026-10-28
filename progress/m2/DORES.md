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
| 2026-10-25 | staticCore (dev) | Ao abrir o app (npm run dev) o pipe do CLI não subiu: `stcore: connect ENOENT \.\pipe\stcore-dev-3140-…`; claude não iniciou, card esperou 60 s. | D17 |
| 2026-10-25 | staticCore (dev) | Claude→Codex e Codex→Claude: o texto foi digitado no alvo mas o Enter não foi enviado (pedidos 888c27d0 e a14897cb: injected_unconfirmed, unknown, target_exited sem o alvo ter saído). | D18 → 5.30 |
| 2026-10-25 | staticCore (dev) | Bug visual: algo que parece a barra de rolagem renderiza no meio do terminal. | D19 → 5.31 |
| 2026-10-25 | staticCore (dev) | Ctrl+C / Ctrl+V não copiam nem colam nos terminais. | D20 → 5.31 |
| 2026-10-25 | staticCore (dev) | Claude disse que escreveu numa nota via stcore, mas a nota não mostrou o texto. | D21 → 5.30/5.31 |
| 2026-10-25 | staticCore (dev) | Permissões nas ligações entre componentes não são necessárias: tudo sempre permitido, sem caixa de diálogo no caminho. | D22 → 5.31 |
| 2026-10-25 | staticCore (dev) | Notas: tirar o botão Salvar e salvar automaticamente, como no Maestri. | D23 → 5.31 |
| 2026-10-25 | staticCore (dev) | Ao reabrir, os terminais entram numa fila para o resume; no Maestri não há fila. Retomar todos em paralelo. | D24 → 5.32 |
| 2026-10-25 | staticCore (dev) | O app deveria abrir no último workspace usado. | D25 → 5.31 |
| 2026-10-25 | staticCore (dev) | Claude não identificou que havia um portal aberto e não pôde interagir com ele. | D26 → 5.32 |
| 2026-10-26 | staticCore (dev) | As conexões ainda carregam um esquema de permissões (ask/read-note/edit-note/portal, rótulo com caixas, Revogar). Eliminar: se um componente está conectado a outro, interage como quiser. | D27 → 5.34 |
| 2026-10-26 | staticCore (stable) | Um ask do Claude ao Codex com uma seta (→) ficou sem Enter: a colagem no Codex perdeu o símbolo e a verificação não reconheceu o texto (paste_not_verified). | D28 → 5.35 |
| 2026-10-26 | staticCore (stable) | Os agentes leem um shell comum (check), mas não conseguem mandar comandos para ele; o usuário quer que usem um terminal externo, visível no canvas, em vez do shell interno. | D29 → 5.35 |
| 2026-10-27 | teste real (Fable, sessões pagas) | Nenhum ask chegava ao Codex com Enter (paste_not_verified, com ou sem símbolo): o Codex 0.164 pinta a linha inteira e a tela lida pelo main traz espaços até a largura; a prova de colagem comparava com eles. | D30 → 5.36 |
| 2026-10-27 | teste real (Fable, sessões pagas) | Pedido ao Claude esperou 89 s com o Claude ocioso: o Claude 2.1.312 pinta os prompts do usuário no histórico com fundo, e o adapter recusava qualquer fundo na tela (overlay_style_unrecognized) até a linha rolar. | D31 → 5.36 |
| 2026-10-27 | teste real (Fable, sessões pagas) | Codex não retoma ao reabrir ("Retomada indeterminada: sem conversa registrada") mesmo com conversa: o rollout só nasce no primeiro prompt e é reescrito (birthtime muda), e a descoberta só aceita arquivo criado até 30 s após o lançamento. | D32 → 5.37 |
| 2026-10-27 | teste real (Fable, sessões pagas) | Avisos "Retomada indeterminada" e "N pedidos não foram confirmados" ficam no card depois de reiniciar; minimapa cobre o canto do card no canto inferior direito. | D33 → 5.37 |
| 2026-10-27 | staticCore (teste do usuário) | Ctrl+C / Ctrl+V e colar com o clique direito não funcionam nos terminais. Causa nos cards de agente: o Codex liga o mouse tracking (?1003h), o arraste ia para o agente (nada selecionado, Ctrl+C virava ^C) e cada movimento do mouse limpava a seleção; clique direito não fazia nada. | D34 → 5.38 |
| 2026-10-28 | staticCore (teste do usuário) | Faltam os menus de contexto do clique direito, como os do Maestri, para os diferentes componentes. | D35 → 5.39 |
| 2026-10-28 | teste real (Fable, debate do Navio de Teseu) | Pedido longo ao Claude ficou sem Enter (paste_not_verified): a caixa do Claude 2.1.312 rola até o fim e as primeiras linhas da colagem saem da vista. | D36 → 5.40 |
| 2026-10-28 | teste real (Fable, debate do Navio de Teseu) | A avaliação escrita pelo agente na nota chegou só com a primeira linha: `stcore note write` com texto de várias linhas como argumento passa pelo stcore.cmd e o cmd.exe corta na quebra de linha. | D37 → 5.40 |
| 2026-10-28 | teste real (Fable, time Opus/Sonnet/GPT-Sol, app de afazeres) | As duas primeiras delegações do Opus nunca chegaram e ele achou que sim: texto mandado por stdin no PowerShell chega com CRLF, o host recusa o `\r` (unsafe_envelope) depois de o `stcore send` já ter devolvido o id. | D38 → 5.41 |
| 2026-10-28 | teste real (Fable, time Opus/Sonnet/GPT-Sol) | Ao reiniciar o app, o card Claude que nunca recebeu prompt tentou `--resume` de uma conversa que não existe ("No conversation found") e virou PowerShell: o SessionStart confirma o id, mas o Claude só grava o transcript no primeiro prompt. | D39 → 5.41 |
| 2026-10-28 | teste real (Fable, time Opus/Sonnet/GPT-Sol) | Delegação longa ao Sonnet ficou sem Enter (paste_not_verified): com o renderer de tela cheia desligado pelo próprio Claude, a caixa cresce até caber a colagem (13 linhas) e o detector só aceitava caixa de até 12. | D40 → 5.41 |
| 2026-10-28 | teste real (Fable, time Opus/Sonnet/GPT-Sol) | Pedido ao GPT-Sol (Codex 0.164) colado às 02:51:14 com o Codex no meio de um turno (revisão até 02:51:39); ficou na caixa sem Enter (paste_not_verified) e precisei apertar Enter. A prontidão do Codex viu algum quadro sem "Working"/"esc to interrupt". Telas guardadas em .cache/live/todo/d41-*. | D41 → 5.42 |
| 2026-10-28 | teste real (Fable, time Opus/Sonnet/GPT-Sol) | O agente não consegue rolar a página do Portal: num card pequeno (582×317) o formulário ficava fora da área clicável e o Opus pediu ao usuário para aumentar o card. | D42 → 5.42 |
| 2026-10-28 | teste real (Fable, time Opus/Sonnet/GPT-Sol) | O Portal não envia teclas (Enter, Esc): o Opus não pôde testar salvar com Enter nem cancelar com Esc no navegador. | D43 → 5.42 |
| 2026-10-28 | teste real (Fable, time 2) | Pedido ao Opus terminou unknown/human_input sem ninguém no teclado. Hipótese: as respostas automáticas do xterm a consultas do Claude (cor, cursor, modos) passam pelo caminho do teclado e contavam como digitação. Não confirmado ao vivo (window.stcore é congelado). | D44 → 5.42 (hipótese) |
