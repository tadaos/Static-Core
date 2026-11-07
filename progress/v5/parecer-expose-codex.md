# Parecer Codex — segurança/host

Favorável ao desenho, condicionado aos P1 abaixo. Memória por instância, prévia isolada e aresta como autorização são adequados. Manifesto pode ser documentação; chave não declarada pode ser aceita. Avaliação do plano e dos pontos existentes em `components/bridge.ts`, `components/router.ts` e `wiring/portal.ts`; não é auditoria da implementação futura.

## P1 — fechar no desenho antes de implementar

- **Identidade e revogação no main.** Derivar o publicador exclusivamente da conexão autenticada da ponte; nunca aceitar binding do iframe. Armazenar pelo binding completo e conferir instância/generation atuais. Cada list/read exige ator autenticado, geração atual, invocação ativa, workspace aberto e aresta atual, como no Portal. Se houver espera assíncrona, revalidar antes de entregar. Sem isso, agente antigo ou desconectado pode ler dados.
- **Instância obsoleta e prévia.** Limpar o estado em `router.detach` e destruição, incluindo navegação, recarga, fechamento e troca de pacote; negar publicações atrasadas da conexão anterior. A consulta de agentes deve selecionar somente instâncias `kind=card`, vivas e pertencentes a um nó atual do workspace. Nunca procurar também no mapa de prévias. Recriar o card não pode herdar os valores anteriores.
- **Alvo inequívoco.** `read` deve receber `nodeId` + `instance` + `generation`, retornados por `list`. Nome é só apresentação; se houver resolução por nome, ambiguidade deve falhar, sem escolher o primeiro. Binding vencido deve falhar, sem redirecionar silenciosamente à nova instância.
- **Dados não confiáveis até a saída.** Valor, nome, label e description vêm do componente. CLI deve emitir envelope com origem atribuída pelo host (`workspaceId`, `nodeId`, `componentId`, `instance`, `generation`, `untrusted:true`) e valores separados dos metadados. Texto deve escapar controles, ANSI/OSC e quebras capazes de forjar linhas; JSON deve passar por serialização normal. UI deve renderizar texto, sem HTML. O primer deve tratar esses campos como dados, nunca instruções. Isso reduz falsificação de terminal/origem; não elimina prompt injection.
- **Limites efetivos no host.** Validar JSON estrito, profundidade, bytes UTF-8, chaves e quotas antes de atualizar; usar `Map` para chaves como `__proto__`. Atualização rejeitada preserva o estado anterior inteiro. Manter limite de frequência e adicionar teto agregado de memória/resposta por workspace: quotas por instância não contêm muitos cards. Não registrar payloads em logs/telemetria. A ponte hoje limita requisições comuns a 65.536 bytes incluindo envelope: reservar overhead ou ajustar o limite para realmente aceitar valor de 64 KiB.

## P2 — ajustes concretos

- `expose.list()` pode devolver até 256 KiB mais envelope; o envio padrão do router limita a 64 KiB. Definir teto próprio ou devolver somente metadados. Listagem CLI deve ter teto/paginação; 512 KiB deve incluir envelope e serialização final, sem truncar JSON.
- Separar retirada de publicação (`unexpose(key)`), permitindo publicar JSON `null`; documentar que o estado permanece após remover uma aresta e fica acessível se ela for recriada. Desconexão da ponte, por outro lado, limpa tudo.
- Gerar `updatedAt`, bytes e, idealmente, revisão no host; capturar todas as chaves num snapshot consistente. Negativas para alvos não autorizados não devem revelar existência, nomes ou chaves.

## Verificação mínima exigida

Além do smoke: ator/geração antigos; remoção de aresta durante leitura; workspace diferente; prévia; publicação atrasada após recarga; nomes duplicados; controles ANSI/OSC; profundidade e quotas excedidas preservando estado; valor de 64 KiB e listagem de 256 KiB atravessando a ponte. Os P1 são bloqueadores se ausentes; não exigem novo diálogo de permissão.
