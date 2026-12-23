import type { StartupResult } from '../../packages/protocol'

// What to tell the user about a card's startup command (§6.1 §4): null when it ran, when there was none, or when it
// was typed without Enter on purpose (STCORE_NO_AUTORUN, autoRun off).
export function startupMessage(startup: StartupResult): string | null {
  const reason = startup.submitted === true ? null : startup.reason
  if (startup.submitted === 'unknown') return 'Não deu para confirmar o Enter do comando de inicialização; confira o terminal antes de repetir.'
  if (startup.prefilled) return !reason || reason === 'no_autorun' || reason === 'opt_out' ? null : {
    human_typed: 'O comando de inicialização ficou digitado, sem Enter: você digitou no terminal antes.',
    exited: 'O terminal encerrou antes do Enter do comando de inicialização.',
    cancelled: 'O comando de inicialização ficou digitado, sem Enter: a abertura foi cancelada.',
    config_changed: 'O comando de inicialização ficou digitado, sem Enter: as opções do card mudaram durante a abertura.'
  }[reason as string] ?? 'O comando de inicialização ficou digitado, sem Enter: o terminal mudou antes do Enter.'
  return reason === 'empty' ? null : {
    busy: 'O terminal não estava livre: o comando de inicialização não foi digitado.',
    timeout: 'O terminal não estava livre: o comando de inicialização não foi digitado.',
    human_typed: 'Você digitou no terminal antes: o comando de inicialização não foi digitado.',
    exited: 'O terminal encerrou antes do comando de inicialização.',
    rejected: 'Comando de inicialização recusado.',
    cancelled: 'A abertura foi cancelada: o comando de inicialização não foi digitado.',
    config_changed: 'As opções do card mudaram durante a abertura: o comando de inicialização não foi digitado.'
  }[reason as string] ?? 'O comando de inicialização não foi digitado.'
}
