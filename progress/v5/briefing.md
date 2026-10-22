# staticCore: briefing do produto (2026-10-22)

Texto do usuário, na íntegra, que reinicia o planejamento (Plano v5). É a referência de produto; o plano e os lotes derivam daqui.

## O que o usuário quer (texto do usuário)

Static Core - Meu orquestrador de agentes:

StaticCore nasce das limitações do Maestri quanto ao uso de diferentes workspaces no plano gratuito + a minha vontade de ter componentes customizaveis dentro do sistema.

O que eu gosto no Maestri: A forma com que criamos os componentes/módulos funciona muito bem para mim: Seleciono o componente nesse menu flutuante, seleciono a área dele no canvas infinito e um modal de opções surge para eu poder definir algumas opções. O componente de terminal tem 5 opções principais, sendo elas: Claude, Codex, OpenCode, Antigravity e Shell, selecionar qualquer uma que não seja o Shell altera o valor da input de nome para o terminal para o agente selecionado e o valor da input de "inicialização do terminal" para uma chamada ao agente, podendo alterar essa input, por exemplo, eu tenho um terminal que inicia com o comando "claude --model opus --advisor opus", isso funciona muito bem e prefiro que continue assim. Além disso, ao abrir o sistema, o maestri tenta sempre utilizar um --resume para continuar a conversa da sessão passada, muito útil e gostaria de manter. A interação entre os componentes também é simples e efetiva, ao clicar em algum componente, ele fica "ativo" com uma borda azul, só assim eu como usuário posso interagir com esse componente, isso também habilita outro menu flutuante que me dá opções diferentes para cada componente, sendo a mais importante provavelmente a opção de conectar eles. Os outros componentes simples no Maestri também são muito úteis, sendo Notas e Portal os que eu mais utilizo, notas é um visualizador de Markdowns que eu e os agentes conectados podemos ler e escrever livremente, e o portal é um navegador que os terminais podem utilizar para testar os sistemas. No geral, essas interações dentro do Maestri funcionam muito bem e prefiro que se mantenham assim.

O que eu não gosto do Maestri: A versão gratuíta só permite um workspace, péssimo para organização, péssimo para trabalhar em múltiplos projetos. Os componentes existentes, embora úteis, são simples e pouco customisáveis, gostaria de poder criar um componente onde eu possa visualizar métricas de uso, componentes customizaveis para integrar com serviços externos, visualizar tickets de jira, histórico do git, uso de contexto das IAs e qualquer outro tipo de coisa que eu possa imaginar. Maestri é engessado demais nesse quesito e eu quero poder adicionar uma identidade própria no meu sistema.

O sistema de canvas infinito é extremamente útil, mas as vezes eu queria ter algo mais simples, poder trocar para um modo onde só encaixo os terminais (ou qualquer outro tipo de componente) em quadrantes na tela.

## Decisões do usuário (2026-10-22, respondidas ao Fable)

1. **Entrega entre agentes: digitar no terminal como base.** Estilo Maestri: colar na caixa do agente quando a tela está ociosa. Funciona desde o primeiro segundo e para OpenCode/Antigravity. Hooks, quando existirem (Claude, Codex), só confirmam a entrega e trazem o id da sessão. Sem turno de bootstrap.
2. **Componentes customizados: HTML/JS em iframe isolado com ponte.** Cada componente é uma pasta com `index.html`; a ponte `staticcore` dá dados do app (agentes, contexto, git, workspace), armazenamento e HTTP autorizado.
3. **Auto-resume ao abrir: sim, para todos os terminais.** Cada terminal salvo volta com seu comando + resume da última conversa; opção por componente para desligar.

## Leitura do Fable (onde o plano anterior se perdeu)

O Plano v4 partiu do canal seguro entre agentes e cresceu para dentro (hooks, fila, trust por versão, bootstrap, versões testadas). Quase nada disso está no texto acima. O produto descrito é de superfície: criar, ativar, conectar, mostrar. O L4.4 "terminal primeiro" foi implementado como "o agente é um comando digitado no shell" e removeu os presets; o usuário quer o modal do Maestri com presets que preenchem nome e comando editáveis. O que existe por baixo (card = pwsh, agente = comando, prefill, Reabrir/Continuar, notas, conectar = permitir, stcore) continua útil; a camada visível volta a ser a do Maestri e o centro do plano passa a ser componentes customizados e Portal.
