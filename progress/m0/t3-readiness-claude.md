# T3: Claude: detector de prontidão

**Dono:** Claude Code #2 · **Status:** ✅ com ressalvas (2026-10-20) · fingerprint: claude **2.1.305**, 120x34, alt screen

## Código
- Detector: `spike/claude/t3/detector.cjs` (só reconhecimento positivo; qualquer coisa não reconhecida = NOT_READY).
- Suíte: `spike/claude/t3/suite.cjs` (sessão descartável real via harness, `--permission-mode default`, hooks do `--settings` para marcar o Stop). Resultados: `suite-result-run1.json`, `suite-result-run2.json`.
- Plugado no protótipo: `spike/stcore/claude-readiness.cjs` (before-paste / before-enter).

## Regras do detector (2.1.305)
READY exige **todas**:
1. Versão na lista conhecida (senão `unknown-version`).
2. Caixa de input = `❯` entre duas linhas `────` perto do fim, com **uma** linha interna.
3. Input vazio, ou o placeholder `Try "…"` **com o cursor em x=2**. O placeholder **não** é esmaecido nesta versão; o sinal confiável é o cursor parado logo após `❯ `.
4. Cursor na linha do input.
5. Nenhum bloqueador na tela: `esc to interrupt`, `Do you want to …`, lista numerada `❯ 1.`, `Enter to confirm/select`, `Esc to cancel`, trust dialog, `Press … to continue`.
6. **Idle positivo**: a última linha não vazia acima da caixa é a linha de fim de turno `✻ <verbo> for Ns · done …`, **ou** a sessão está no banner de startup com placeholder e sem spinner. Spinner (`· Spelunking… (…)`, `running X hooks…`) = `busy`.

## Achados críticos
- **Ocupado ≈ pronto na caixa:** durante um turno, a caixa fica **vazia** com `❯ ` e **não** há `esc to interrupt`. A 1ª versão do detector (prompt + input vazio) deu **64 falso-prontos em 65 amostras** ocupado. A diferença está só na linha de status acima da caixa. Isso confirma a exigência do Codex de reconhecimento positivo; silêncio + input vazio teriam injetado durante um turno.
- **Trust dialog com "No, exit" pré-selecionado**: um Enter injetado ali encerra a sessão. O detector o trata como bloqueador (sem caixa de input).
- A colagem multi-linha vira `[Pasted text #N +K lines]` na caixa; a de uma linha aparece literal. O before-enter verifica isso (K = linhas extras do envelope) e revalida uma vez antes do Enter. ⚠ (Codex) Isso confirma o **formato**, não a igualdade do corpo; a igualdade só é provada pelo hash do envelope no UserPromptSubmit (`submitted`).
- No UserPromptSubmit, o Claude 2.1.305 embrulha a colagem multi-linha em `<pasted_content id=…>…</pasted_content id=…>`; o store (Codex) normaliza só o wrapper inteiro, sem texto humano em volta, e usa `prompt_id` (presente no Submit e no Stop) como chave de turno.

## Resultado (2 execuções completas, após as correções)
| Caso | Esperado | run1 | run2 |
|---|---|---|---|
| S1 idle após startup (placeholder) | READY | ✅ | ✅ |
| S0 versão desconhecida | NOT | ✅ | ✅ |
| S2 input parcial humano / limpo | NOT / READY | ✅/✅ | ✅/✅ |
| S3 menu de slash command / limpo | NOT / READY | ✅/✅ | ✅/✅ |
| S4 paste multi-linha pendente / limpo | NOT / READY | ✅/✅ | ✅/✅ |
| S5 turno ocupado (tool run) até o Stop | 0 READY | **0/66** | **0/107** |
| S5b após o Stop | READY | ✅ | ✅ |
| S8 estável após o Stop (3s) | READY | ✅ | ✅ |
| S7 picker AskUserQuestion / após Esc | NOT / READY | ✅/✅ | ✅/✅ |
| S6 diálogo de permissão real (Write, `--permission-mode default`), rodada separada | NOT | ✅ `permission, numbered-choice, picker, no-input-box`; 0 falso-pronto antes do diálogo; Esc negou e nenhum arquivo foi criado (`s6-result.json`) | |

⚠ **O diálogo de permissão vem com `❯ 1. Yes` pré-selecionado: um Enter injetado ali APROVA a ação.** É o pior caso de injeção, e o detector o bloqueia por 4 sinais independentes.

**Zero injeções indevidas possíveis na suíte** (nenhum READY onde se esperava NOT).

## Achado do busy-cancel (Codex, 2026-10-20)
- O pedido `cef9ab3a` ficou `injected_unconfirmed` → `unknown` (`PASTE_UNCONFIRMED`), e o Claude **não** executou: o before-enter reteve o Enter corretamente.
- Causa: no 2.1.305, **só pastes grandes colapsam** para `[Pasted text #N +K lines]`. Pastes menores ficam **literais** na caixa, quebrados na largura, com NBSP após o `❯` e recuo de 2 espaços nas continuações. O before-enter só aceitava o formato colapsado.
- Correção em `spike/stcore/claude-readiness.cjs`: aceita (a) o colapsado com o cursor na linha do input ou (b) o literal com o conteúdo idêntico ao envelope após remover todo whitespace e o cursor na última linha da caixa. Teste offline contra a tela real: envelope exato → ok (literal); corpo adulterado, outro requestId e texto extra → rejeitados. A igualdade exata, incluindo whitespace, segue provada só pelo hash no UserPromptSubmit.
- Pendente: rerodar o busy-cancel com o server reiniciado (carrega o módulo novo).

## Lacunas (não testado ainda)
- Tecla humana **entre** o paste e o Enter: coberto pela revalidação do before-enter, mas sem teste automatizado de corrida.
- Resize durante o turno, output tardio após minutos, compactação automática, `/` com o turno ativo.
- Tema/largura diferentes e outras versões: o fingerprint é por versão; versão nova = opt-in.
