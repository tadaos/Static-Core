# Análise da conversa entre agentes (stcore) — 2026-10-28

Pedido do usuário: Claude Code #2, Codex #2 e Claude Code #3 (Fable) analisam ao mesmo tempo como o staticCore faz a conversa entre agentes (CLI stcore, pipe, fila, colagem, Enter, leitura da resposta) e procuram o que pode falhar num trabalho real. Só leitura; nada editado. Rodada 1: cada um na sua parte (Codex: CLI/pipe/requests/dispatcher/hooks; Claude #2: delivery/host/adapters/screen reply; Fable: cruzamento + skill). Rodada 2: crítica cruzada verificada no código. Abaixo o veredito do Fable sobre os 31 achados, agrupados por causa.

Legenda: BUG = falha reproduzível pelo código; RISCO = falha plausível que depende do que o agente ou o usuário faz; MELHORIA = não falha, mas custa tempo ou clareza; FP = falso positivo. Gravidade P1 > P2 > P3. Quem achou: C2 = Claude Code #2, Cx = Codex #2, F = Fable.

## A. Ask back casa por par origem/alvo, nunca por pedido (Cx1, Cx2, F1) — P1

1. **[BUG P1] Segundo `ask` B→A depois de um ask back falha.** `requests.ts:72-79` escolhe o último pedido A→B confirmado (pendente primeiro; senão replied com `screen_reply`). Depois que B reportou (late_result gravado), qualquer outro `stcore ask A "<pergunta>"` de B cai no mesmo pedido, `reply()` (`:129-131`) vê late_result diferente e lança "Resposta tardia conflitante"; o SAVEPOINT desfaz o envio. B não consegue mais falar com A até A mandar um pedido novo. Cenário comum: o dev entrega e depois pergunta algo ao líder. Verificado por Fable, C2 e Cx.
2. **[BUG P2] Resultado tardio do pedido 1 fecha o pedido 2.** Com dois asks A→B (1 já respondido por tela, 2 confirmado e pendente), o ask back do 1 resolve o 2 (pendente tem prioridade).
3. **[RISCO P2] Ask back prende o repórter e duplica o resultado.** O send com askBack resolve o ask de A na hora e ainda enfileira B→A (colado depois: A lê o resultado duas vezes, um turno pago a mais). A CLI de B (`commands.ts:154-168`) segue esperando a tela de A; se A encadeia a próxima tarefa por `ask`, A está ocupado (pedido de B nunca colado) e B está dentro da CLI (pedido de A fica `queued`): os dois esperam até o prazo de B (600 s, exit 2). Cx confirma que `send` hoje não chama askBack, então trocar só a skill não resolve.

Correção única (lote): ask back correlacionado (id opcional no `ask`, ou "o pedido A→B que B está respondendo", excluindo linhas com late_result preenchido e recusando ambiguidade); quando o send de um ask resolveu um pedido pendente do destinatário, a CLI devolve na hora, sem esperar tela; decidir se o resultado ainda vira prompt em A (hoje duplica).

## B. Enter atrasado do D53 (C2-1, C2-2, Cx11) — P1

4. **[BUG P1] O Enter tardio só acontece se chegar OUTRO pedido.** `host.ts:289-290` só chama `settle` dentro de `attempt()`, e `dispatcher.ts:281-282` só tenta com outro pedido `queued`. Com um único ask e colagem desenhada tarde, o texto fica na caixa sem Enter para sempre (o DORES já registra isso como limitação do 5.52; no teste 7 custou 3 Enters do usuário).
5. **[BUG P1] Depois do Enter tardio o pedido continua `unknown`.** `host.ts:246-250` escreve `\r` sem `confirmed()` nem `ScreenReplyObserver`; `dispatcher.ts:257` só observa pending/confirmed. O remetente leu "uncertain", nunca recebe resposta, e o reenvio (manual ou pela Fila) duplica a tarefa. Sem hook (padrão do Codex) não há outro caminho.

Correção única: o pump chama `settle` do pedido retido mesmo sem pedido na fila; depois do Enter tardio, confirmar por tela (transição `unknown → confirmed` já existe em `states.ts:10`) e abrir o observer.

## C. Ocupado/ocioso decidido por regex de conteúdo na viewport inteira (F2, C2-4, C2-5, C2-6) — P2

6. **[BUG P2] Texto do agente que parece spinner trava resposta e colagem.** `screen-reply.ts:25-27`, `claude-readiness.ts:12,21,57` e `codex.ts:33` examinam todas as linhas, sem posição nem estilo: uma linha de resposta ou de prompt com "esc to interrupt", "* algo…", "· x…" ou "● Working…" mantém o alvo "ocupado" enquanto estiver visível: o ask só sai no `screen_reply_timeout` de 15 min (e a fila do alvo fica parada esse tempo, `dispatcher.ts:257-277`) e nenhuma colagem entra. C2 pede P1; Fable mantém P2 porque exige esse texto na resposta.
7. **[RISCO P2] Resposta prematura = tela de antes do turno.** O observer nasce com a tela do confirm (`host.ts:403-408`) e `screen-reply.ts:37-39` não exige prova de que o turno começou: se o spinner demora mais que um pump (~500 ms, máquina carregada, hooks lentos), a 2.ª amostra é igual e "ready" (DONE/"Worked for" antigos) e devolve a tela velha. Mesma família: pausa sem marcador por 2 s (subagente, Bash em background, Codex entre itens) fecha o ask (C2-6).
8. **[RISCO P2] Permission prompt vira a resposta.** `screen-reply.ts:29,36`: diálogo de permissão sem caixa, parado 2 s, fecha o pedido como `replied` com o texto do diálogo; a resposta real (depois do OK do usuário) se perde. É política explícita (linhas 4-5), mas o remetente não distingue de resultado; D52 já tem o modelo (`waiting: user_choice`).

Correção: exigir prova de ciclo (ter visto ocupado após o confirm, ou "Worked for"/done abaixo do eco do envelope) antes de fechar; regex de busy só abaixo do último eco do prompt / perto da caixa ou com estilo (dim); permission vira estado "esperando o usuário" sem fechar.

## D. Prazos, estados e CLI — P2/P3

9. **[BUG P2] 15 min no main contra 1 h prometida pela skill (Cx4).** `expireScreenReplies` (`requests.ts:122-123`) torna `unknown` 900 s após o confirm; `screenReply` e `askBack` exigem pending: um trabalho de mais de 15 min nunca entra no pedido (`--timeout-ms` até 3600000 não adianta); o texto ainda chega como prompt novo, só o vínculo se perde.
10. **[BUG P2] `stcore cancel <id>` sempre falha com `agent_changed` (Cx6).** No v5 o agente roda em card pwsh (shellId); `dispatcher.ts:548` exige `expectedAgentId === row.target`, e a CLI só o manda com `--expected-agent-id`, que o remetente não conhece. Correção: sem a flag, usar `row.target`.
11. **[RISCO P2] `output_active` para sempre, sem aviso (C2-7).** Alvo que redesenha sem parar (statusLine, relógio no rodapé) nunca recebe (`host.ts:305-306`); há reason na Fila, mas nada avisa o remetente nem o card.
12. **[RISCO P2, confiança baixa] Placeholder rotativo do Codex (C2-8).** `codex.ts:64` aceita qualquer placeholder dim para colar, mas `:106` e `screen-reply.ts:34` só aceitam vazio ou "Ask Codex…": confirm estoura e a resposta nunca sai. Precisa de captura real antes de corrigir.
13. **[MELHORIA P3] `send` sai aos 8 s com `queued` e depois silêncio (Cx5).** Falha posterior só por `status`/Fila.
14. **[BUG P3] 64 KB anunciado, 32 KB aceito (Cx9).** `dispatcher.ts:516` vs `requests.ts:53`; mensagem genérica no meio.
15. **[RISCO P3] Fila de 32 cheia impede o próprio ask back (Cx8).**
16. **[MELHORIA P3] argv sem `plainText` (F4, Cx12).** Tab no corpo por argumento é recusado; só stdin normaliza.
17. **[RISCO P3] `UserPromptSubmit` tardio regrava `confirmation.at` (Cx12, `requests.ts:96`)** e alonga o prazo de 15 min.

## E. Resposta cortada — P2/P3

18. **[RISCO P2] A resposta por tela é só a viewport (C2-3).** `terminals.ts:141` lê `baseY..rows`, embora o xterm guarde 2000 linhas de scrollback; resposta longa perde o começo em silêncio (marcador só acima de 128 KB). Correção: ler desde o seq do confirm no scrollback, ou prefixar "[stcore: só a tela visível]".
19. **[MELHORIA P3] `candidate` do Stop hook não chega ao remetente (F3).** `requests.ts:100-102` guarda `last_assistant_message`, mas `ask` imprime só `result`. Resolveria o corte para alvos Claude (preset com hooks); Cx rebaixou porque não cobre Codex e exige sincronização com o screen reply.

## F. P3 restantes e falsos positivos

- [RISCO P3] `queue:state` só confere workspace, não conexão (Cx7, retificado: expõe result/lateResult/candidate, não body). Privacidade entre cards do mesmo usuário.
- [BUG P3] `submit()` por body ambíguo com "OK" antigo (Cx3): só com hooks ligados; a tela confirma mesmo assim.
- [RISCO P3] Usuário mexe no card entre colagem e Enter: `unknown`, e um Enter dele entrega sem registro (C2-9).
- [RISCO P3 condicional] `verifyPrefix` aceita 64 caracteres do fim (C2-10); as guardas de baseline vazia e colagem única tornam o cenário improvável (Cx).
- [RISCO P3] Remetente retomado não sabe do pedido retido (restart hold) e pode reenviar (C2-13).
- [MELHORIA P3] Captura de entrega incerta sem redação e só se houve inspeção (C2-14).
- FP: mutex/FIFO/teto da fila (Cx10); renomear/duplicado/troca de invocação (Cx11); Enter na caixa errada (C2-12, janela mínima); observer recriado (F5, Cx).

## Verificação por teste (2026-10-28, tarde)

`src/main/verificacao-analise-2026-10-28.test.ts` (12/12 passam; cada teste documenta o comportamento ATUAL, com banco em memória e telas sintéticas, sem sessão paga). Os lotes de correção devem inverter as asserções correspondentes.

| Item | Veredito | O que o teste mostra |
|---|---|---|
| 1 (A1) | **BUG confirmado** | depois do ask back, o segundo `send` B→A lança "Resposta tardia conflitante" e a linha nova não existe (rollback); volta a funcionar só depois de um pedido novo A→B |
| 2 (A2) | **BUG confirmado** | resultado tardio do pedido 1 fecha o pedido 2 com `ask_back`; o 1 fica sem `late_result` |
| 3 (A3) | **RISCO confirmado** | o ask back resolve o ask de A na hora; o pedido B→A fica `queued`; o ask seguinte de A não o resolve; na CLI, `ask` com status sempre `pending` só sai aos 600 s com `client_deadline` |
| 4 (B1) | **BUG confirmado** | pedido único, colagem incerta, texto desenhado depois: 10 pumps e nenhum Enter; `deliveryReason` fica `paste_not_verified` |
| 5 (B2) | **BUG confirmado** | o Enter só sai quando chega o pedido B; A continua `unknown`, sem `confirmation` nem `result`, mesmo depois de o alvo aceitar o Enter e B ser colado |
| 6 (C1) | **BUG confirmado** | Codex: linha de resposta "* Carregando dados..." mantém o observer aberto até 899 s; Claude: a mesma linha dá `busy-spinner` e "esc to interrupt" citado dá `busy` (colagem bloqueada); Codex: `modal_or_busy` |
| 7 (C2) | **RISCO confirmado (mecanismo)** | tela pós-Enter com "Worked for" antigo e sem spinner: duas amostras iguais (0 e 500 ms) devolvem a tela velha como resposta; se o Codex real demora mais que um pump para desenhar o spinner não foi medido |
| 8 (C3) | **confirmado, por política** | prompt de permissão parado 2 s vira a resposta do ask (`replied`) |
| 9 (D1) | **BUG confirmado** | aos 900 s o pedido vira `unknown`; `screenReply` e ask back posteriores não entram; o texto chega a A só como prompt novo |
| 10 (D2) | **BUG confirmado** | `cancel` sem `expectedAgentId` lança `agent_changed` para agente em card pwsh; só passa com o id interno da invocação, que `list` não mostra |
| 14 (D3) | **BUG confirmado** | corpo de 40 KB passa na validação do dispatcher e é recusado por `Requests.send` |
| 11, 12, 18 e P3 | não testados | 11 e 12 dependem de captura real; 18 é evidente em `terminals.ts:141` |

## Referência: os mesmos cenários no Maestri (2026-10-29)

Fable rodou os cenários no Maestri (permissão de maestro) com um terminal Shell recrutado ("Sonda", sem LLM) e, quando o cenário exigia TUI real, com as Cobaias (um turno curto cada). O que o Maestri faz é a referência de comportamento esperado; onde ele também falha, é limite do modelo, não só do staticCore.

| Cenário | staticCore hoje | Maestri observado | Esperado para o staticCore |
|---|---|---|---|
| A3 ask back (B reporta enquanto o ask de A está em voo) | ask de A resolve na hora; pedido B→A fica `queued`; B preso até 600 s | ask de A resolveu em 6,6 s com a nota "OK: Claude Cobaia responded by messaging you directly… Their message arrives in your terminal as a new incoming prompt"; o texto chegou a A como prompt no meio do turno; o `maestri ask` de B continuou bloqueado (>1m30s) até A ficar ocioso | igual ao Maestri: resolver o ask de A e entregar o texto como prompt; o bloqueio de B é inerente (ask espera o alvo ocioso) e a skill deve dizer que o repórter só volta quando o líder responder |
| A2 ask back tardio (ask de A já voltou) | fecha o pedido mais recente do par, mesmo errado | ask de A a Sonda voltou em 6 s (shell); o ask back 20 s depois chegou a A como prompt novo, sem fechar nada | ask back sem pedido em voo = só prompt novo; nunca fechar um pedido diferente |
| A1 segundo ask B→A depois de reportar | lança "Resposta tardia conflitante" | o `ask` anterior da Cobaia destravou quando A ficou ocioso (recebeu a tela de A); a PERGUNTA-T1 chegou a A como prompt comum, sem erro; o segundo `ask` dela voltou a bloquear até A ficar ocioso | tem de chegar como prompt comum (confirmado no Maestri) |
| Alvo ocupado quando o pedido chega (shell em `Start-Sleep 12`) | pedido `queued`, colado quando o alvo fica ocioso; `send` avisa `queued` | o texto foi digitado só depois que o shell voltou ao prompt (T4c-OK apareceu após o sleep); o `ask` do remetente voltou em 5 s com a tela VELHA, sem dizer que não entregou; com Ctrl-C antes do prompt o texto se perdeu | staticCore já faz melhor (fila + nota `queued`); manter |
| C1 "esc to interrupt" / "* …" na resposta | observer nunca fecha (899 s); fila do alvo parada | batch às duas Cobaias voltou em 14,3 s com as duas linhas no corpo; "esc to interrupt" aparece literalmente na tela (no eco do prompt e na resposta) e não travou nada; Claude renderiza "* x" como "- x" e Codex como "• x", então o caso "* …" só vale para "*" literal | fechar pelo ciclo do turno (spinner visto e sumido / hook Stop), não por texto do transcript |
| C2 resposta prematura | duas amostras iguais em 500 ms devolvem a tela velha | shell: `Start-Sleep 10; echo X` voltou em 6,1 s SEM o X (tela velha); com saída contínua (`tick` por segundo) voltou em 18,3 s com tudo: o Maestri usa ~5 s de silêncio para shell, e erra no silêncio | staticCore (prompt de shell de volta) já é melhor para Terminal; para TUI, exigir prova do ciclo do turno |
| E resposta longa (300 linhas) | só a viewport | o `ask` devolveu as 300 linhas (scrollback incluído) | ler o scrollback desde o eco do prompt, não só a viewport |
| D1 prazo | 15 min no main vs 1 h na skill | `maestri ask` não tem prazo próprio; o limite é o timeout da ferramenta do remetente; o ask back chega depois como prompt | sem prazo no main (ou ≥ o máximo da CLI); ask back tardio sempre vira prompt |
| D2 cancel | sempre `agent_changed` | não existe `maestri cancel`; não há como cancelar | `cancel` funcionar pelo nome visível em `list` |
| D3 tamanho | 64 KB anunciado, 32 KB aceito | 30 KB por argumento chegou (17 s digitando); 40 KB falhou ANTES do Maestri: o Windows não lança o processo com argv desse tamanho | 32 KB é coerente com o limite do argv; anunciar 32 KB e aceitar >32 KB só por stdin `-` |

Não reproduzíveis no Maestri: B1/B2 (desenho atrasado da colagem, interno do host), C3 (Cobaias em auto mode, sem prompt de permissão), D5 e `output_active`.

## Ordem sugerida de correção

1. Grupo B (4+5) num lote: fecha o D53 de verdade.
2. Grupo A (1+2+3) num lote: ask back com correlação e sem bloqueio.
3. Grupo C (6+7+8): prova de ciclo do turno + regex restrita + permission como "esperando o usuário".
4. Itens 9, 10 e 18 (prazo de 15 min, cancel, scrollback).
5. P3 quando sobrar tempo.

Nenhum desses lotes abre sem dor em DORES.md (regra do projeto); os itens 1, 4, 5 e 10 são reproduzíveis só pelo código e podem entrar como dores D54–D57 se o usuário aprovar.
