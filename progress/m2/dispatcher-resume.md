# L1.2b / L1.3b — dispatcher, CLI e resume

2026-10-21. Contrato alinhado com Claude #2 antes de implementar: sexto argumento opcional de `Dispatcher`, `names(workspaceId): WorkspaceName[]`; tipo exportado com nodeId/title/type/sessionId opcional. Claude #2 integra a leitura do layout no main.

## Nomes

`list` preserva os campos existentes dos terminais e acrescenta title/type/state/capabilities. Notas aparecem apenas com read-note ou edit-note efetivamente concedidos. Nenhum token é exposto. `send` (também usado por ask), check e note resolvem título exato único, nodeId ou sessionId no workspace do chamador. IDs prevalecem sobre títulos; nomes duplicados, inclusive entre tipos diferentes, são recusados. Resolver não concede capabilities; as validações existentes continuam obrigatórias. IDs de sessões recém-lançadas ainda funcionam antes de o card ser salvo. Sem resolvedor, mantém-se compatibilidade dos IDs anteriores.

CLI preserva nomes com espaços como um argumento; ajuda orienta colocar aspas. Testes cobrem nomes, IDs, tipo errado, ambiguidade, outro workspace, notas visíveis conforme grants e ask sem alterar o nome no transporte.

## Resume

`prepareCodexLaunch({resume})` valida UUID e gera os overrides de developer_instructions/hooks seguidos de `resume <uuid>`. Não acrescenta turno de bootstrap no resume, mesmo com bootstrap:true. Não executa o agente.

Registry valida providerId pré-vinculado e mantém bootstrapped=false. Apenas bind pelo SessionStart marca providerConfirmed; outros hooks antes disso são recusados. ID divergente mantém o latch provider_session_changed. Claude pode ficar pronto após confirmação; Codex ainda aguarda um turno real concluído, como antes.

Verificação sem sessão paga:

- Binário instalado `codex-cli 0.163.0`: `codex resume --help` mostra `codex resume [OPTIONS] [SESSION_ID] [PROMPT]`, UUID como argumento e overrides -c. `claude --help` (2.1.306) oferece --resume e distingue --fork-session.
- [OpenAI: hooks](https://learn.chatgpt.com/docs/hooks): session_id é o ID da sessão atual, SessionStart distingue source resume de fork. [Claude: SessionStart](https://code.claude.com/docs/en/hooks#sessionstart): resume dispara SessionStart source=resume; fork é um caminho distinto.
- Isso sustenta a expectativa de continuar a mesma identidade, mas **não é uma captura dos hooks das versões instaladas em resume**. A documentação consultada não oferece garantia explícita de igualdade byte a byte do ID recebido em todos os casos. O código exige confirmação e falha fechado se divergir; a confirmação empírica fica pendente de teste real autorizado. Nenhuma sessão paga, trust ou configuração global foi alterada.

Validação: typecheck e suíte completa (resultado informado ao coordenador após execução). Medição L1.4 em medicao-pty.md.
