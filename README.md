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

Hooks são configurados por invocação. O Codex pode exigir revisão de trust para o comando exato; o aplicativo não o aceita automaticamente. Versões Claude não reconhecidas ficam sem entrega automática por padrão. Abrir um agente pode consumir sua assinatura/créditos; os smokes atuais usam apenas PowerShell.

```powershell
npm run typecheck
npm test
npm run build
npm run test:desktop
```

Plano e progresso em [progress/m1/PROGRESS.md](progress/m1/PROGRESS.md). Revisão independente e smoke externo registrados em [review-smoke.md](progress/m1/review-smoke.md); novo lote do backend em revisão.
