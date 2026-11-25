# Parecer Trello v3 (Opus): UX e configuração

Base: components/trello/component.json (2 chaves, 3 ações move/comment/checkItem), src/main/components/actions.ts (POST/PUT, params obrigatórios, aprovação de uso único na faixa). Só parecer, nada implementado.

## 1. Operações e como aparecem no card
| Ação (key) | API | No card |
|---|---|---|
| create | POST /1/cards (idList, name, desc?, due?, idLabels?, idMembers?, pos?) | "+" no rodapé de cada lista; título inline, Enter cria; detalhes depois |
| rename / editDesc | PUT /1/cards/{id} name / desc | clique no título (inline); descrição editável no painel de detalhe |
| due / dueComplete | PUT /1/cards/{id} due (vazio = remover), dueComplete | seletor de data no detalhe; caixa "concluído" ao lado do prazo |
| labels | POST/DELETE /1/cards/{id}/idLabels[/{idLabel}] | chips com toggle no detalhe (lista do quadro já exposta em board) |
| members | POST/DELETE /1/cards/{id}/idMembers[/{idMember}] | avatares com toggle; "eu" como atalho |
| move / reorder | PUT /1/cards/{id} idList, pos (top/bottom/número) | arrastar entre e dentro de listas; menu "Mover para…" por teclado |
| archive / unarchive | PUT /1/cards/{id} closed | botão Arquivar no menu do card; desfazer por 8 s no rodapé |
| delete | DELETE /1/cards/{id} | só no menu ⋯ do detalhe, com confirmação (irreversível) |
| comment / editComment / deleteComment | POST, PUT, DELETE /1/cards/{id}/actions/{idAction}/comments | caixa no detalhe; editar/excluir só nos comentários do próprio usuário |
| checklist add / rename / delete | POST /1/cards/{id}/checklists; PUT/DELETE /1/checklists/{id} | "+ checklist" no detalhe |
| checkItem add / rename / state / delete | POST /1/checklists/{id}/checkItems; PUT/DELETE /1/cards/{id}/checkItem/{idCheckItem} | caixa (já existe), texto inline, "+ item", lixeira no hover |
Fora agora: anexos (upload), capas, campos personalizados, criar lista/quadro (só se o usuário pedir; list create/rename/archive é barato depois).

## 2. O que "livremente" vira
- Usuário clicando no card: sem faixa. O clique é a intenção; executa direto pelo main com a chave e mostra resultado/erro no card. Só delete (card, checklist, comentário) pede confirmação inline de um clique. Arquivar tem desfazer em vez de confirmação.
- Agente via `stcore component act`: concessão permanente por card+ação, dada em Permissões (ou na própria faixa: "Aprovar" / "Sempre permitir <ação> para agentes neste card"). Fábrica proposta: todas as ações não destrutivas liberadas ao ligar escrita; delete* continua pedindo aprovação por uso, sempre (não oferecer "sempre" para delete). Revogar em Permissões zera.
- Diário (component_action_journal) continua para tudo, com actor user/agent; o card mostra "feito por <agente>" na linha de mudanças. Isso substitui a vigilância que a faixa dava.
- Limite de taxa por agente (ex.: 30 escritas/min por card) para um agente em laço não destruir o quadro; ao estourar volta a pedir aprovação.

## 3. Configuração mínima
- Uma chave só: `trello` com apiKey + token de leitura e escrita (scope read,write). Sumir com trelloWrite; quem quiser só leitura gera token read e as ações aparecem desabilitadas (o main descobre por GET /1/tokens/{token}).
- Fluxo: criar card → tela de boas-vindas no próprio card com 3 passos: (a) link "Pegar API key" (trello.com/power-ups/admin, abre por open), (b) colar a key → o card monta o link de autorização `https://trello.com/1/authorize?expiration=never&scope=read,write&response_type=token&key=<key>&name=staticCore` e abre; (c) colar o token. Validar com GET /1/members/me e mostrar o nome. Depois, escolher o quadro numa lista. Fim.
- Concessões de fábrica num clique: ao instalar/criar, um botão "Permitir o que o Trello precisa" concede rede api.trello.com, chave, armazenamento, abrir trello.com e as ações não destrutivas para agentes. Detalhe continua visível em Permissões. Sem esse clique, nada roda (mantém o modelo de consentimento).
- Ideal futuro: OAuth com callback no main dispensaria colar token, mas exige app registrado; não vale agora.

## 4. Motor de ações genérico precisa ganhar
1. Método DELETE (sem corpo).
2. Params opcionais (`optional: true`) e omissão limpa; tipo `date` (ISO ou vazio), `bool`, `pos` (top/bottom/número), `idList[]` limitado.
3. Destino em query vs corpo (`in: "query"|"body"|"path"`); Trello aceita ambos, mas declarar evita ambiguidade.
4. Política por ação no manifesto: `risk: "write"|"destructive"`; destrutiva nunca recebe concessão permanente.
5. Concessão permanente por (componente, nó, ação, ator=agent) e caminho de execução direta para ator=user (frame do card, sem proposta/digest de faixa, mas com validação igual e diário).
6. Resposta da API devolvida ao card (id do card criado) e refresh pontual do quadro após escrita.
7. Limite de taxa por ator.

## Fatias sugeridas
- T3.1 (M) motor: DELETE, opcionais, query/body, tipos novos, risk. Codex main + revisão.
- T3.2 (M) concessão permanente por ação para agente + execução direta do usuário + limite de taxa; Permissões mostra e revoga. Revisão cruzada (segurança).
- T3.3 (P) chave única read,write, detecção de escopo, migração de trelloWrite.
- T3.4 (M) onboarding no card (links, validação members/me, escolha de quadro) + botão de concessões de fábrica.
- T3.5 (G) UI de escrita: criar inline, editar título/desc/prazo, etiquetas/membros, arrastar, arquivar com desfazer.
- T3.6 (M) checklists e comentários completos + delete com confirmação; exposição actions atualizada para agentes.
- T3.7 (P) smoke + aceite real com quadro de teste.
