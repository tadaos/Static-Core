# Parecer do Opus: Estúdio de componentes (renderer/UX), 2026-11-07

## 1. Prévia sem nó salvo
- Hoje o `node()` (`wiring/components.ts:33`) exige um card salvo no layout. Proposta: caminho próprio no main, `studio:reserve(componentId)`, que devolve uma instância guardada num mapa `previews` separado de `cards`. O `owned()` aceita `{kind:'preview', instance}` só a partir do webContents da janela, e só uma prévia vive por vez (cada reserve destrói a anterior). A validação do layout fica como está.
- **Risco de UX:** cada vez que o usuário salva o `component.json`, o `manifestHash` muda. Isso pede todas as permissões de novo, na prévia e nos cards abertos (que vão para a fase `manifest`), e editar manifesto vira um loop de diálogos. Proposta: as concessões da prévia valem só para a sessão do estúdio, ficam em memória e somem ao fechar. As do workspace continuam exigindo revisão.
- **Rascunho em memória:** não no v1. A prévia atualiza só ao salvar. "Recarregar ao digitar" gravando no disco é pior: o watcher recarregaria a cada 500 ms os cards reais do mesmo componente, que perdem o estado. Se o rascunho entrar depois, a forma é uma camada em memória que o handler do protocolo consulta só para a instância de prévia (T2b, opcional).

## 2. Secrets (lado UI; o resto é do Codex)
- O formato de `inject` basta. Aceitar o risco de reflexo, com um aviso fixo na aba Chaves ("o servidor da origem pode devolver a chave na resposta"). O campo da chave só aceita escrita e mostra apenas o estado definida/não definida.
- **Lacuna:** a aba Configurações não pode depender do `proof` da instância conectada, como o `ComponentGrants` depende hoje. Settings é por (componentId, workspace) e precisa ser editável com o card falhando ou desconectado.

## 3. CodeMirror 6 vs textarea
- CodeMirror 6, carregado por `import()` dinâmico num chunk separado: o arranque não paga os ~300 KB. Sem Monaco (exige workers e afrouxar o CSP). O textarea perde indentação, busca e destaque.
- **Cuidados:** tema do editor feito a partir dos `--sc-*`. Teclado dentro do modal sob `nokey`: Ctrl+S, Tab, Esc e Ctrl+F não podem vazar para os atalhos do canvas ou dos terminais. Esc fecha o modal só fora do editor.
- Erros do zod em linha precisam do mapa de caminho → linha do JSON (`jsonc-parser`). Sem esse mapa, mostrar só o caminho na Referência.

## 4. JSON vs zip
- JSON. O base64 só incha binários (+33%), o que cabe nos 16 MiB.
- Na importação, antes de instalar, mostrar uma tela de revisão: nome, ícone, o que ele pede (`requests`, origens http, `secrets`) e a lista de arquivos.
- Arrastar sobre o canvas tem de ser checado contra os handlers de drop que já existem (`useDropTarget` e drops de arquivo em terminais); senão, fica só o "Importar…".

## 5. O que falta ou está errado
- **Console da prévia:** o iframe é sandbox com origem opaca, então erros JS somem. Em modo prévia, o SDK deveria repassar `error`, `unhandledrejection` e `console.*` pela ponte para um painel de console no estúdio. Sem isso, a prévia ao vivo serve pouco. Entra em T1/T2.
- **Edição externa:** um agente editando a pasta pelo disco é um caso central. Com o buffer limpo, o editor recarrega o arquivo; com mudanças não salvas, mostra um aviso de conflito (manter o meu / recarregar). Também confirmar ao fechar com arquivos sujos.
- **Tamanho da prévia:** presets (o `defaultSize`, pequeno, grande) para ver o componente no tamanho de card, além do redimensionável livre.
- **Binários:** png e svg não abrem no editor. A lista mostra miniatura, e adicionar arquivo é pelo seletor. Criar e renomear arquivo valida a extensão no renderer antes do IPC.
- **"Editar" de fábrica cria `<id>-copy`:** os cards existentes continuam no original. O estúdio precisa dizer isso, e talvez oferecer "trocar este card para a cópia".
- **Foco:** o iframe da prévia fica sem o `Shield`, mas precisa da mesma regra de Esc que devolve o foco.

## Divisão de tasks
- Dividir T3 em T3a (moldura, lista de arquivos, CodeMirror, abas, salvar, sujo/conflito, scaffold) e T3b (prévia, presets de tamanho, console, Referência com amostras do tema). T3b depende da instância de prévia do T2 e do repasse do console no T1.
- T4 separa Configurações e Chaves (sem `proof`) das Permissões (com `proof`). A tela de revisão da importação vai para T4.
- T5: o smoke precisa dirigir o CodeMirror (digitar no `.cm-content`, Ctrl+S, esperar o reload da prévia). Prever um gancho de teste.
