# L2.1 / L2.2 Codex — erros, ajuda e primer

2026-10-21. Dor D1: send/ask sem edge ask parecia falha do canal. Dor D2: agentes não conheciam o ambiente/sintaxe.

## Contrato e implementação

- `RpcApplicationError` identifica um erro em resposta JSON-RPC válida, com id correlacionado. Sua mensagem chega intacta ao stderr (prefixo `stcore:`); exit **3**. Inclui capability, alvo inexistente, ambiguidade, tipo errado, status inexistente e qualquer outra recusa explícita do app. Protocolo no fio não mudou.
- `RpcTransportError.mayHaveBeenSent` separa falha antes do write de perda de confirmação após possível envio. Apenas esta última é decorada como `send unconfirmed`, incluindo requestId para consulta; não há retry. Frame local grande demais, conexão recusada antes da escrita e helper impossível de iniciar não usam essa mensagem. Após entregar a requisição ao helper, falhas de transporte sem confirmação são conservadoramente incertas, pois não sabemos se ele escreveu no pipe.
- No dispatcher, recusa de ask identifica os cards e pede ao usuário conectar os dois e marcar **Enviar pedidos (ask)**. O tratamento ocorre na recusa específica de `requests.send`, preservando a idempotência de pedidos já existentes. `check` tem a mesma orientação para capability ausente. Codex não inicializado aparece em list como `awaiting_human_turn`.
- `stcore help`, `--help`, `help <cmd>` e `<cmd> --help` exibem sintaxe, stdin, CAS, nomes/ids, estados e códigos de saída antes de exigir credenciais. Help não conecta ao app nem lê stdin. `resume` da CLI distingue retomar entrega de continuar conversa.
- Assinatura combinada com Claude #2: `prepareCodexLaunch({primerText?, roleText?, ...})`; instructions = primer + separador de duas quebras + role. Validação individual de role/primer e limite composto de 64 KiB; funciona sem role e no resume, mantendo hooks. O parceiro passa `primerText('codex')` no main; hash do card continua sendo só da role.

## Validação

- `npm run typecheck`: passou.
- `npm test`: **169/169**, 28 arquivos; ressalva conhecida de AttachConsole failed no encerramento de PTY, exit 0.
- Testes incluem recusa real via named pipe → rpcCall → ask/send (mensagem intacta, classe específica, exit 3), pipe inexistente marcado antes da escrita, erro de transporte incerto com requestId, parsers de resposta inválida, nomes/capability/estado, ajuda de todos os comandos e composição do primer com resume.
- `npm run build`: passou. CLI compilada `ask --help` e `help note`: texto legível e saída 0. Sonda da CLI compilada contra servidor sintético devolvendo recusa: stdout vazio, stderr com mensagem original e **exit 3**, sem `unconfirmed`.
- Nenhum Electron, agente pago, trust de hook, instalação estável ou configuração global foi executado/alterado.

Arquivos nossos: `src/cli/{client,commands,index,windows-client,errors,help}.ts`, testes CLI, `src/main/{dispatcher,codex-launch}.ts`, testes dispatcher/codex/pipe. `src/main/index.ts`, primer, Claude launcher e UI permanecem com Claude #2.
