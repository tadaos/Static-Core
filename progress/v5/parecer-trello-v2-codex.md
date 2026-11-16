# Parecer Trello v2 — Codex (2026-11-16)
Base: rascunho v2, plano/parecer v1, contrato 6.4 §19 (em progress/v5/contratos),
main/components: agents, agent-reads, messages, api, http, credentials e exposed-view.
Recomendação: infraestrutura genérica de aprovação; execução inicialmente restrita a três operações Trello.

## Desenho mínimo seguro (prioridade alta, custo G incluindo host e recuperação)
- Manifesto declara ações tipadas e referência a executor conhecido do host; declaração pede autoridade, não concede.
- Primeiro executor: comentar, mover para lista e definir checklist como marcado/desmarcado; sem toggle.
- Host constrói método, origem, caminho e corpo; não recebe URL, script ou template HTTP arbitrário para executar.
- UI, fila limitada, estados e recibos são genéricos; validação semântica Trello fica no adaptador fechado.
- Uma DSL genérica de receitas de rede aumenta custo e superfície; cortar da primeira entrega.
- Token write separado do read, cifrado e exclusivo do executor; nunca elegível à injeção de http.request.
- Dois secrets comuns na mesma origem NÃO resolvem: hoje http.request injeta por origem, sem limitar operações.
- Manter token read atual no HTTP genérico; negar write na prévia; falta/revogação de write falha antes do envio.
- Agente propõe diretamente ao host por rota autenticada; messages pode continuar para leitura, sem conceder escrita.
- Ator vem da sessão autenticada: workspace, agentId e geração, associado ao card atual; nomes/provider são rótulos.
- Não reconstruir autoridade de from copiado pelo iframe: o envelope atual não é autorização reaproveitável.
- Validar aresta, instância/generation/hash, ação concedida e escopo de conta/quadro/listas guardado no host.
- Seleção em settings/IDs enviados pelo iframe não constitui esse escopo; revalidar pertencimento no serviço.
- Proposta imutável guarda parâmetros canônicos, ator, alvo, credencial/versão e estado esperado da tarefa.
- Diálogo confiável mostra agente, conta/quadro/card, texto integral ou destino e mudança de checklist exata.
- Aprovação com validade curta, vinculada ao digest da proposta, consumida atomicamente antes do efeito; nunca ao iframe.
- Rechecar autoridade após awaits e antes do envio; mudança relevante de alvo/estado exige nova prévia/aprovação.
- Revogação, troca de conta/quadro/pacote ou geração invalidam pendências; cancelamento não desfaz envio ocorrido.
- Idempotência: chave por ator+geração+instância+pedido e digest; mesmo pedido retorna recibo, conteúdo diferente recusa.
- Diário durável mínimo antes do envio evita repetir após reinício; limitar retenção, sem token nem corpos crus em logs.
- Estados: pendente, negado/expirado, enviando, confirmado, falhou sem envio, resultado incerto; delivered só entrega.
- Timeout/queda após envio vira incerto, sem retry automático, sobretudo comentário; reconciliar antes de nova tentativa.
- Não prometer exactly-once remoto; leitura posterior pode confirmar estado, sem provar autoria de mudança concorrente.
- “Aprovar sempre”: cortar da v2 inicial; seria delegação persistente distinta da aprovação de uso único.
- Se entrar depois: opt-in no host por ator/geração, ação, conta/quadro, hash, prazo e limites; revogável, sem curingas.

## Outras autoridades e prioridades
- Usuário escrevendo (alta, M após executor): reutiliza executor e recibos, com ator usuário autenticado pelo host.
  Clique/flag de gesto no iframe não prova intenção; prévia e confirmação no host, podendo editar o texto ali.
- Entregar tarefa (média, M): agents atual só lista/status/context desconhecido; exige nova autoridade de envio.
  Host escolhe agente ligado e geração atual, mostra texto/destino e confirma; não concede Trello write nem shell.
  Separar instrução do usuário de conteúdo Trello não confiável; deduplicar entrega e não chamar delivered de “pegou”.
  “Pegou” exige aceite correlacionado do agente; não confundir com atribuição de membro na conta Trello.
- Copiar para nota (média, M): ponte nova e autoridade de escrita local, independente de agents e Trello write.
  Host seleciona nota ligada no workspace, verifica lock/versão após awaits e oferece prévia; preferir anexar a substituir.
  Sem caminho arbitrário; deduplicar cópia e avisar sobre persistência e leitores da nota, que podem ser diferentes.
- Leitores (alta, P no host; M se precisar SDK): reutilizar exposedReaders/cardSummary e eventos do layout.
  M conta terminais ligados distintos, inclusive parados; rotular assim, sem alegar leitura efetiva ou agentes ativos.
  N continua vindo do expose confirmado; não usar agents.list (lista workspace inteiro); iframe só precisa do agregado.

## Riscos, cortes e fatias para revisão
- Riscos: bypass por HTTP write, identidade forjada, TOCTOU, replay/duplicação, fila abusiva e conteúdo com prompt injection.
- Dados/resultados expostos são compartilhados entre ligados; recibo privado por ator, resumo público sem texto sensível.
- Cortar criar/atribuir/prazo, “aprovar sempre”, Jira/GitHub, múltiplos quadros, anexos e leitura direta por item nesta rodada.
- V2.1 leitores (P): revisar semântica, escopo workspace, atualização por arestas e ausência de vazamento de identidades.
- V2.2 contrato de ações/credencial (G): revisar schemas, concessões, identidade, executor, bypass e prévia sem efeitos.
- V2.3 aprovação+diário+três operações (G): revisar consumo concorrente, reinício, revogação durante await e resultado incerto.
- V2.4 UI do usuário (M): revisar IPC confiável, prévia exata, conflitos e mesmos limites do executor.
- V2.5 entrega e nota (M cada, independentes): revisar destinatário/geração, aceite, lock/versão, dedupe e exposição dos dados.
- Cada fatia fecha contrato e testes de negação/concorrência antes de ampliar operações; nenhum código nesta etapa.
