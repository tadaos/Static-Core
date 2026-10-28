const syntax: Record<string,string> = {
  portal: 'stcore portal list\nstcore portal navigate|read|click|type|scroll|key|screenshot --portal <nodeId> --instance <uuid> --generation <n> [opções]\nnavigate: --url <http(s)://…>; read: [--selector <CSS>] [--max-chars <1..32768>]; click: --selector <CSS> OU --x <CSSpx> --y <CSSpx>; type: [--selector <CSS>] --text <literal sem controles>; scroll: --selector <CSS> (traz o elemento para a vista) OU --by <px, negativo sobe>; key: --key Enter|Escape|Tab|Backspace|Delete|Space|ArrowUp|ArrowDown|ArrowLeft|ArrowRight|Home|End|PageUp|PageDown [--selector <CSS> para focar antes] (vai ao elemento com foco: depois de um click ou type); screenshot: [--format png]. click com --selector rola o elemento até a vista antes de clicar. Basta o Portal estar conectado ao seu card, sem diálogo; list só revela bindings do seu workspace. Comando com efeito incerto nunca é repetido automaticamente. Usa a identidade web do usuário.',
  agent: 'stcore agent <claude|codex> [args...]\nUso interno do terminal: reserva uma invocação e supervisiona o agente até encerrar, sem shell intermediário.',
  list: 'stcore list [--json]\nSem flag: You: "<título>" e Connected agents / notes / portals (só os cards ligados ao seu), com nome e estado por linha. --json: somente o array JSON, sem You, para scripts (inclui ids e bindings atuais). Use stcore portal list para inspecionar os Portals.',
  send: 'stcore send <alvo> <texto|-> [--request-id <uuid>]\nCria um pedido e retorna seu estado, sem esperar resposta.',
  ask: 'stcore ask <alvo> <texto|-> [--timeout-ms <ms>] [--request-id <uuid>]\nEnvia só o texto + Enter e espera a tela final ou ask back em texto puro (padrão 600000 ms). Identifique-se no texto pelo nome de You em stcore list. Para reportar de volta, use stcore ask "<remetente>" "<resultado>": resolve o pedido confirmado inverso e entrega um novo prompt. Prazo: exit 2; consulte stcore check <alvo> e stcore status <id>, sem reenvio. Alvo Terminal sem agente (shell): o texto vira uma linha de comando digitada no prompt ocioso + Enter; resposta = tela quando o prompt volta (1 linha, até 512 caracteres).',
  reply: 'stcore reply <requestId> <resposta|->\nResposta explícita para texto longo ou conclusão posterior (ask back); normalmente basta responder no chat.',
  status: 'stcore status <requestId>\nConsulta um pedido em que sua sessão é origem ou alvo.',
  queue: 'stcore queue <workspaceId> <nodeId>\nConsulta a Fila pelo card estável, incluindo unknown de agentes encerrados.',
  delivery: 'stcore delivery resolve <requestId> --binding <JSON> --resolution-id <uuid> --action mark-delivered|resend|cancel\nresend exige --ack-duplicate --new-request-id <id> --expected-target <JSON>: pode duplicar entrega. cancel exige --ack-may-have-been-delivered: não retira texto já enviado. Só a origem resolve pela CLI; histórico sem origem viva é resolvido na Fila.',
  check: 'stcore check <alvo>\nMostra a tela atual como diagnóstico; exige que o outro terminal esteja conectado ao seu.',
  cancel: 'stcore cancel <requestId> [--expected-agent-id <id>]\nCancela queued/pending autorizado; exige identidade do agente alvo em card pwsh (consulte list).',
  pause: 'stcore pause [--expected-agent-id <id>]\nPausa sua entrega; exige identidade atual em card pwsh (consulte list); não interrompe pedidos em execução.',
  resume: 'stcore resume [--expected-agent-id <id>]\nRetoma sua entrega; exige identidade atual em card pwsh (consulte list); não é resume de conversa.',
  note: 'stcore note read <nota>\nstcore note write <nota> <revisão> <texto|->\nstcore note edit <nota> <revisão> <texto|->\nwrite/edit substituem o conteúdo completo com CAS; use a revisão retornada por read. Exigem a nota conectada ao seu card.',
  role: 'stcore role show\nstcore role set <nome>\nConsulta a role congelada ou escolhe a role para o próximo início; não altera a sessão atual.',
  hook: 'stcore hook <SessionStart|UserPromptSubmit|Stop>\nUso interno: lê JSON de stdin; saída neutra {} mesmo se o app estiver indisponível.',
}
export function commandHelp(argv:string[]):string|null {
  const requested=argv[0]==='help'||argv[0]==='--help'||argv[0]==='-h'||argv[1]==='--help'||argv[1]==='-h'
  if(!requested)return null
  const command=argv[0]==='help'?argv[1]:argv[0]?.startsWith('-')?undefined:argv[0]
  if(command && !syntax[command])throw new Error(`Comando desconhecido: ${command}. Use stcore help.`)
  return (command?syntax[command]:Object.values(syntax).join('\n\n'))+'\n\nAlvo/nota: id ou nome exato único no workspace; coloque nomes com espaços entre aspas.\nUse - como único argumento de texto para ler stdin. A conexão no canvas é a permissão: cards ligados interagem livremente.\nCódigos de saída: 0 sucesso (ask: somente replied); 1 erro local/transporte; 2 ask sem reply; 3 erro devolvido pelo app.\n'
}
