// What a card is doing now, for F1 (unloading a Portal, component or File card).
export type CardWork = {
  downloading?: boolean  // a Portal's download still running
  driven?: boolean       // an agent is driving the Portal, or just did
  acting?: boolean       // a component's action waits for approval or is being sent
  calling?: boolean      // a component's request is unanswered
  typed?: boolean        // the person typed in the page since it loaded
  audible?: boolean      // the page is playing sound
  linked?: boolean       // connected to a terminal or an agent card, which may use it at any time
}
// Why the card must stay loaded, or null. idle: the app wants to unload it by itself, which takes more than the
// person asking for it.
export function unloadBlock(work: CardWork, idle: boolean): string | null {
  if (work.downloading) return 'há um download em andamento'
  if (work.driven) return 'um agente está usando a página'
  if (work.acting) return 'há uma ação pendente ou em envio'
  if (work.calling) return 'há um pedido em andamento'
  if (idle && work.linked) return 'está conectado a um agente ou terminal'
  if (idle && work.typed) return 'a página recebeu digitação'
  if (idle && work.audible) return 'a página está tocando som'
  return null
}
