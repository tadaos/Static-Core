# F4 · revisão cruzada de segurança do main e da CLI (Opus, 2026-12-02)

Só leitura, sobre o commit `da9a5c9` (não sobre a árvore, onde a F5 está em andamento). Nada rodado além de leitura.

## Alta

**1. A recusa de conteúdo ativo em DOCX só olha o `document.xml` e as relações dele.** `src/file-extractor/office.ts:216-219` (com `packageTypes` em `:85-98`).
- Modelo remoto: o `attachedTemplate` fica em `word/_rels/settings.xml.rels`, não nas relações do documento. Um `Target="http://…/t.dotm"` ou `\\host\share\t.dotm` com `TargetMode="External"` passa. A expressão de content type não cobre esse caso, porque relação externa não tem content type.
- Relações externas em geral: imagem por `r:link`, `subDocument`, `frame` em `webSettings` e hiperlinks UNC não são recusados em parte nenhuma. Ao abrir, o Word busca o recurso, e um caminho UNC entrega o hash NTLM.
- Cabeçalhos, rodapés e notas (`word/header1.xml` e afins) não são varridos: um `w:object`, `w:altChunk` ou campo DDE ali passa. No corpo, `w:fldSimple w:instr="DDEAUTO …"` passa (só `instrText` é conferido), e também passam `INCLUDETEXT` e `INCLUDEPICTURE` com URL.
- Cenário: o texto do original traz uma instrução hostil, e o agente devolve um DOCX com modelo remoto. A pessoa clica **Abrir proposta no aplicativo** (`proposals.ts:280-299`) e o Word abre direto, buscando o modelo. O Modo Protegido só entra se o original tinha `Zone.Identifier`; arquivo criado na máquina não tem.
- Correção sugerida: varrer todas as partes `.rels` e recusar qualquer `TargetMode="External"` que não seja hiperlink http(s); recusar `attachedTemplate`, `subDocument` e `frame` em qualquer parte; aplicar os testes de `object`, `altChunk`, `control` e de campo (`instrText` e `fldSimple`: DDE, DDEAUTO, INCLUDETEXT, INCLUDEPICTURE) a cabeçalhos, rodapés, notas de rodapé, notas de fim e comentários. Outra opção, como no PPTX: exigir que tudo fora das partes de texto seja byte a byte igual à base.

## Média

**2. O limite de cópias de trabalho é global e só libera quando a sessão do agente acaba ou o card sai.** `src/main/files/proposals.ts:122` e `:149` (`limit = 8` em `:15`); a remoção fica em `:314-335`.
- A reutilização (`:114-121`) exige a cópia intacta. O fluxo normal (copy → editar → propose → copy de novo) cria uma entrada nova a cada volta, e o `propose` não libera a anterior.
- Cenário: depois de 8 voltas somadas entre todos os agentes e projetos, `file copy` devolve `file_limit_exceeded` para todos, até alguma sessão terminar. Um agente esgota o limite dos outros.
- Sugestão: limite por agente e card, e liberar a entrada da cópia quando ela vira proposta ou quando chega uma cópia nova do mesmo agente e card.

**3. As cópias temporárias de "Abrir proposta" nunca saem depois de abertas, e o limite delas também é global.** `proposals.ts:283-284`.
- A entrada só sai de `previews` por descarte, remoção do card ou fechamento do projeto (`:225`, `:320`, `:338`), ou se a abertura falhar.
- Cenário: na 9ª abertura da sessão, somando todos os cards, a ação falha com `file_limit_exceeded`. Os arquivos ficam em `file-proposal-previews` até o próximo início.
- Sugestão: liberar a vaga logo depois do `launch` (o arquivo continua no disco para o Office e a varredura do próximo início o apaga), ou trocar o limite por uma cota de bytes.

## Baixa

**4. A raiz de trabalho vale mesmo em sessão Codex somente leitura no caminho de criação de card.** `src/main/wiring/launches.ts:112` e `:134`.
- O caminho de invocação (`agent-invocation.ts:200-202`) retira a raiz quando os argumentos trazem `read-only`. O launch do card não confere: o modo vem do `config.toml` do usuário, que o main não lê.
- Cenário: com `sandbox_mode = "read-only"` no `config.toml`, o agente recebe `--add-dir` e a concessão. `file copy` funciona, mas o agente não consegue editar, e um `propose` da cópia intacta cria uma proposta igual ao original.
- Não verifiquei se o Codex 0.172 ignora `--add-dir` em read-only. Se não ignorar, isso é promoção de permissão e sobe de gravidade. Vale um teste rápido, sem sessão paga: `codex exec -s read-only --add-dir X` com `--help` ou com o modelo de teste.

**5. Agentes do mesmo projeto dividem a raiz e podem mexer na cópia um do outro.** `work-root.ts` (raiz por workspace) e `proposals.ts:165`.
- O `propose` confere que a cópia é do autor, mas não que o conteúdo foi escrito por ele.
- Cenário: o agente B altera `edit-<id>/trabalho.docx` do agente A antes do `propose` de A, e a proposta sai com o nome de A. O limite declarado do plano já admite isso (todos rodam como o mesmo usuário); o efeito é só sobre a autoria. Uma subpasta por sessão (`<raiz>/<agentId>`) passada no `--add-dir` resolveria.

**6. O tempo de resposta de 5 s do helper vale também para a exportação.** `windows-copy.ts:230`.
- Salvar 50 MiB num disco removível lento pode passar de 5 s; o helper é morto e o salvamento falha com `file_copy_failed`. A limpeza do temporário está correta, então não há corrupção, só falha de usabilidade. Sugestão: prazo proporcional ao tamanho na publicação.

## Conferido sem achado
- **Caminho do `propose`:** `localPath` recusa `..`, `.`, final com ponto ou espaço, `:` (ADS), dispositivos, UNC e `\\?\`. `inspectLocal` faz `lstat` em cada componente (junção e link contam como link no Node) e compara o `realpath`, o que recusa nome 8.3. O pai é comparado com a raiz sem distinguir caixa.
- **Troca entre validar e copiar:** o helper fixa as pastas pai sem compartilhar exclusão e abre o arquivo final com `OPEN_REPARSE_POINT`, recusando ponto de reparse. Também confere `nlink == 1` pelo handle e a identidade depois da cópia. Sem helper, o Windows recusa (`snapshots.ts`, `singleLink`).
- **Salvar como cópia:** temporário `CreateNew` na mesma pasta e `MoveFileEx` sem substituição. O `Zone.Identifier` é gravado por `CREATE_NEW` antes da troca de nome. A pasta de destino fica fixada, unidade de rede é recusada e o caminho do original é recusado (e, de todo modo, nunca seria sobrescrito). O recibo de "continuar" fica preso a card, associação e identidade.
- **`copy`/`propose`:** exigem sessão viva e aresta, conferidas de novo durante o trabalho (`agent-reads.ts:62-64`, `proposals.ts:86-89`). O `--add-dir` fica fora do comando lembrado, e a raiz de um projeto não serve a outro (é a do próprio agente, com UUID validado).
- **PPTX só texto:** todos os membros fora dos slides são iguais byte a byte à base fixada. Nos slides, só o texto de `a:t` dentro de `a:r` pode mudar; nenhuma relação ou membro novo passa.
- **IPC do renderer:** a proposta é procurada dentro do registro do próprio card (`require`), o recibo é conferido contra o card e o snapshot de prévia exige o par proposta e hash do card.
- Limite funcional, não de segurança: notas do apresentador não estão no conjunto de slides, então uma proposta que muda só as notas cai em `file_pptx_text_only`.
