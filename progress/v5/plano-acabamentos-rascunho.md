# Rascunho: acabamentos do Estúdio e do Expose (Fable, 2026-11-08)

Base: Estúdio T1–T8 (27397e3), Expose E1–E4 (2c184d5), Mensagens M1–M4 (9f3a74b). Três itens adiados nos planos anteriores, pequenos e independentes.

## A. Indicador no card (Expose decisão 8, adiado)
- No cabeçalho do card do componente, ícone discreto + nº de chaves expostas, só quando há valor exposto **e** existe aresta para pelo menos um agente; segundo ícone quando o componente aceita mensagens e está `listening`. Sem aresta, nada.
- Fonte: a vista `ExposedCardWatch` já calcula chaves/leitores para o diálogo; o card precisaria de um resumo leve (`{keys, readers, listening}`) sem valores, por nó, com throttle 2/s, só para cards montados do workspace ativo. Pergunta: broadcast por workspace (um evento com todos os nós) ou assinatura por card?
- Clique no indicador abre o diálogo na aba Agentes.

## B. Rascunho em memória na prévia (Estúdio decisão 1 revista)
- Hoje a prévia recarrega só ao salvar. Proposta: botão/atalho "Prévia do rascunho" (Ctrl+Shift+Enter) e opção "ao vivo" (debounce 500 ms após digitar) que servem os buffers sujos **à prévia apenas**, sem tocar o disco.
- Mecanismo: a prévia já é instância própria; o protocolo `stcore-component://` serviria arquivos de um overlay em memória por instância de prévia (nome → bytes), informado pelo renderer via `studio:preview-draft {files}` com as mesmas regras de nome/quota do backend (texto só; binários vêm do disco). Salvar limpa o overlay. Manifesto rascunho inválido = prévia mostra o erro zod, como o card.
- Segurança: overlay só existe para `kind:'preview'`; a CLI continua sem ver a prévia; limites iguais aos do pacote (64 arquivos / 2 MiB / 16 MiB) para não virar depósito.
- UX: faixa "Prévia mostra rascunho não salvo" enquanto houver overlay; Ctrl+S some com a faixa.

## C. Trocar card para a cópia (Estúdio decisão 9, adiado)
- Depois de "Editar" num componente de fábrica (que duplica como `<id>-copy`), oferecer no card original "Trocar para <id>-copy" (menu do card e aviso do Estúdio). Troca `data.componentId` do nó, invalida a instância, o card recarrega com a cópia.
- Concessões, settings e secrets são por componentId: a troca **não** migra nada (o usuário decide de novo; texto explica). Expose/mensagens recomeçam (instância nova).
- Reverso ("voltar ao original") pelo mesmo caminho. Só entre um componente de fábrica e cópias dele (`<id>-copy`, `-copy-2`…) ou entre quaisquer dois componentes do usuário? Proposta: só fábrica ↔ suas cópias na v1.

## Tasks propostas
- **A1** indicador no card (main resumo por nó + renderer).
- **B1** overlay de rascunho no main (protocolo + IPC + limites + testes) ; **B2** Estúdio (botão, ao vivo com debounce, faixa, limpeza ao salvar).
- **C1** trocar card para cópia e voltar (IPC, invalidação, menu, texto).
- **F** fechamento: smoke dos três, contrato, README, PROGRESS, pacote.

## Perguntas aos pareceres
- Opus (renderer/UX): A broadcast vs assinatura; B atalho/ao vivo padrão ligado ou desligado, como mostrar erro do manifesto rascunho; C onde fica a ação e o texto; ordem das tasks.
- Codex (segurança/host): B overlay por instância de prévia (vetor? limites? o protocolo serve do overlay antes do disco, só para preview), A o resumo não vaza valores, C invalidação e concessões na troca, P1 se faltar.
