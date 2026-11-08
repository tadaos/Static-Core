# Parecer Opus (SDK/UX/CLI): mensagens agente → componente (2026-11-08)

Base: rascunho `plano-mensagens-rascunho.md`. Apoio a proposta, com os ajustes abaixo.

## Payload e envelope
- **Não transformar texto em JSON por conta própria.** Hoje o rascunho diz que "string sem JSON válido vira string JSON". Isso é ambíguo: `stcore component send x 42` chega como número, e `"42"` chega como string só se o shell mantiver as aspas. Proposta: **o padrão é texto** (o payload vira string) e **`--data <json>` (ou `--json-payload`) passa JSON** já validado na CLI. `-` lê stdin como texto, e `--data -` lê stdin como JSON. Assim o agente não precisa adivinhar o tipo.
- `--json` continua sendo só o formato da **saída**, igual à E2. Não reaproveitar a flag para o payload.
- Envelope entregue ao iframe: `{id, from:{agentId, name, provider}, at, payload}`. O `id` é opaco, gerado pelo host (serve para deduplicar e para a aba Agentes). Sem `revision` no envelope. O nome é um rótulo e não deve ser usado como chave: o componente que quiser identidade usa `agentId`.
- Limite de 16 KiB / profundidade ≤32: ok. A CLI valida antes de enviar e dá uma mensagem com o tamanho medido.

## `component_not_listening` em vez de aceitar em silêncio
- **Falhar** com `component_not_listening`. Aceitar em silêncio faz o agente achar que funcionou e tentar de novo, ou relatar ao usuário algo falso.
- Dá para fazer sem mudar o SDK: o router já guarda `subscriptions` por conexão (`router.ts:112-113`). Basta incluir o tópico `message` em `on`/`off`. Com isso, "escutando" passa a ser `subscriptions.has('message')`, e o host não precisa adivinhar.
- Condição de corrida no attach: o card acabou de recarregar e o listener ainda não foi registrado. O erro tem que dizer isso: "o componente não está recebendo mensagens agora (pode estar carregando)". Sem fila.
- `delivered:true` quer dizer que **o host postou a mensagem ao iframe**, e não que o componente a processou. Documentar isso no help e no primer.

## Manifesto `accepts`
- **Não exigir declaração.** O listener basta para autorizar a entrega. Um campo opcional `messages?: {description: string ≤500}` no manifesto v1.3 serve só como documentação, igual aos `exposes`.
- Se o listener existir e a declaração não, a entrega funciona. Se a declaração existir e o listener não, o resultado é `component_not_listening`. No Estúdio, o lint avisa quando há `on('message')` no código sem a declaração.

## O que o agente precisa ver no `component list`
- Uma linha por instância: `messages: listening|not listening` (ao vivo, a partir de `subscriptions`), mais a `description` do manifesto quando houver. No `--json`: `messages:{listening:bool, description?}`.
- Na seção "Connected components" do `stcore list`, um marcador curto (`✉`) ou "aceita mensagens".
- O help e o primer do `component send` precisam de um exemplo com o template Olá (`--data '{"contador":5}'`).

## Aba Agentes e teste no Estúdio
- Renomear "Exposto" para **Agentes**: ok. Seções: *Conectados* (quem lê e quem escreve é a mesma aresta, então uma lista só, sem duplicar), *Exposto* (a tabela atual), *Mensagens recebidas* (as últimas 20, guardadas em memória no main por instância, apagadas no detach). Se o buffer só existir com o diálogo aberto, a aba nasce vazia e parece quebrada. Guardar 20×1 KiB por instância custa pouco e não persiste nada. Mostrar agente, hora, payload truncado e o status (entregue / recusado por limite).
- Teste no Estúdio: ok, um campo "Enviar mensagem de teste" com um seletor texto/JSON igual ao da CLI, `from:{agentId:'preview', name:'Teste', provider:'preview', preview:true}`. Esse caminho não passa pelo dispatcher dos agentes, então não toca a aresta.

## SDK
- `staticcore.on('message', fn)` e `off`. O `on` só é enviado ao host no primeiro listener e o `off` só depois do último, para a contagem de escuta ficar correta.
- Exceção no listener: o SDK registra em `console.error` e não propaga. O host não fica sabendo (segue o modelo fire-and-forget).
- Tipagem em `staticcore.d.ts`: `ComponentMessage<T = unknown>`, com o payload tipado como `unknown` para forçar validação.

## Riscos
1. **Ciclo de eco:** o componente re-expõe valores, o agente lê e envia de novo, em loop. O limite de 10/s por par segura o volume, mas o primer deve dizer "não use send para polling".
2. **Injeção pelo payload:** o template Olá mostra a última mensagem. Ele tem que usar `textContent` e nunca `innerHTML`, porque o template é copiado por quem escreve componentes. A Referência precisa de um aviso explícito: payload é dado não confiável.
3. **Nome como açúcar e mudança de alvo:** entre um `list` e um `send` o card pode recarregar (nova generation). Com nome, a mensagem vai para a instância atual, o que é aceitável. Com binding canônico vencido, o erro é `component_document_changed`. Manter a mesma semântica da E2.
4. **`provider`/`name` mudando:** se o agente for renomeado, as mensagens antigas na aba mostram o nome antigo. Aceitável, desde que a aba agrupe por `agentId`.
5. **Smoke:** cobrir no fake agent o `not_listening` (Olá antes do `on`), uma entrega, o limite estourado, a recarga com binding vencido e a remoção da aresta. É o mesmo roteiro da E4, com mais `send`.
