# Parecer — Uso das IAs (Codex)

Favorável ao desenho, com os ajustes abaixo. Base: brief, HTML/[SPEC] e código atual;
as consultas das CLIs são evidência fornecida pelo brief, não reexecutada neste parecer.

## Serviço, segurança e concorrência
- Um serviço no main, compartilhado por todos os cards/workspaces; uma consulta em voo por provedor/perfil.
  `usage.get` lê cache; atualização manual também respeita cooldown. Assinatura não deve criar outro poll.
- Visibilidade precisa vir do host (viewport, workspace ativo, janela visível), não só do iframe conectado.
  `ComponentCard.tsx` já usa `useVisible`; propagar esse estado, liberar interesse ao destruir/revogar.
- Manter 300 s, mínimo 60 s, backoff e jitter; impor timeout total, teto de stdout/stderr e encerrar a árvore.
  Não guardar saída bruta em logs: extrair campos permitidos, validar números e escapar rótulos no DOM.
- Executável real, argumentos fixos, sem shell e cwd vazio são bons. Ambiente mínimo precisa preservar
  autenticação/configuração necessárias, sem injetar chaves do staticCore; evitar hooks/plugins quando suportado.
- Isolar CODEX_SQLITE_HOME do banco das sessões, com diretório próprio por processo coletor;
  isso reduz interferência, mas não prova ausência de outros efeitos em arquivos compartilhados da CLI.
- Stable/dev: lock com lease/expiração por usuário+provedor+perfil e cache compartilhado com escrita atômica.
  Sem coordenação, cada app duplica processos/consultas. Não compartilhar SQLite nem presumir que o
  diretório de dados de cada canal impeça duplicidade. Revalidar formatos/versões antes de aceitar cache.
- Detecção/versionamento em abertura ou varredura explícita, sem repetir a cada poll. WSL é outro ambiente:
  expor origem distinta e adiar suporte se ainda não houver coletor seguro, sem misturar contas Windows/WSL.

## Dados e histórico
- Modelo interno: provider, estado, sampledAt, última tentativa, versão/plano opcionais e windows[].
  Cada janela traz identificador, duração, usedPercent e resetsAt absoluto; não fixar tudo em 5h/semana.
  O anel extra usa o nome/modelo informado pela fonte; não renomear qualquer model_scoped como “Fable”.
- Sparkline: amostras persistidas da mesma janela/conta, rotulada “uso do limite observado”.
  Quebrar traço em reset, troca de conta/plano e lacunas; janela móvel não equivale a sessão do terminal.
- Barras: não usaria deltas do percentual semanal como consumo diário: resets, arredondamento e lacunas
  impedem reconstrução confiável. Para v1, prefiro pico diário observado (%) com esse rótulo e lacunas explícitas.
  Se a exigência for tokens/dia, fazer adaptadores separados para contadores locais, sem armazenar conteúdo,
  com deduplicação, cobertura declarada e unidade explícita; leitura de transcripts amplia o escopo de privacidade.
- Primeiro dia: ponto atual e “coletando histórico”; dias sem dados ficam vazios, não zero.
  Falha mantém último valor como desatualizado, com horário; não reinventa uso nem zera gráfico.
- Gemini/OpenCode/aider: “detectado · uso indisponível” até haver fonte validada; instalado não implica autenticado.
  API/pay-as-you-go: “custo indisponível” sem contador financeiro confiável; custo local é estimativa com moeda,
  período e cobertura. Não inferir fatura por percentual ou tratar tokens locais como cobrança completa.

## Encaixe e entrega (5 tasks)
1. `src/main/usage/`: adaptadores fixos, resolução, supervisão, cache/lease e fixtures dos formatos observados.
2. Contrato em `packages/protocol/components.ts`: capability/requests, schemas de get/event e estados;
   `src/main/components/{api,router,protocol}.ts` e `packages/sdk/staticcore.d.ts`: API/SDK/assinaturas.
   Aplicar grant tanto ao get quanto ao evento e cortar publicação ao revogar; atualizar a UI de grants.
3. `src/main/wiring/component-host.ts`/`components.ts` e `src/renderer/cards/ComponentCard.tsx`:
   ciclo de vida, visibilidade confiável e compartilhamento do serviço; preview sem coleta real automática.
4. Persistência de amostras com retenção limitada e separação por fonte/conta, sem identificadores sensíveis no iframe.
5. `components/usage`: manifest e UI conforme protótipo, tema/SDK reais, acessibilidade e reduced-motion.
   Remover fontes remotas e o script Kaspersky presente no HTML; não copiar o postMessage ad hoc da demo.

Validar autorização/revogação, deduplicação entre cards/apps, timeout/saída excessiva, resets e dados ausentes.
A melhor simplificação é entregar limites atuais + histórico observado honesto; tokens/custos ficam para uma etapa própria.
