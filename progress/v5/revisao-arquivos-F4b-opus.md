# F4b · ligação do card de Arquivo (Opus, 2026-12-02)

Sem commit. Typecheck limpo; `vitest` de `file-state` e `keep-files`: 25 passam. Build ok. Smoke rodado uma vez: o bloco F4 passou inteiro, e a execução parou depois, na linha 2030 (ver abaixo).

## Ligação
- `FileCard` lê `FileState.proposals` (mapeado por `proposalView`, com `stale` do main), monta a `FileProposals` abaixo da barra e guarda qual origem a prévia mostra. A prévia da proposta usa `fileReserveView({..., revision: proposal.hash, proposalId})`, e `previewKey` inclui a proposta. Barra, unidades e avisos seguem o formato mostrado. O rodapé diz "Proposta de X · rev. …" enquanto ela está na prévia. Uma proposta descartada ou que sumiu volta ao Original.
- Ações: `fileProposalSave` (`null` = cancelado, sem aviso), `fileProposalOpen`, `fileProposalDiscard`. Os erros do contrato (`file_destination_exists`, `file_invalid_path`, `file_format_mismatch`, `file_proposal_not_found`, `file_not_ready`, `file_copy_failed`, `file_shell_failed`) aparecem em português por `proposalError`; os demais, como vierem.
- Depois de salvar: faixa "Continuar trabalhando na cópia salva (nome)?" com **Continuar na cópia** (`fileProposalFollowCopy` com o recibo) e **Agora não**.
- Nenhuma mudança no main foi necessária.

## Smoke (lado do card no laço F4 do Codex)
Entre o `propose` e o `fileProposalSave`: a faixa nomeia o agente e traz o resumo, sem aviso de base antiga; Proposta abre a prévia própria (rodapé e zoom prontos; no TXT, o texto proposto aparece no guest); Original volta. Depois do save do Codex: Descartar → Confirmar descarte no card, `fileProposals` vazio, "Proposta descartada." no status, original intacto. Cliques por `dispatchEvent`, porque o card fica fora da tela (3000,3000). Caso novo na lista `cases`. Não cobre "Continuar na cópia" nem "Abrir proposta" (abriria o aplicativo real).

## Falha do smoke (fora do bloco F4)
`Tarefas não conectou` (linha 2030): o aviso "A grade deste projeto mudou em outro lugar…" cobria a barra de ferramentas. O diagnóstico do Fable registrou o `[grade]` entre o último `file read` do F2 e o `until` "F4: revisão e conexão". Nesse intervalo estão as três remoções seguidas do `finally` do F2, o primeiro `fileOpen` do F4 (card criado pelo main, que move a revisão da grade) e o Conectar → item do menu (gravação do renderer logo depois). É o cenário do fecho da F3, nos dois sentidos: abrir e remover. O mesmo ponto falhou uma vez na F3 (execução 9) e não está na lista dos conhecidos que você passou. O Dev do Legado passou desta vez. Não rodei de novo.

Causa não confirmada. Desde as execuções limpas da F3, mudaram o main do Codex (registro e serviço de arquivos) e o caminho de gravação do renderer (`keepCards`). Depois do smoke, restringi o `keepCards` ao pedido (notas e terminais): remoções de Arquivo voltam a passar só pelo `keepFiles`, como na F3. Essa restrição tem testes, mas não passou pelo smoke. Sugiro repetir o smoke no gate; se o `[grade]` voltar nesse intervalo, investigar a abertura e a remoção no main.
