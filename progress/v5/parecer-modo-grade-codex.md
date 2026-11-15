# Parecer — modo grade (dados, persistência e segurança)

Base: especificação §7, protótipo apenas bloco quadrantes v2 (~542–620), plano §4.6,
protocolo, grid.ts/Canvas.tsx e caminhos de gravação/main atuais. Proposta; sem alteração de código.

## 1. Contrato proposto

- Campo novo `Layout.grid = { version: 1, root: Cell | Split }`; `view.mode` continua canvas/grid.
  Separar geometria persistente do modo evita perder a árvore ao alternar a visualização.
- `Cell = { kind: 'cell', id: UUID, nodeId: UUID | null }`.
- `Split = { kind: 'split', axis: 'h' | 'v', children: Tree[], weights: number[] }`.
  h = lado a lado; v = empilhados. Não copiar k/n do protótipo: tipo/nome vivem no card.
- IDs estáveis e únicos nas folhas; não usar índice, caminho ou referência de objeto como identidade.
  Divisões não precisam de ID persistido; comandos usam célula âncora + lado + revisão.
- Limites propostos: profundidade 16 (raiz = 0), 100 folhas incluindo vazias, 199 elementos,
  2–100 filhos/divisão; validar orçamento antes da recursão, inclusive na entrada não normalizada.
- Pesos finitos e positivos, um por filho, soma canônica 1. Não aceitar NaN/Infinity/zero.
  Piso de 8% vale no resize local dos dois vizinhos; não como invariante global:
  achatamento proporcional pode produzir mais de 12 irmãos ou frações menores que 8%.
- `nodeId` é a única associação: no máximo uma folha por card; null representa vazio real.
  Card sem referência fica fora da grade; não duplicar associação em `data.grid.cellId`.
  `position`, width/height do canvas, sessões e identidade do componente não mudam.

## 2. Migração e stable/dev

- Migrar split para árvore equivalente às coordenadas de SPLITS, não pela ordem DFS ingênua
  (2×2/3×3 têm slots por linha). Gerar IDs uma vez e persistir; preservar células vazias.
- Resolver ocupação com o `gridPlacement` legado antes de remover split/slot/out: ele dá prioridade
  aos slots válidos únicos, depois recoloca inclusive out, depois excedentes ficam fora.
  Manter esse resultado evita mudar silenciosamente o comportamento salvo; não reinterpretar out.
- Ausência de view equivale a canvas; criar árvore inicial deterministicamente na migração/ativação.
  Migração idempotente, transacional, com backup e versão de formato persistido própria.
- Hoje o arquivo é SQLite: JSON em workspaces.layout; LayoutSchema descarta campos desconhecidos.
  Stable antiga pode ler e regravar sem grid, destruindo a árvore. Campo opcional/dual-write não resolve.
- Para compartilhar o banco, primeiro distribuir leitor/escritor compatível na stable: preservar grid,
  respeitar versão desconhecida (somente leitura), normalizar referências ao excluir cards e usar revisão/CAS.
  Até isso existir, dev usa cópia/banco separado; não prometer downgrade sem perdas no mesmo arquivo.
  Versão de armazenamento e negociação de recursos IPC são distintas de PROTOCOL_VERSION atual (=1).

## 3. Núcleo puro e invariantes testados

- `validate/normalize/reconcile/reduceGrid` compartilhados por main e renderer; saída imutável,
  determinística e normalização idempotente; nenhuma mudança em nodes/edges por normalizar geometria.
- Colapsar divisão unária; achatar eixos iguais multiplicando peso do pai pela fração do filho;
  renormalizar pesos sem reordenar folhas ou trocar IDs. Raiz sem folhas vira uma célula vazia.
- Remover célula ocupada/esvaziar libera card para fora da grade, sem excluir card, encerrar PTY ou revogar arestas.
- Encaixar move a folha com seu ID, remove origem sem buraco e resolve alvo pelo ID após normalizar;
  centro troca apenas nodeId (inclusive null); mover sobre si é no-op. Falha/limite rejeita operação inteira.
- Referência a card excluído vira null; card órfão de célula permanece fora. Card novo ocupa primeira
  vazia em DFS, senão fica fora; card explicitamente retirado não volta por efeito de renderização.
  Remover withSlots automático na árvore: vazio deve permanecer vazio após esvaziar.
- Testar migração dos quatro splits, colisões/excesso/out, última folha, encaixe externo, alvo obsoleto,
  conservação de cards/arestas, pesos proporcionais, IDs duplicados, profundidade e CAS concorrente.

## 4. Integração e autoridade

- Presets geométricos são fábricas de árvores; aplicar preserva cards/arestas e põe excedentes fora.
  Templates de workspace versionam árvore, vazios e bindings; instanciar remapeia IDs de cards/células
  e endpoints de arestas, sem copiar sessionId, credenciais, concessões ou autorizar execução implícita.
- stcore CLI lista/endereça cards por identidade; eventual comando grade requer schema e mesma autoridade
  existente, nunca acesso concedido por célula vizinha. Main valida/reconcilia em todo save/create/delete,
  inclusive eventos de card novo e saves atrasados; manter withMainData/keepComponentIdentity.
- Nos arquivos atuais pipe.ts, wiring/ipc-delivery.ts e wiring/pipe-server.ts não há referência literal
  a grid: auditar contratos/dispatch indiretamente, não inventar migração de slots nesses handlers.
- Arestas continuam source/target de card e autorização no main, inclusive fora da grade.
  Não adotar links por célula nem leitura implícita da §7: trocar conteúdo não transfere permissões.

## 5. Riscos / o que não faria

- Não portar mutações/DOM do protótipo, manter duas fontes de ocupação ou confiar apenas em Zod recursivo.
- Não reabrir processos ao mudar árvore, recalcular permissões por posição, autoapagar cards excedentes,
  corrigir entrada hostil silenciosamente ou deixar versão desconhecida ser sobrescrita por cliente antigo.
