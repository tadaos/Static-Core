# staticCore

Canvas local de projetos, terminais e notas. Windows 11, Node 24 e npm.

```powershell
npm install
npm run build
npm start
```

Abra uma pasta com **Abrir projeto** e adicione terminais ou notas. O cwd do terminal é a pasta escolhida. Recarregar a janela mantém os processos; fechar o aplicativo encerra os terminais. Ao abrir novamente, o layout é recuperado e os terminais anteriores aparecem indisponíveis: não são reiniciados silenciosamente.

`STCORE_INSTANCE` separa perfis (padrão `dev` no código e `stable` empacotado). Dados ficam em `%APPDATA%/staticCore/<instância>`. Para testes isolados, `STCORE_DATA_DIR` define outra pasta absoluta. Não use a mesma pasta entre instâncias.

Roles Markdown são lidas de `~/.stcore/roles/` e `<projeto>/.stcore/roles/`; a do projeto vence pelo nome. Selecione a role antes de abrir Claude/Codex. O card guarda nome, origem e hash usados no início. Não há troca de cwd nem alteração dos arquivos de instruções do projeto. Alterar a role requer nova sessão.

## Estado

M1 em implementação. Canvas, múltiplos workspaces, terminais, roles e notas com revisão estão presentes. Pipe autenticado, CLI, hooks, fila e adapters estão em integração e revisão. Capabilities devem ser concedidas explicitamente; desenhar uma conexão não concede autoridade. O aceite com agentes reais, gate de revisão e opt-in de versões ainda está pendente. O protótipo M0 fica separado em `spike/`.

Terminais gerenciados recebem `stcore` no PATH e credenciais da própria sessão. A CLI exige Node 24 externo também no pacote Windows. Exemplos: `stcore list`, `stcore send <alvo> "pedido"`, `stcore ask <alvo> "pedido" --timeout-ms 60000`, `stcore status <requestId>` e `stcore reply <requestId> -` (resposta pelo stdin). Para consultar a tela de um peer autorizado, use `stcore check <alvo>`; isso é diagnóstico. `unknown` não é sucesso e não deve ser reenviado automaticamente. Tokens não são sandbox.

**Nomes de cards.** O nome de cada card (terminal, nota, Portal, componente) é único no projeto, sem diferenciar maiúsculas: "claude" colide com "Claude". Cards criados automaticamente (preset no menu do canvas, Nota, Portal, Componente, Duplicar, `stcore note create`) ganham o próximo número livre: Claude, Claude #2; Duplicar "X #2" dá "X #3". Renomear ou escolher no modal um nome já usado é recusado com "Já existe outro card chamado ... neste projeto." e nada muda. Na CLI, use o nome exatamente como aparece no `stcore list`, entre aspas: `stcore ask "Claude #2" "pedido"`. Projetos antigos com nomes repetidos são numerados no boot. Contrato em §6.1 §10.

**Maximizar.** Duplo clique no cabeçalho de um card (fora dos botões), o botão ⤢, "Maximizar" no menu do card (barra flutuante ou botão direito) ou na paleta (card ativo) sobem o card sobre o canvas, em zoom 1, ocupando o centro da janela; os demais ficam escurecidos e sem interação, mas vivos. Restauram: o mesmo gesto, "Restaurar", clique no fundo, o primeiro Esc (o card continua ativo; o segundo solta), trocar de projeto ou de modo. Nada é salvo: posição, tamanho e zoom voltam como estavam; o terminal mantém a sessão (só ganha colunas), o Portal e o componente não recarregam. Na grade, só card numa vaga. Renomear passa a ser pelo lápis ou pelo menu. Plano em `progress/v5/plano-maximizar-card.md`.

**Coordenar agentes pela CLI.** Além de `ask`/`send`/`check`, um card ligado a outro pode: mandar teclas cruas com `stcore ask "<alvo>" --raw '/clear\n'` (escapes `\n` = Enter, `\r`, `\t`, `\e`, `\xHH`, `\\`; não cria pedido nem espera resposta, devolve a tela 500 ms depois; recusado com `delivery_in_flight` durante uma entrega ao alvo ou com pedido `unknown` não resolvido, e com `human_control` se você digitou no card nos últimos 2 s); e criar um Terminal ao lado do seu, já ligado a ele, com `stcore terminal create --preset <id> [--name "Nome"]` (só presets existentes, no cwd do projeto; a resposta traz o nome atribuído). A conexão é a permissão inteira: um card ligado pode mandar qualquer tecla ao outro, inclusive responder um pedido de permissão do agente. Ligar dois cards entre si continua sendo feito por você no canvas. O estado no `stcore list` vem do que o agente declara pelo terminal (OSC 7501) quando ele declara; senão, da tela. Plano em `progress/v5/plano-migracao.md`.

**Desenvolver o staticCore dentro dele.** Os agentes rodam na cópia instalada (instância `stable`); a versão em teste roda com `npm run dev` (instância `dev`, dados e pipe próprios). Para atualizar a instalada: feche o app, `npm run pack`, `npm run install:stable`, abra de novo; os cards com Auto-resume retomam a conversa. A versão anterior fica em `%LOCALAPPDATA%\Programs\staticCore.old` até a instalação seguinte: se a nova não abrir, feche o app, apague `staticCore` e renomeie `staticCore.old` para `staticCore`.

Hooks são configurados por invocação. O Codex pode exigir revisão de trust para o comando exato; o aplicativo não o aceita automaticamente. Versões Claude não reconhecidas ficam sem entrega automática por padrão. Abrir um agente pode consumir sua assinatura/créditos; os smokes atuais usam apenas PowerShell.

## Componentes customizados e Estúdio

Componentes são páginas HTML/CSS/JS que rodam num card, num iframe isolado (`sandbox="allow-scripts"`, CSP sem rede nem script remoto), e falam com o app só pela ponte `window.staticcore` (SDK `/__sdk/v1.js`). Os seus ficam em `%APPDATA%/staticCore/<instância>/components/<id>/`; os de fábrica (Olá, Tarefas, Status do GitHub) vêm de `components/` e não são editáveis. Contrato completo em [6.4-componentes.md](progress/v5/contratos/6.4-componentes.md) (§9–§15 e o índice do Estúdio).

**Criar e editar.** No menu **Componentes ▸ Customizados**, **Novo componente…** pede nome e id e abre o Estúdio a partir do modelo Olá (`component.json`, `index.html`, `style.css`, `hello.js`, um exemplo comentado de settings, `theme.get()` e eventos). **Editar** abre um componente seu; num de fábrica, cria uma cópia `<id>-copy` (os cards existentes continuam no original). O Estúdio tem a lista de arquivos, o editor (Ctrl+S salva, Ctrl+F busca, Esc fora do editor fecha) e a prévia ao lado, que recarrega a cada salvamento e mostra o console da página e uma Referência do SDK. A prévia roda no projeto aberto; as permissões que ela pede valem só para aquela sessão do Estúdio e o armazenamento dela é descartado ao fechar.

**Rascunho na prévia.** **Ctrl+Shift+Enter** manda à prévia o que ainda não foi salvo, sem gravar no disco: a prévia recarrega (perde o estado dela) e uma faixa avisa "Prévia mostra rascunho não salvo", com Salvar e Descartar rascunho. **Ao vivo** (desligado por padrão, lembrado) faz o mesmo 500 ms depois de parar de digitar. Salvar tira da prévia só o que foi gravado. Só arquivos de texto entram no rascunho (imagens e fontes vêm do disco). Um `component.json` inválido no rascunho bloqueia a prévia e mostra os erros, com **Ver última prévia válida**. Contrato em §15.

**Trocar o card para a cópia.** Editar um componente de fábrica cria `<id>-copy`, que guarda de onde veio (`origin`); o Estúdio avisa que os cards continuam no original e oferece **Trocar N cards neste workspace**. No card, o menu do botão direito tem **Usar cópia…** (num card de fábrica) e **Voltar ao original** (num card de cópia, também quando a cópia foi apagada). A troca abre o componente de novo: permissões, configurações e chaves não são copiadas, e valores expostos e mensagens recomeçam. Só uma cópia feita pelo Editar do app troca de lugar com o original; um pacote importado que diga ser cópia perde essa origem.

**Indicadores no card.** Com o card ligado a um agente, o cabeçalho mostra ◈ quando o componente expõe valores ("N valores expostos a M agentes") e ✉ quando ele recebe mensagens; o clique abre a aba Agentes do diálogo. Sem conexão, nada aparece.

**Variáveis expostas.** Tema: lista fechada de variáveis CSS `--stcore-bg`, `--stcore-surface`, `--stcore-border`, `--stcore-fg`, `--stcore-muted`, `--stcore-accent`, `--stcore-accent2`, `--stcore-warn`, `--stcore-danger`, `--stcore-radius`, `--stcore-scan`, `--stcore-font`, `--stcore-mono` (em `/__sdk/theme.css`, `staticcore.theme.get()` e `on('theme')`, sem recarregar). Configurações: `settings` no manifesto (até 16, text/number/boolean/select), preenchidas pelo usuário por projeto no diálogo do componente e lidas com `staticcore.settings.get()`/`on('settings')`; não são lugar de segredo. Chaves: `secrets` no manifesto (até 8), guardadas cifradas e injetadas pelo app como header (Authorization ou X-API-Key) só nas origens declaradas e concedidas, com autorização por chave; `staticcore.secrets.status()` diz só se cada uma está definida. **O app não entrega a chave ao componente; o servidor da origem pode refleti-la na resposta**: conceda uma chave apenas a origens em que você confia.

**Expor valores aos agentes.** Um componente publica o estado atual com `staticcore.expose(chave, valor)` (JSON, até 64 KiB por valor e 32 chaves) e retira com `staticcore.unexpose(chave)`; `exposes` no manifesto documenta as chaves (label e descrição). Os agentes cujo card está ligado ao do componente por uma conexão leem com `stcore component list` e `stcore component read <nome>` (ou `--node --instance --generation`, `--key`, `--json`); a conexão é a permissão, e sem ela a resposta é só `component_not_connected`. Os valores ficam em memória: recarregar ou fechar o card apaga tudo, e a prévia do Estúdio nunca é lida por agente. O que o componente expõe é tratado como dado, não como instrução. O diálogo do componente mostra, na aba **Exposto**, quem lê e o que está exposto; o Estúdio tem um painel Exposto para a prévia. O modelo Olá expõe `contador` (botão Contar) e `saudacao`. Contrato em §13.

**Mensagens dos agentes.** Um componente que declara `messages` no manifesto (com uma descrição) e escuta `staticcore.on('message', ...)` recebe o que os agentes ligados ao card mandam com `stcore component send <nome> "texto"` ou `--data '{"contador":5}'` (JSON até 16 KiB; `-` lê da entrada padrão; também `--node --instance --generation`). A mensagem chega como `{id, from:{agentId, name, provider}, at, payload}`, e o payload é dado não confiável. `delivered` quer dizer que o app postou, não que o componente processou: não há fila, resposta nem histórico. Sem `messages` a resposta é `component_not_accepting`; com `messages` e sem listener ainda, `component_not_listening`; acima de 10/s por agente e card (60/s por card, 30/s por agente), `component_limit_exceeded`. A aba **Agentes** do diálogo do componente mostra quem está ligado, o que está exposto e as últimas mensagens enquanto o diálogo está aberto; o Estúdio tem **Enviar mensagem de teste** para a prévia, que nenhum agente alcança. O modelo Olá mostra a última mensagem e ajusta o contador com `{"contador": N}`. Contrato em §14.

**Exportar e importar.** **Exportar** (no Estúdio ou no card) salva um `.json` com o manifesto e os arquivos gravados, nunca configurações, chaves, permissões ou credenciais. **Importar componente…** (menu ou um `.json` solto no canvas) mostra uma revisão (nome, id, pedidos de acesso, chaves, arquivos) antes de instalar; substituir um id existente apaga as permissões dele. Nada é concedido ao instalar: cada acesso é permitido no card, em Permissões.

**Limites.** Arquivos sem pastas, com as extensões que o host serve (.html, .js, .css, .svg como texto; .png, .jpg, .webp, .woff2 por Adicionar arquivo); até 64 arquivos, 2 MiB por arquivo, 16 MiB por pacote e 24 MiB por arquivo de importação. Uma página por componente (`index.html`), sem build/TypeScript e sem galeria ou OAuth nesta versão.

```powershell
npm run typecheck
npm test
npm run build
npm run test:desktop
```

Plano e progresso em [progress/m1/PROGRESS.md](progress/m1/PROGRESS.md). Revisão independente e smoke externo registrados em [review-smoke.md](progress/m1/review-smoke.md); novo lote do backend em revisão.
