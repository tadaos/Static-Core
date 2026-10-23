import type { AutoResumeDetailCode, AutoResumeProgress, AutoResumeReadinessReason, AutoResumeReason } from '../../packages/protocol'

// The auto-resume's closed codes (§6.5 §5) in the user's words: main sends codes only, the renderer words them.
export const REASONS: Record<AutoResumeReason, string> = {
  opt_out: 'retomada automática desligada neste card',
  no_autorun: 'execução automática desligada (STCORE_NO_AUTORUN)',
  empty: 'sem comando de inicialização',
  indeterminate: 'sem como compor a retomada',
  invalid_id: 'o id da conversa salva é inválido',
  cwd_changed: 'a conversa nasceu em outra pasta',
  preset_unknown: 'preset desconhecido',
  detector_unavailable: 'sem detector de prontidão para este agente',
  discovery_ambiguous: 'conversa não identificada com segurança',
  resume_rejected: 'o agente recusou a retomada',
  fallback_startup: 'rodou só o comando de inicialização',
  timeout: 'o agente não ficou pronto em 60 s',
  human_input: 'você digitou no terminal antes',
  launch_failed: 'não foi possível iniciar',
  write_unknown: 'não deu para confirmar o Enter; confira o terminal antes de repetir',
  target_exited: 'o terminal ou o agente encerrou',
  generation_changed: 'a execução mudou no meio',
  shutdown: 'o app está encerrando',
  superseded: 'substituída por uma ação sua'
}
export const DETAILS: Record<AutoResumeDetailCode, string> = {
  no_saved_agent: 'sem conversa registrada',
  provider_mismatch: 'a conversa salva é de outro agente',
  missing_cwd: 'a conversa salva não tem pasta registrada',
  invalid_startup: 'comando de inicialização inválido',
  compound_command: 'linha composta',
  unclosed_quote: 'aspa não fechada',
  binary_mismatch: 'o comando não começa pelo programa do preset',
  resume_already_present: 'o comando já pede uma retomada',
  command_too_long: 'comando longo demais para retomar',
  unsupported_resume: 'preset sem retomada',
  pty_limit: 'limite de terminais abertos atingido',
  prepare_failed: 'falha ao preparar o agente',
  submit_failed: 'o Enter não foi dado',
  adapter_absent: 'sem detector para este agente',
  resume_error_exact: 'erro de retomada reconhecido',
  persist_failed: 'falha ao salvar o card'
}
// What the readiness observer last saw (diagnostic only; hooks_review is the agent asking the user, never approved here).
export const READINESS: Record<AutoResumeReadinessReason, string> = {
  inspect_pending: 'lendo a tela',
  not_started: 'o agente ainda não começou',
  styles_unavailable: 'tela sem estilos legíveis',
  screen_unstable: 'tela ainda mudando',
  hooks_review: 'o agente pede que você revise os hooks no terminal; nada é aprovado automaticamente',
  no_composer: 'caixa de mensagem não encontrada',
  unknown_footer: 'rodapé não reconhecido',
  cursor_not_at_start: 'cursor fora do início da caixa',
  human_draft: 'há texto seu na caixa',
  selection_or_overlay: 'seleção ou menu aberto na tela',
  modal_or_busy: 'o agente está ocupado ou com um diálogo aberto',
  claude_layout_unrecognized: 'tela do Claude não reconhecida',
  placeholder_style_unrecognized: 'dica da caixa não reconhecida',
  readiness_unrecognized: 'prontidão não reconhecida'
}
// Why a resume was left out: the detail when there is one, else the reason.
export function resumeWhy(reason: AutoResumeReason | null | undefined, detailCode?: AutoResumeDetailCode | null): string {
  return detailCode ? DETAILS[detailCode] : reason ? REASONS[reason] : 'sem motivo'
}

const RUNNING = new Set(['queued', 'prefilling', 'launching', 'waiting_ready'])
// The detail of a failed launch; any other detail is why the resume was left out (the first warning).
const LAUNCH = new Set<AutoResumeReason>(['launch_failed', 'detector_unavailable', 'resume_rejected'])
// What a card says about its boot item: while it runs, a status; at the end only what needs the user (waiting_user)
// or a resume left out. Prefilled, skipped, launched and ready say nothing else (no alarm).
export function autoResumeStatus(progress: AutoResumeProgress | undefined): { text: string; running: boolean; alert: boolean } | null {
  if (!progress || progress.state === 'cancelled') return null
  const running = RUNNING.has(progress.state)
  const launchDetail = progress.reason && LAUNCH.has(progress.reason) ? progress.detailCode : null
  const left = progress.warnings.filter(warning => warning !== progress.reason).map((warning, i) => `Retomada indeterminada: ${resumeWhy(warning, i === 0 && !launchDetail ? progress.detailCode : null)}.`)
  const seen = progress.readinessReason ? READINESS[progress.readinessReason] : null
  if (progress.state === 'waiting_user') {
    // hooks_review comes with no reason: the agent itself asks the user. Otherwise the reason, then the last code seen.
    const why = !progress.reason && seen ? seen : `${resumeWhy(progress.reason, launchDetail)}${seen ? ` (último sinal: ${seen})` : ''}`
    return { text: [`Aguardando você: ${why}.`, ...left].join(' '), running: false, alert: true }
  }
  if (running) {
    const status = { queued: 'Retomada na fila…', prefilling: 'Abrindo o terminal…', launching: 'Retomando…', waiting_ready: 'Aguardando o agente ficar pronto…' }[progress.state as string]
    return { text: [progress.state === 'waiting_ready' && seen ? `${status} (${seen})` : status, ...left].join(' '), running, alert: false }
  }
  return left.length ? { text: left.join(' '), running: false, alert: false } : null
}
