# Revisão F1 · Arquivo · main

## Entrega

- `packages/protocol/{index,file}.ts` e `src/preload/index{,.test}.ts` definem o nó, os estados, os IPCs e as mensagens da prévia.
- `src/main/{database,database.test,store}.ts` e `src/main/wiring/{files,ipc-workspaces,note-events}.ts` ligam a migração v15, o seletor, Localizar, as ações do Explorer e o ciclo de vida do card ao layout.
- `src/main/files/{paths,records,service,snapshots,windows-copy,views}.ts` e os testes `files.test.ts` e `views.test.ts` cobrem captura, snapshots, vigia, validação de caminho e sessão da prévia.
- `src/main/{index,webview-attach}.ts`, `src/main/portal/views.ts` e `src/main/wiring/{portal,components}.ts` ligam o autorizador único da janela com tickets por tipo.

## Verificação

- Typecheck e 87 testes Vitest direcionados em 15 arquivos. O teste real do helper Windows confirma a recusa com gravador aberto e a cópia com acentos após liberar o handle.
- Pacote Windows com perfil descartável, um Portal servido por HTTP local, um TXT e um PDF em quatro processos distintos contando o canvas. Verificados o desenho do PDF, a busca e a navegação do TXT, o bloqueio de conexão externa, popup e leitura de outra view, e a troca de revisão após alteração do original.
- No mesmo cenário, o timeout encerrou uma prévia travada e um OOM de heap encerrou a prévia reaberta. O PDF e o Portal continuaram respondendo. O teste de OOM usou 96 MiB de old space somente na execução de teste.

## Contrato e pendências

- A versão final do contrato explicita que a troca de formato exige nova reserva mesmo com hash idêntico. O main já revoga nessa troca. Na revisão do card do Opus, o efeito de reserva ainda depende do hash e precisa incluir o formato para esse caso.
- No fallback, o hash identifica os bytes capturados e o estado `unverified` sinaliza a ausência da garantia de `FileShare.Read`. O fallback Windows fica restrito ao volume do sistema.
- O pacote confirmou o aviso de Localizar para conteúdo diferente, o caminho enviado às duas ações externas e a remoção do card, com diálogos e shell simulados. O ensaio manual dos diálogos e dos aplicativos externos e a medição de um teto total de memória por prévia ficam pendentes.
