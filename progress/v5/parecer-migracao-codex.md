# Parecer Codex — segurança e backend (2026-11-11)

Favorável a R/S/T com ajustes; U exige recuperação; adiar E. Leitura estática; logs/smoke não validados.

## Conferência e erros de fato
- Dispatcher não expõe raw/connect/terminal.create; session-services só cria notas entre esses cards.
- D70 procede: targetVisibility usa observer + settled; cliVisibility já expõe `reported` separado (D73).
- Entrega procede: delivery/host.ts usa adapter, estabilidade e controle humano; não usa reported.
- Corrigir S.1: reported não tem geração própria de agente. terminals.ts guarda estado no PTY;
  agentTerminal troca a geração da Inspection pela da invocação, mas conserva o reported do shell.
  Logo, “relato da geração atual” não prova que o agente atual emitiu aquele relato.
- T.1/T.4 precisam distinguir caminhos: terminal:create salva node e retorna startup ao renderer;
  não anuncia `{added}` como store.createNote. Reutilizar só o handler não publica card/aresta pela CLI.
- O limite padrão de 12 PTYs vivos existe em Terminals; startup pode falhar após criar/salvar o card.
- installStable recusa por NOME de imagem, não por identidade da instalação; outra cópia pode bloquear.
  stable/dev têm defaults separados; STCORE_INSTANCE/STCORE_DATA_DIR podem sobrepor o isolamento.

## 1. R.4: recusa basta com exclusão mútua por card/PTY desde antes da inspeção/prefill,
compartilhada por host, pumpShell, startup e raw; verificar um boolean após o primeiro write é tarde.
Host aguarda entre amostras/writes; raw não altera humanInputRevision e passa invisível aos guards.
Requests.inFlight conta só pending/confirmed: não serve como trava de colagem/Enter.
Após falha parcial/unknown, texto pode continuar no composer: impedir raw que o submeta sem resolução.
Após confirmação, raw pode interromper a resposta: não atribuir a tela resultante ao ask original sem
registrar a intervenção. Não colocar Ctrl-C atrás do turno inteiro na fila: perderia sua utilidade.
Revalidar vínculo, execução e geração no write; limitar bytes decodificados e também o frame de entrada.
Raw amplia check/ask para controle de UI: pode aceitar permissões, cancelar trabalho ou executar shell;
4 KiB/NUL não impedem isso. Exige capacidade explícita de controle, não apenas aresta de leitura/envio.

## 2. T.2: ligado aos dois basta?
Não para preservar a autoridade atual: C ligado a A/B passa a conceder A↔B sem decisão do usuário.
Isso é delegação de permissão, inclusive de check/raw; exigir capacidade explícita de coordenador
ou concessão prévia para criar arestas. “Ou é um deles” deve dispensar só a ligação consigo mesmo.
Validar ambos como Terminais do mesmo workspace, sem autoaresta; conferir e salvar atomicamente.
Terminal create também concede execução local/consumo global e acesso ao novo agente: restringir a
presets existentes autorizados, cwd do workspace, sem env/comando arbitrários ou herança de arestas.
Não herdar tokens do pai; criar credencial própria. Retornar IDs e startup, tornar retries idempotentes.

## 3. S.1: error e relato velho
Error não significa disponível: mostrar erro explícito; não usá-lo como autorização de entrega.
Invalidar relato em fim/troca/início de invocação e retorno ao prompt, além de clear/novo PTY.
Associar emissão à execução e sequência; OSC é saída não autenticada, qualquer programa pode emiti-lo.
Manter precedência de menus; blocked/auth precisa motivo próprio, não virar escolha genérica.

## 4. E agora? Só S; logs vizinhos não provam causalidade: observar uso real com binding/seq por turno.
Idle anterior ao envio não pode concluir ask novo: exigir confirmação e evidência posterior de ciclo
daquele turno. Preservar guards de permissão, pausa, draft, geração e Enter, não apenas composer.

## 5. U.2: update destacado
Agente ganharia interrupção global, inclusive outros workspaces. Restringir autoridade de update.
Destacado/unref não garante sobreviver ao encerramento da árvore Windows: testar o helper real.
Pedir shutdown gracioso de PID/instalação exatos (wireShutdown preserva fila/resume); não taskkill por nome.
Helper fora da pasta substituída, sem token herdado; validar pacote completo ANTES de encerrar o app.
Usar lock de update, timeout, log durável, ambiente stable explícito e impedir reabertura durante swap.
installStable tem staging/rollback do rename, mas apaga .old antes de provar boot saudável: conservar
versão anterior até health check e prever recuperação manual. Auto-resume não restaura processos em curso.

## 6. O que falta para o trio?
Contratos de capacidades/revogação e testes de concorrência raw×entrega×startup, troca de agente,
retries de create/connect e recuperação de update; IDs estáveis e fila/reply sem duplicação no restart.
Smoke real do trio em stable/dev simultâneos, incluindo bloqueio humano e falha parcial de startup.
