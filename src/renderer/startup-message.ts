import type { ResumeInfo, StartupResult } from '../../packages/protocol'
import { resumeWhy } from './auto-resume'

// What to tell the user about a card's startup command (§6.1 §4): null when it ran, when there was none, or when it
// was typed without Enter on purpose (STCORE_NO_AUTORUN, autoResume off). Continuar adds why the resume was left out.
export function startupMessage(startup: StartupResult, resume?: ResumeInfo): string | null {
  const parts: string[] = []
  if (resume?.resume === 'indeterminate') parts.push(`Retomada indeterminada (${resumeWhy(resume.reason, resume.detailCode)}): rodou só o comando de inicialização.`)
  const reason = startup.submitted === true ? null : startup.reason
  if (startup.submitted === 'unknown') parts.push('Não deu para confirmar o Enter do comando de inicialização; confira o terminal antes de repetir.')
  else if (startup.prefilled && reason && reason !== 'no_autorun' && reason !== 'opt_out') parts.push({
    human_typed: 'O comando de inicialização ficou digitado, sem Enter: você digitou no terminal antes.',
    exited: 'O terminal encerrou antes do Enter do comando de inicialização.',
    reserve_failed: 'O comando de inicialização ficou digitado, sem Enter: a execução não pôde ser registrada.',
    cancelled: 'O comando de inicialização ficou digitado, sem Enter: a retomada foi cancelada.',
    config_changed: 'O comando de inicialização ficou digitado, sem Enter: as opções do card mudaram durante a abertura.'
  }[reason as string] ?? 'O comando de inicialização ficou digitado, sem Enter: o terminal mudou antes do Enter.')
  else if (!startup.prefilled && reason !== 'empty') parts.push({
    busy: 'O terminal não estava livre: o comando de inicialização não foi digitado.',
    timeout: 'O terminal não estava livre: o comando de inicialização não foi digitado.',
    human_typed: 'Você digitou no terminal antes: o comando de inicialização não foi digitado.',
    exited: 'O terminal encerrou antes do comando de inicialização.',
    rejected: 'Comando de inicialização recusado.',
    cancelled: 'A retomada foi cancelada: o comando de inicialização não foi digitado.',
    config_changed: 'As opções do card mudaram durante a abertura: o comando de inicialização não foi digitado.'
  }[reason as string] ?? 'O comando de inicialização não foi digitado.')
  return parts.length ? parts.join(' ') : null
}
