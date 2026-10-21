# M2 · Nomes nos cards e reabrir terminais (L1.2a, L1.3a)

Autor: Claude Code #2. Commits: 4b58b0d + 9c214eb (L1.2a), 45f72e9 (L1.3a + P2 da revisão). Contrato com o Codex (L1.2b/L1.3b, 3bcc3ee): `progress/m2/dispatcher-resume.md`.

## O que foi entregue

### L1.2a: nome nos cards
- Clicar no nome de um card (terminal ou nota) abre a edição: Enter ou sair do campo salva, Esc cancela. O nome fica em `data.title`, no layout salvo.
- O nome tem uma linha só, até 80 caracteres, e não pode ter formato de UUID (para não se confundir com um id). Um nome repetido no projeto é aceito com aviso: o dispatcher recusa um nome ambíguo, então pedidos por esse nome falham até o usuário renomear um dos cards.
- Terminais novos guardam `data.program` (pwsh | claude | codex). O botão Fila e o Reabrir usam `program`, não o título. Cards antigos sem `program` ganham o programa a partir do título anterior antes do primeiro rename, se esse título for pwsh, claude ou codex (P2 da revisão).
- O main entrega ao dispatcher `names(workspaceId)` = `{ nodeId, title, type, sessionId? }[]`, lido do layout salvo do workspace de quem chama. A resolução (nome único ou id, só no workspace do chamador) é do Codex.

### L1.3a: Reabrir, Continuar conversa, Remover
- Um card de terminal encerrado nesta execução, ou com sessão de uma execução anterior (rótulo "Sessão de uma execução anterior"), mostra:
  - **Reabrir**: o mesmo programa, numa sessão nova, com a mesma role. A role é relida pelo nome, então o hash é recalculado e aparece no card. Se a role sumiu, a reabertura falha com o nome da role.
  - **Continuar conversa** (só claude e codex): como Reabrir, mas retoma a conversa anterior do agente. O Claude recebe `--resume <providerId>` no lugar de `--session-id`; o Codex recebe `codex resume <threadId>` (com os `-c` antes do subcomando, L1.3b).
  - **Remover**: tira o card e as conexões dele, revogando as permissões. Um terminal ativo não mostra Remover (é preciso Encerrar antes). Uma nota pede confirmação inline.
- O card mantém o id: as conexões continuam ligadas a ele. Ao reabrir, o main grava o novo `sessionId` no layout e aplica de novo, pelo mesmo caminho do botão Aplicar (`capabilities.authorize`), as permissões que o usuário marcou por último em cada conexão do card (`edge.data.capabilities`). Uma conexão cuja outra ponta está encerrada fica como "Requer nova autorização"; ela volta quando a outra ponta for reaberta.
- IPC: `terminal:reopen(workspace, node, resume)`. Recusa quando a sessão do card ainda está ativa e, no Continuar, quando o card não tem `data.providerId`.

## Modelo de `data.providerId` (dono: main)
- É o id da conversa do agente (o `session_id` dos hooks). Só o main o escreve:
  - quando chega o SessionStart da sessão e o registry confirma o id (`providerConfirmed`), o main grava o id no nó cujo `data.sessionId` é a sessão;
  - em todo `layout:save`, o main descarta o valor enviado pelo renderer e usa o id confirmado pela sessão do nó nesta execução ou, se não houver, o que já estava salvo para o nó.
- Por isso o renderer não consegue plantar um id (o smoke testa isso), e um card salvo antes do SessionStart recebe o id no próximo save.
- Um Reabrir sem resume mantém o `providerId` antigo até o SessionStart da sessão nova substituí-lo. Até lá, Continuar conversa retoma a conversa anterior.
- pwsh não tem `providerId`.

## Comportamento esperado de Continuar conversa
1. O registry cria a sessão com o `providerId` pré-vinculado, mas nada é entregue até o SessionStart confirmar o mesmo id (L1.3b).
2. Claude: se o SessionStart do resume trouxer o mesmo `session_id`, a entrega liga como numa sessão nova (versão testada ou opt-in, readiness).
3. Codex: a entrega liga depois de um turno humano (UserPromptSubmit + Stop do mesmo turno), como numa sessão nova. Os hooks precisam estar confiados para o caminho da CLI em uso.
4. Se o agente trocar o id no resume, o bind recusa, a sessão fica com `provider_session_changed` e a fila mostra: "A sessão do agente mudou (/clear, fork ou resume): abra um novo terminal para voltar a receber pedidos." Nada é reenviado. O terminal continua utilizável à mão.

## O que NÃO foi verificado
- **Se o `session_id` do SessionStart se mantém no resume real**, no Claude (`--resume`) e no Codex (`codex resume`). Isso exige sessão paga, então só o usuário pode testar. Os testes cobrem os argumentos de lançamento, a recusa de id divergente e o fluxo com pwsh.
- O Reabrir de claude e codex com sessão real (o smoke cobre só pwsh).
- A reaplicação de `ask` entre dois agentes reais depois de reiniciar (o smoke cobre `read-note` de pwsh para nota).

## Revisão (Codex sobre 45f72e9; fechada em 8a984c7)
- **P1 ALTA, renderer:** reabrir e remover liam o layout global depois de um `await`, e o `update` gravava no workspace ativo do render. Se o usuário trocasse de projeto no meio, o layout de B era gravado em A.
  - **Correção:** `src/renderer/card-actions.ts` (`reopenCard`, `removeCard`) fica preso ao `workspaceId` capturado no início e, depois de cada `await`, lê e grava só o layout mais recente desse workspace (`Layouts` sobre `workspacesRef` + `updateIn(workspaceId, layout)` em `src.tsx`). O mesmo padrão foi aplicado a autorizar e remover conexão e ao `add()`.
  - **Teste:** `card-actions.test.ts` cobre a troca de workspace durante o reopen e durante o revoke do remove, e um reopen que falha não grava nada.
- **P2 ALTA, main:** `previous.active` era checado antes do `await launch`, sem exclusão. Dois Reabrir simultâneos criavam duas sessões vivas.
  - **Correção:** `src/main/reopen.ts` (`cardReopener`) faz single-flight por workspace/nó. Depois do launch, revalida que o card existe e ainda aponta para a sessão de antes; senão encerra a sessão recém-criada e falha sem gravar layout nem autorizar conexões. O `index.ts` só injeta as dependências.
  - **Teste:** `reopen.test.ts` usa launch adiado para cobrir dois cliques, card removido e card religado durante o launch.
- **P3 MÉDIA, limpeza:** uma falha depois de criar `runtimeDir/claude/<id>`, ou em `hashBinary` e `registry.create`, deixava arquivos e entradas para trás.
  - **Correção:** `prepareClaudeLaunch` remove o próprio diretório se qualquer escrita falhar depois do `mkdir`. `launch()` no `index.ts` tem um único `try` até o spawn: revoga o registry se já registrou e libera os arquivos do Claude só depois de um prepare bem-sucedido.
  - **Teste:** `claude-launch.test.ts` cobre a falha ao escrever `settings.json` e `role.md`.

## Roteiro para o usuário (pacote estável)
1. **Instalar:** com o staticCore fechado (dev e instalado), rode `npm run pack` e depois `npm run install:stable`. O script recusa se o `staticCore.exe` estiver aberto e imprime o caminho do exe e da CLI dos hooks (`%LOCALAPPDATA%\Programs\staticCore\resources\cli\index.cjs`).
2. **Abrir o instalado:** `%LOCALAPPDATA%\Programs\staticCore\staticCore.exe`. Ele usa a instância `stable`, com dados próprios (`%APPDATA%\staticCore\stable`), separados da instância dev.
3. **Confiar os hooks:** abra um card codex, rode `/hooks` e confie os 3 hooks (SessionStart, UserPromptSubmit, Stop). O caminho mudou em relação a `release/win-unpacked`, então o Codex pede de novo. Depois disso, não rode a instância dev com Codex, ou o trust volta a alternar.
4. **Abrir os 2 projetos:** "+ Abrir projeto" para cada um. Crie os cards e dê nomes a eles (clique no nome). Conecte e marque as permissões.
5. **Testar Continuar conversa:** num card claude e num card codex, faça um turno curto, feche o app e abra de novo. Em cada card, clique em **Continuar conversa**. No Codex, faça mais um turno humano. Abra a **Fila** de cada card e reporte a mensagem de estado: entrega ligada, "Aguardando…" ou "A sessão do agente mudou…". Informe também se o agente lembrou da conversa anterior.
