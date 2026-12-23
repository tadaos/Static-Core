# Plano de usabilidade (2026-12-22)

Origem: pesquisa de opinião de usuários sobre T3 Code, Orca, Conductor, Maestri, apps de canvas, orquestradores paralelos, painéis de conversa e ferramentas para não-devs (2026-12-21), mais as decisões do usuário sobre cada achado. A evidência é fraca em volume (sem Reddit; Maestri com pouca amostra); as decisões abaixo são do usuário.

Diagnóstico do usuário: o staticCore virou um emaranhado de coisas que não conversam bem. Meta: ferramenta boa de trabalho para devs e para quem quer pôr IA no fluxo de trabalho.

## Objetivos

- **O1. Um card de agente faz a maior parte do trabalho.** O agente principal invoca outros agentes, inclusive de outro provedor, quando precisar. Vários cards continuam possíveis para acompanhar trabalhos em paralelo.
- **O2. Estado confiável.** De relance: trabalhando, esperando o usuário, terminou, falhou, desconhecido.
- **O3. Uma lista do que precisa do usuário**, fora do canvas, que pode zerar.

## Tarefas

Ordem sugerida dentro de cada bloco. "Investigar" quer dizer ler o código antes de prometer o desenho.

### A. Card de agente: leitura
- **A1. Três vozes distintas**: resposta ao usuário, raciocínio e pedido de input têm aparência própria. Raciocínio discreto, mas visível por padrão (é onde se pega o desvio).
- **A2. Texto do agente nunca dobrado.** Só ferramentas dobram.
- **A3. Ferramenta em uma linha** com verbo e alvo ("Leu `src/x.ts`"); repetições agrupadas mantendo os nomes; saída ao expandir; erro sempre aberto.
- **A4. Indicador de estado fixo** no card (O2), vindo do motor, incluindo subagentes ativos.
- **A5. Pedido de input e aprovação na linha da conversa**, sem modal, com o comando ou diff real.

### B. Card de agente: controle
- **B1. Permissões à vista.** Hoje a opção está escondida.
- **B2. Bug: permissão só vale depois de reiniciar o app** (relato do usuário em 2026-12-21). Investigar e consertar.
- **B3. Três jeitos de mandar mensagem**: enfileirar (espera o turno), enviar agora (redireciona o turno) e comentar sem parar a tarefa (como o `/btw` do Claude Code). Fila visível e editável. Investigar o que o motor oferece.
- **B4. Medidor de contexto** melhor no rodapé, com ação de zerar o contexto.
- **B5. Trocar modelo e esforço** com facilidade, no próprio card.

### C. Agentes que chamam agentes
- **C1. Agente principal invoca outro provedor** (O1). Investigar o que o staticRelay já tem.
- **C2. Subagentes e sessões invocadas visíveis**: ver no que cada um trabalha, a partir do card pai.
- **C3. Delegação confiável**: investigar por que o T3 Code não sofre do problema relatado no Maestri (agente usa subagente próprio em vez do card ligado) e o que disso já existe no staticRelay ou no staticCore.

### D. Atenção do usuário
- **D1. Caixa de entrada que zera** (O3): lista de cards que precisam do usuário, clicável até o card, com "concluir". Funciona sozinha; integra com o componente Trello quando ele existir no workspace.
- **D2. Notificação push desligada por padrão.**
- **D3. Agente envia um push quando o usuário pedir** (ferramenta do agente).

### E. Revisão
- **E1. Componente Git com diff para revisão**: painel de diff com comentário por linha enviado ao agente. Continua o plano GT (GT1 a GT3 prontos).
- **E2. Visualizador do Office mostra o documento completo.**
- **E3. Plano antes de executar**: as notas já cobrem; avaliar se falta um atalho (o agente escreve o plano numa nota ligada antes de começar).

### F. Peso e canvas
- **F1. Descarregar cards fora de uso** para poupar memória e CPU.
- **F2. Medidor por card**: PID, CPU e RAM; agregado por workspace.
- **F3. Organização do canvas infinito**: além do modo grade, formas de arrumar um workspace que cresceu (a definir).
- **F4. Visão geral por projeto**: já existe com o canvas; avaliar melhorias junto com F3.

### W. Worktrees
- **W1. Worktree sem atrito**: criar um worktree (pasta e branch novas do mesmo repositório) ao abrir um card de agente ou terminal, para trabalhar em mais de uma feature ao mesmo tempo; listar e remover pelo app; o componente Git mostra em qual worktree cada card está.

### G. Não-devs (regras aceitas, sem tarefa própria ainda)
Pasta de trabalho explícita, plano antes de executar, erros em linguagem comum, conexões por login guiado. Comandos destrutivos ficam por conta do usuário: sem trava nova.

## Estado em 2026-12-22

Tudo implementado em código e revisado; nada testado na tela pelo usuário ainda.

- Feito: A1–A5, B1–B5, C1–C3, D1–D3, E1–E3, F1–F4, W1.
- Linhagem: botão no cabeçalho do card de agente com o histórico permanente do que ele invocou, em árvore, derivado do estado do motor (contrato 6.7). Em código, com testes da derivação; falta revisar e ver na tela.
- Conversas por card (contrato 6.10): a conversa é do projeto e sobrevive ao card; um card tem várias, mostra uma, e várias trabalham ao mesmo tempo; mover, abrir num card, excluir. Base em código com testes (modelo, operações, credencial por conversa, roteamento); falta a interface (lista no card, histórico do projeto, diálogo ao fechar), a revisão e ver na tela.
- Agentes em terminais removidos (2026-12-23): entrega por tela, hooks, sessões e retomada, presets, roles, skills instaladas e a CLI como identidade de um terminal. O card de terminal é só terminal; o card de agente lista, lê, digita e espera comandos num terminal ligado (6.7). Cards antigos abrem como terminais simples (6.1). Smoke refeito com um card de agente no lugar do agente falso. Em aberto: propor edição de arquivo, abrir terminal e apagar nota não existem para o card de agente; tabelas sem uso ficaram no banco.
- Limites conhecidos, nos contratos 6.7, 6.8 e 6.10:
  - o que um subagente nativo do CLI faz depois do fim do turno aparece só como ação atual, e só o Claude relata subagentes (staticrelay 0.20);
  - um Codex em sandbox consegue ler o userData do app e obter o token de qualquer card (grupo `CodexSandboxUsers`);
  - a configuração do repositório é conferida antes de cada operação de worktree, não durante.
- Backlog: Revisão visual: janelas e painéis abertos dentro de um card se confundem com o próprio card (pedido do usuário em 2026-12-22).


## Decisões já tomadas
- Terminais continuam no canvas. O que sai, depois do aceite real do card de agente, é a camada que trata o terminal como agente (entrega por tela, hooks, auto-resume).
