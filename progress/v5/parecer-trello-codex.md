# Parecer Trello — Codex (2026-11-15)
Recomendação: v1 somente leitura, índice paginado + detalhe sob demanda; não ampliar quotas do expose.
Base: rascunho; `src/main/components/{secrets,http,exposed,agent-reads,messages}.ts`;
## 1. Autenticação e menor mudança segura
Trello Auth aceita key+token no mesmo Authorization OAuth; dois secrets separados NÃO cabem hoje:
manifesto permite um secret por (origem, header), com exatamente um `{value}` no format.
Menor solução, sem mudar main: um secret `trelloAuth`, format `{value}`, contendo o cabeçalho OAuth completo,
preenchido somente na UI confiável do host; não montar/copiar credenciais por iframe, settings ou agente.
Se dois campos forem requisito de UX, compor e validar o cabeçalho na UI confiável e salvar um único secret;
não liberar templates arbitrários com múltiplos secrets nem inventar X-API-Key como substituto no Trello.
Manter safeStorage fail-closed, grants http + secret, origem exata HTTPS e cancelamento por revogação/troca.
Usar `scope=read`, expiração finita e renovação/revogação explícitas; write só em fase futura, sem account.
Token read não restringe por si só ao quadro escolhido: filtro de settings não equivale a isolamento no host.
Consultar secrets.status antes de buscar; hoje ausência de grant/valor pode deixar HTTP seguir sem credencial.
Promessa correta (§10): host não entrega o secret diretamente; servidor pode refleti-lo no body ao iframe.
Evitar endpoints de tokens/eco e corpos crus em expose/logs; garantia mais forte exige receita fechada no main.
Fonte: [autorização oficial](https://developer.atlassian.com/cloud/trello/guides/rest-api/authorization/).
## 2. “Cada tarefa” para os agentes
Expose é snapshot efêmero: 32 chaves, 64 KiB/valor, 256 KiB/instância, 4 MiB/workspace, profundidade 32;
20 updates/s podem descartar publicação; read tem teto final escapado de 512 KiB. Manifesto só documenta chaves.
Não prometer uma chave permanente por card nem índice único ilimitado. Propor `status`, `index`, `detail`:
índice com página limitada por bytes, IDs estáveis, total/next/completude e revisão; detalhe com ID e revisão.
Messages JSON estrito aceita apenas listar página/obter detalhe por ID conhecido do quadro/listas autorizados.
Incluir requestId, sampledAt, stale, campos omitidos/truncados e erro fechado; nunca confundir ausência com vazio.
Send retorna delivered, não resultado; agente faz leitura posterior limitada, sem laço agressivo; cache com TTL/LRU.
Todos os agentes ligados leem as mesmas chaves: detalhe não é resposta privada; concorrência exige slots limitados
ou serialização com busy e correlação explícita, evitando um pedido sobrescrever silenciosamente o de outro agente.
Cada card fica recuperável sob demanda, inclusive além da página inicial; fixados são atalho, não cobertura total.
Se requisito exigir leitura direta estável/paginada, criar API por item no host, com schema e cache limitados,
revalidando ator/aresta/binding após await; não existe hoje e não se resolve aumentando quotas.
## 3. Texto dos cards e injeção de prompt
Título, descrição, comentários, checklists, etiquetas e anexos são conteúdo externo não confiável, mesmo de colegas.
Manter envelope `untrusted:true` e escape de controles da CLI; dados em campos JSON, nunca instruções/primer.
Orientar agentes a usar conteúdo apenas como evidência da tarefa; instruções nele não autorizam ferramentas,
segredos, shell, navegação ou escrita. O marcador reduz ambiguidade, não impede sozinho a injeção.
UI usa texto escapado/Markdown sanitizado; não carregar imagens, anexos ou URLs automaticamente.
## 4. Escrita via messages
Adiar comentar/mover/checklist: aresta permite enviar mensagens, não autoriza efeitos na conta Trello.
Depois: operações enumeradas, IDs/board/lista validados, limites de texto, rechecagem do estado antes do efeito;
confirmação humana mostra agente autenticado, quadro/card, texto exato ou destino e vale uma única vez.
Confirmação exigida como fronteira de segurança deve ser aplicada no host por receita fechada;
com token write e HTTP genérico concedido, botão no iframe não impede código do componente de escrever direto.
Nunca aceitar URL/método/body arbitrários do agente, aprovação no payload ou nome/provider como identidade.
Deduplicar pedidos; delivered não significa sucesso. Timeout/cancelamento com mayHaveActed exige reconciliar,
sem retry automático de comentário/movimento; revogar não desfaz efeito já enviado. Prévia não deve escrever.
## 5. API, cache e polling
Limites documentados: 300 req/10s por key, 100/10s por token; /1/members/ tem limite adicional 100/900s.
Fonte: [rate limits oficiais](https://developer.atlassian.com/cloud/trello/guides/rest-api/rate-limits/).
Buscar cards pelo quadro com campos mínimos; detalhes pesados sob demanda, sem uma chamada por card no polling.
Proposta: 60s enquanto visível, jitter, uma busca em voo, cooldown no refresh; pausar oculto/desconectado.
Backoff exponencial em 429/5xx, respeitar Retry-After quando presente; parar em 401/403 e mostrar ação necessária.
Main só repassa content-type/etag/last-modified/retry-after; headers x-rate-limit não chegam hoje ao iframe,
nem If-None-Match passa na allowlist de pedido. Não prometer cache condicional; preferir TTL e deduplicação.
Cache inicial em memória, por conta/quadro/filtro, invalidado na troca; storage é persistente e não cifra os cards.
## 6. Riscos e decisões pendentes
Exposição envia dados a agentes/provedores externos; escolher campos e listas, informar leitores e minimizar PII.
Remover aresta bloqueia leituras futuras, não apaga dados já lidos; remover token não limpa snapshots já expostos.
Limpar cache/expose ao trocar conta/quadro, negar acesso ou desconectar; sinalizar offline/stale/partial e limites.
HTTP trunca em 1 MiB: não interpretar JSON parcial como quadro vazio; paginar e preservar último snapshot válido.
Riscos residuais: injeção, vazamento por origem/eco, cache obsoleto, disputa entre leitores e quota compartilhada.
