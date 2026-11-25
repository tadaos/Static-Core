# Parecer Trello v3 — host e segurança

## 1. Escrita livre por card do canvas

- Na criação, o host oferece “Permitir edição neste quadro”. O clique concede até revogação as ações enumeradas para aquele nó, conta e ID de quadro. O painel do host permite desligar por ação e separadamente para componente e agentes. Vincular ao pacote e à definição das ações impede que uma atualização amplie o consentimento.
- No iframe, criar, editar ou mover chama diretamente a ponte da instância autenticada. Registrar o ator como componente do card. Um script também consegue chamar a ponte, portanto um clique alegado pelo iframe nunca prova autoria humana.
- Na CLI, `stcore component act` chega direto ao host. Derivar ator, workspace e geração da sessão, exigir aresta viva e concessão para agentes. Informar na criação que conectar outro agente lhe dará esse acesso. Remover a aresta corta seu acesso imediatamente.
- O host verifica no Trello o quadro do cartão, a lista de destino e a relação dos subobjetos com o cartão. Na criação verifica a lista antes do POST. Usar IDs canônicos e falhar fechado em erro. Depois das consultas e imediatamente antes do envio, revalidar instância, ator, concessão e contexto. Uma mudança concorrente no Trello ainda pode ocorrer entre consulta e escrita.
- Títulos, descrições e comentários entram como dados externos marcados `untrusted`. Um agente pode obedecer a uma instrução injetada mesmo assim. Limitar rajada e volume sustentado por ator, nó e quadro, inclusive entre agentes. Separar capacidades de envio a agentes e anexo a notas (§§23–24) do pacote de escrita Trello.
- Preservar diário por ator, nó, ação, alvo opaco, requestId e resultado, sem conteúdo ou credencial. Pedido idêntico recupera recibo, colisão de conteúdo falha. Queda após envio gera resultado incerto e exige reconciliação antes de nova tentativa.
- “Remover” arquiva por padrão. Oferecer desfazer para operações reversíveis, com estado anterior mínimo protegido e de curta duração, nova autorização de escopo e verificação de conflito. Exclusão definitiva tem concessão própria, por ator, desligada no preset e identificada como irreversível.

## 2. Contrato do executor

- Estender protocolo, manifesto, SDK e CLI com DELETE e parâmetros opcionais. Cada campo declara tipo, limite e destino único em path, query ou corpo. IDs de path seguem obrigatórios. Omitir campos ausentes, distinguir limpar de omitir e rejeitar edição vazia, campos extras, repetidos ou reservados.
- O host monta query com URLSearchParams e inclui método, rota, query, corpo e alvo na identidade canônica da operação. Criar usa POST /1/cards com idList obrigatório e nome tipado. Editar, mover, arquivar, restaurar e excluir têm contratos distintos, mesmo quando compartilham uma rota. Cada nova operação exige regra verificável de escopo no host.
- Conservar origem HTTPS declarada, proteção de destino/DNS, limites e bloqueio de redirects. Proibir URL, método, cabeçalhos, credenciais, corpo JSON livre e override de método fornecidos pelo chamador. Prévia sem escrita real. Falta de política de escopo impede a concessão permanente.

## 3. Configuração mínima

- Uma credencial Trello de leitura/escrita cifrada no host. Primeiro restringir o caminho autenticado de leitura a GETs, rotas e parâmetros explicitamente seguros. O host injeta a mesma credencial nessas leituras e no executor. Toda mutação passa pelo executor, inclusive chamadas originadas pelo iframe. Bloquear rotas de reflexão, override e destinos arbitrários também nas leituras.
- Uma vez informada a credencial e escolhido o quadro, um clique no host cria o nó com o preset revisado de leitura e edição. Exibir conta, quadro, atores e ações. Reservar o preset ao pacote de fábrica verificado pelo host. Cópias, importações e alegações de origem não o herdam.
- O token pode alcançar outros quadros da conta. A restrição local depende do executor e não sobrevive ao vazamento da credencial. Limitar a conta aos quadros necessários quando possível.

## 4. Migração v2

- Preservar leitura e negações existentes. A concessão antiga autorizava propor ações, portanto ativar execução permanente requer adesão explícita por nó. Reutilizar a seleção do quadro após resolver seu ID na conta escolhida.
- Com duas chaves, validar no host a identidade e a leitura do quadro com trelloWrite antes de oferecê-la como credencial única. Contas divergentes pedem escolha explícita. Com apenas trello, manter leitura e oferecer conexão de escrita. Falha de validação preserva a configuração anterior.
- Migrar referência e concessões consentidas em transação versionada e idempotente. Invalidar propostas antigas, preservar recibos e reconciliar envios incertos. Liberar a chave legada só depois de verificar a migração de todos os consumidores do segredo compartilhado.

## 5. Fatias e testes de aceite

1. Contrato e executor. Testes de DELETE, opcionais ausente/vazio/false, query codificada, rejeição de parâmetros extras, override, redirect e escrita via http.request com o token único.
2. Escopo e concessões. Testar criação com idList externa, movimento entre quadros, subitem alheio, revogação durante consulta, troca de conta/quadro/pacote, aresta removida, geração antiga e prévia. Em cada negativa, verificar zero mutações enviadas.
3. Fluxos e recuperação. Smoke pelo iframe e pela CLI para criar, editar, mover, comentar, marcar, arquivar e restaurar sem faixa. Cobrir exclusão definitiva com e sem concessão, undo após edição concorrente, texto com instrução injetada, rajadas, deduplicação concorrente e reinício após envio.
4. Preset e migração. Cobrir instalação nova, cópia/importação, zero/uma/duas chaves, contas divergentes, negações prévias, segredo compartilhado, falha antes do commit e segunda execução. Conferir ausência de segredos e texto nos recibos, logs e respostas de erro.
