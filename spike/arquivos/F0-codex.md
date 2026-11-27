# F0 · Card de Arquivo · S1–S3

27/11/2026 · Windows · Electron do repositório 44.9.2 · Node 24.14.1.
Provas descartáveis sem dependências novas. A execução usou um protótipo, fora do pacote instalado do staticCore.

## S1 · PARCIAL · Visualizador e extrator

Reprodução: `pwsh -NoProfile -File spike/arquivos/run-s1.ps1`. O lançador usa Electron do repo, janelas ocultas e perfil descartável.

- PIDs na execução final: main 29680, renderer hospedeiro 16780, Portal simulado 38648, prévia 37188, segunda prévia 30752 e extrator oculto 29936. Todos distintos. O Portal seguiu respondendo após as quatro cargas.
- A prévia e o extrator usaram sessões próprias não persistentes, sandbox, isolamento de contexto e Node desativado. A prévia anexou sem preload.
- O hospedeiro emitiu pulsos a cada 25 ms. A tabela mede até o evento `render-process-gone`. A consulta ao hospedeiro no teste de laço ocorreu com o laço já em execução. Seu PID ficou o mesmo e voltou a responder após cada término.

| Carga | Término | Tempo | Pulsos | Maior intervalo | Resposta do hospedeiro |
|---|---|---:|---:|---:|---:|
| Laço na prévia | `forcefullyCrashRenderer` → `crashed` | 997 ms | 39 | 143 ms | <1 ms |
| Heap da prévia | `oom` | 382 ms | 15 | 26 ms | 1 ms |
| Laço no extrator | `forcefullyCrashRenderer` → `crashed` | 987 ms | 39 | 120 ms | 1 ms |
| Heap do extrator | `oom` | 265 ms | 10 | 27 ms | <1 ms |

- Rede: o servidor de controle respondeu antes da prova. Durante a prova, **0 conexões TCP e 0 requisições HTTP recebidas**. `fetch`, imagem, WebSocket e beacon para loopback foram bloqueados, assim como o `fetch` do extrator. Popup retornou `null`, permissão de notificações foi negada e `will-download` cancelou o download `data:`.
- Scheme interno: documento, worker e subframe leram a própria revisão. Origem da outra view foi bloqueada, geração errada devolveu 403 e revogar a view bloqueou a próxima leitura.
- Attach: o mesmo par de listeners aceitou um ticket de Portal e dois de Arquivo. Recusou tipo trocado, reaproveitamento do ticket consumido, replay do ticket válido já usado e URL sem ticket. `did-attach-webview` conferiu a sessão contra o único slot pendente.

**Mudar no plano:** em `src/main/portal/views.ts`, substituir o listener de autorização exclusivo do Portal por um autorizador da janela. Rotear por tipo para Portal e Arquivo, manter ticket de uso único ligado a nó, workspace e geração, serializar o par will/did-attach, instalar as políticas antes da navegação e revogar scheme e guest juntos. Validar no app empacotado com Portal real e dois Arquivos.

**Limites e corte:** o OOM usou 96 MiB de old space do V8 para o protótipo inteiro. Isso mede recuperação de OOM JS, sem estabelecer teto de RAM por job, limites de buffers nativos/GPU ou ausência universal de rede. Para entregar, testar parser real, saída limitada, recuperação com novo PID e canais de rede adicionais no pacote. Se a separação matar também o canvas ou Portal, cortar a prévia dependente. Se o extrator ficar sem limite efetivo, cortar a extração correspondente. O teto total pode exigir processo dedicado com limite de memória do Windows.

## S2 · PARCIAL · OneDrive, captura e exportação

### OneDrive

Executável e raiz OneDrive presentes. Havia 18 arquivos no topo com flags de recall/offline. Nenhum processo OneDrive foi observado durante a sondagem. Teste por metadados em um placeholder existente e em um controle da mesma raiz, sem abrir conteúdo nem registrar nomes.

| Amostra | Atributos antes e depois de 101 `fs.stat` | `fs.stat` primeiro / mediana quente | `GetAttributes` primeira / média quente | `pwsh` frio, mediana de 3 |
|---|---|---:|---:|---:|
| Placeholder | `0x00401620`, reparse + offline + recall-on-data-access | 1,834 / 0,301 ms | 10,195 / 0,404 ms | 428,290 ms |
| Controle | `0x00180026`, sem offline/recall | 0,402 / 0,102 ms | 7,694 / 0,215 ms | 427,270 ms |

Os flags ficaram iguais antes e depois, evidência de que a sondagem não hidratou a amostra nesta configuração. `fs.stat` retornou arquivo regular e `blocks=0` nos dois casos, portanto não distingue placeholder. Usar atributos de recall/offline em raiz reconhecida e tratar erro como estado indeterminado. Evitar abrir um `pwsh` no caminho crítico de cada foco. Preferir helper persistente ou binding nativo se a prova no OneDrive ativo passar.

**Repetição com sincronização ativa.** No Explorer, crie dois TXT descartáveis na raiz sincronizada e aguarde o upload. Em um, escolha **Liberar espaço** e verifique o ícone de nuvem. No outro, escolha **Sempre manter neste dispositivo** e aguarde o ícone verde. Rode `node spike/arquivos/s2-onedrive.cjs "C:\…\online.txt" "C:\…\local.txt"` e atualize o Explorer. O primeiro deve conservar nuvem e flags, inclusive após sondagens repetidas. Depois abra deliberadamente só o TXT de teste e repita a medição como controle positivo da transição. Manter download integrado fora da v1 até reproduzir com o provedor ativo. Até lá, abrir apenas arquivos previamente baixados e recusar estados indeterminados.

### Captura concorrente

Reprodução: `node spike/arquivos/s2.cjs` e `pwsh -NoProfile -File spike/arquivos/s2-sharing.ps1`.

- Arquivo de 512 KiB, versões A/B com hashes conhecidos. A leitura manteve o mesmo handle e colocou a gravação entre as duas metades. Gravação no lugar produziu **12/12 leituras misturadas em cada uma de duas rodadas**. Tamanho, identidade, `mtimeNs` e `ctimeNs` só rejeitaram 11/12 e 10/12, respectivamente.
- Com o gravador parado depois de escrever só a primeira metade, duas capturas consecutivas aceitaram o mesmo conteúdo misturado. O hash conhecido denuncia a mistura na fixture. No produto, o hash identifica os bytes e não comprova coerência.
- Substituição direta `rename(temp, original)` com leitor aberto devolveu `EPERM`. Com a variante em dois passos (mover o anterior e publicar o temporário), o handle leu uma versão completa antiga e a checagem de identidade do caminho rejeitou **12/12** publicações em cada rodada.
- Leitura .NET com `FileShare.Read` devolveu Win32 32 com escritor aberto e impediu escritor novo com o mesmo código. A substituição durante a captura devolveu 5. O leitor obteve `BBBB`, e depois de liberar o handle a troca publicou `CCCC`.

**Mudar no plano:** metadados servem para invalidar, não para garantir coerência. Usar handle Windows que compartilhe apenas leitura durante uma cópia curta, em I/O fora do main, e verificar a identidade do caminho antes de publicar. Em conflito, repetir com limite e manter a última revisão válida. Esse bloqueio breve interfere com salvamentos simultâneos. Ainda precisa testar Word, Excel e OneDrive reais. Se a política não funcionar nesses casos, mostrar o estado e pedir para salvar/fechar ou abrir uma cópia local.

### Exportação

- `wx` no nome final deu `EEXIST` e preservou o conteúdo anterior, inclusive quando o nome era um hard link. Escrever direto no nome final deixou conteúdo parcial visível.
- `wx` em diretório temporário no destino, escrita, `sync`, fechamento e publicação por `fs.link` preservaram as duas colisões. Falha `ENOSPC` injetada após a primeira escrita deixou o nome final ausente e zero temporários órfãos. O caminho feliz publicou só o conteúdo completo. O teste não esgotou o volume de verdade.
- `wx` sozinho seguiu uma junção dentro da fixture. A validação por `lstat` recusou a junção existente. O teste não fixa os ancestrais por handle e não cobre troca concorrente de ancestrais.

**Mudar no plano:** `wx` protege o temporário. Publicar completo com operação atômica sem substituição no mesmo volume e limpar staging abandonado ao recuperar. O hard link interno só demonstra essa publicação local. Para lançar, provar a primitiva no destino suportado, firmar por handle o diretório usado para criar/publicar/limpar e recusar fonte de proposta com links não admitidos. Cortar exportação em raízes sincronizadas, remotas ou redirecionadas até validar cada uma. A alternativa é oferecer destino local suportado no seletor.

## S3 · PARCIAL · Raiz extra nas sessões

`--version` e `--help` locais confirmaram Claude Code 2.1.332 e Codex CLI 0.172.0. As formas abaixo devolveram ajuda também com caminho contendo espaço e UUID fictício. Nenhuma sessão foi iniciada. O caminho era sintético e essa confirmação não envolve escrita.

| Provedor | Novo | Retomada |
|---|---|---|
| Claude | `claude "--add-dir=C:\Prova local\Arquivos"` | `claude --resume <uuid> "--add-dir=C:\Prova local\Arquivos"`; no modo unbound preservar `--continue` ou seletor |
| Codex | `codex --add-dir "C:\Prova local\Arquivos"` | `codex resume --add-dir "C:\Prova local\Arquivos" <uuid>`; também em `resume --last`, seletor e `fork` |

- Claude anuncia diretórios acessíveis. O modo de permissão continua decidindo se a edição é autorizada. Como `--add-dir` é variádico, colocar a raiz antes de outro flag conhecido ou no fim, conforme a estrutura do argv. Validar a forma com `=`, prompt posicional, `--` explícito e diretórios adicionais digitados pelo usuário no teste real. A ajuda, por si, não comprova como o prompt será interpretado.
- Codex anuncia diretórios adicionais graváveis. Injetar no escopo do subcomando em `resume`/`fork`. Preservar cwd, parâmetros de sandbox/approval e `--no-daemon`; só marcar a raiz como disponível com política compatível. Em particular, não promover silenciosamente uma sessão `read-only` para `workspace-write`.
- Implementação futura: raiz local validada fornecida pelo main a `prepareClaudeLaunch` e `prepareCodexLaunch` no launch direto de `wiring/launches.ts` e no preparador das invocações em `agent-invocation.ts`. Em Codex unbound, o subcomando vem de `plan.args`, então o preparador precisa preservar essa estrutura ao inserir a opção. O `reopen.ts`/boot produz a linha via `resumeLine` e passa pela invocação gerenciada. Recalcular a raiz na preparação, sem gravá-la no comando lembrado. Sessão anterior à mudança ou fora da invocação gerenciada recebe `work_root_not_granted` até reiniciar.
- Testes existentes: manter o caso sem raiz de `claude-launch.test.ts` que veta `--add-dir` e acrescentar casos com raiz para novo, UUID e unbound. Em `codex-launch.test.ts`, verificar argv completo com raiz antes do prompt e dentro de `resume`. Em `agent-invocation.test.ts`, cobrir precedência, diretórios extras do usuário, espaço no caminho, opção `--`, perfil somente leitura e argv lembrado sem a raiz injetada. Em `reopen.test.ts`/`auto-resume.test.ts`, verificar a criação da nova invocação, preservação da conversa e ausência de concessão antes do restart.

**Teste ao vivo após OK solicitado pelo Fable:** em cada provedor, usar um card com cwd distinto da raiz local e pedir criação e edição de um TXT inofensivo na raiz extra, com as políticas normais. Repetir em launch novo, resume por UUID e resume unbound. Conferir identidade, argv, escrita efetiva e se houve prompt. Em sessão já aberta, testar `work_root_not_granted` antes do restart e repetir depois. Se a escrita sem prompt falhar em algum caminho, limitar a edição aos caminhos provados ou informar a aprovação necessária na UI. Preservar leitura pelo CLI.
