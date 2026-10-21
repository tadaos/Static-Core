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

M1 em implementação. Canvas, múltiplos workspaces, terminais, roles e notas com revisão estão presentes. Conexões são somente visuais nesta etapa. O contrato de pedidos e a classificação de saída do PTY estão implementados e testados no backend. CLI, hooks, dispatcher e delegação entre agentes ainda não estão integrados no app. O protótipo M0 fica separado em `spike/`.

```powershell
npm run typecheck
npm test
npm run build
npm run test:desktop
```

Plano e progresso em [progress/m1/PROGRESS.md](progress/m1/PROGRESS.md). A revisão independente permanece pendente enquanto os agentes revisores estiverem indisponíveis.
