import { useEffect, useRef, useState } from 'react'
import { featureSlug, mergeCommand, type WorktreeEntry, type WorktreeInfo } from '../../packages/protocol/worktrees'
import { api } from './api'
import { ipcMessage } from './card-title'
import { Modal } from './menus/Modal'
import './worktrees.css'

// The creation forms' option (contrato 6.8): the card works in a new worktree. Nothing is shown where the folder has no
// repository with a commit. prepare() makes it before the card is created and answers the card's folder and what to
// tell the person; asked again after the card failed, it answers the same worktree.
export function useWorktreeOption(workspace: string | undefined, cwd: string) {
  const [info, setInfo] = useState<WorktreeInfo | null>(null)
  const [on, setOn] = useState(false), [name, setName] = useState(''), [base, setBase] = useState('')
  const made = useRef<{ key: string; cwd: string; note: string } | null>(null)
  useEffect(() => {
    let live = true
    setInfo(null)
    if (!workspace) return
    const timer = setTimeout(() => void api.worktreeInspect(workspace, cwd || undefined).then(next => { if (live) { setInfo(next); setBase('') } }, () => {}), 200)
    return () => { live = false; clearTimeout(timer) }
  }, [workspace, cwd])
  const usable = !!workspace && !!info?.branches.length, slug = featureSlug(name)
  const prepare = async (): Promise<{ cwd: string; note: string }> => {
    if (!on || !workspace) return { cwd, note: '' }
    if (!usable) throw new Error('Esta pasta não permite uma cópia separada. Desmarque a opção ou troque a pasta.')
    if (!slug) throw new Error('Dê um nome com letras ou números para a feature.')
    const key = JSON.stringify([cwd, slug, base])
    if (made.current?.key !== key) {
      const created = await api.worktreeCreate(workspace, { name, ...(base ? { base } : {}), ...(cwd ? { cwd } : {}) })
      made.current = { key, cwd: created.cwd, note: `Cópia separada criada em ${created.path} (branch ${created.branch}). Dependências e arquivos locais, como node_modules e .env, não vêm junto: instale ou copie o que precisar.${created.lfs ? ' Os arquivos grandes do Git LFS vieram só como ponteiros: rode git lfs pull nessa pasta para baixá-los.' : ''}` }
    }
    return made.current!
  }
  const field = (usable || on) && <>
    <label className="modal-check"><input type="checkbox" checked={on} onChange={event => setOn(event.target.checked)}/>Trabalhar numa cópia separada (worktree)</label>
    {on && <>
      <p className="modal-note">Cria outra pasta deste repositório, com uma branch própria, para este card trabalhar sem mexer nos arquivos dos outros. No fim, você junta a branch ao projeto; o app não faz isso sozinho.</p>
      <label>Nome da feature<input aria-label="Nome da feature" value={name} maxLength={80} placeholder="Ex.: login com google" onChange={event => setName(event.target.value)}/></label>
      {info && <label>Começar a partir de<select aria-label="Branch de partida" value={base} onChange={event => setBase(event.target.value)}>
        <option value="">{info.branch ? `${info.branch} (branch atual)` : 'Commit atual'}</option>
        {info.branches.filter(branch => branch !== info.branch).map(branch => <option key={branch} value={branch}>{branch}</option>)}
      </select></label>}
      <p className="modal-note">{slug && info && <>Branch <b>{slug}</b>, na pasta <span className="worktree-path">{info.folder}\{slug}</span>. </>}Parte do último commit: mudanças ainda sem commit não vão junto.</p>
    </>}
  </>
  return { field, prepare }
}

// The card's mark: the branch of the separate worktree it works in. Only for a card with a folder of its own; read
// when it appears and when the window gets the focus back (an agent may have changed the branch).
export function WorktreeBadge({ workspace, cwd }: { workspace: string; cwd: unknown }) {
  const [info, setInfo] = useState<WorktreeInfo | null>(null)
  useEffect(() => {
    if (typeof cwd !== 'string' || !cwd) return setInfo(null)
    let live = true
    const read = () => void api.worktreeInspect(workspace, cwd).then(next => { if (live) setInfo(next) }, () => { if (live) setInfo(null) })
    read()
    window.addEventListener('focus', read)
    return () => { live = false; window.removeEventListener('focus', read) }
  }, [workspace, cwd])
  if (!info?.linked) return null
  return <small className="agent-badge worktree-badge" title={`Cópia separada (worktree): ${info.name}\nBranch: ${info.branch ?? 'nenhuma'}\n${cwd}`}>⎇ {info.branch ?? info.name}</small>
}

const state = (entry: WorktreeEntry) => entry.missing ? 'a pasta não existe mais' : entry.changed === null ? 'não deu para verificar mudanças' : entry.changed ? 'tem mudanças sem commit' : 'sem mudanças fora de commit'
const commits = (count: number) => count === 1 ? '1 commit' : `${count} commits`
// How the branch stands against the main one; nothing for the main one itself, nor without a branch.
export function commitsText({ branch, commits: found }: WorktreeEntry): string {
  if (branch === null || found?.base === branch) return ''
  if (!found) return 'não deu para comparar os commits com a branch principal'
  const { base, ahead, behind } = found, late = behind ? `, e ${commits(behind)} de ${base} que ela não tem` : ''
  return ahead ? `${commits(ahead)} ainda não ${ahead === 1 ? 'juntado' : 'juntados'} a ${base}${late}` : `todos os commits já estão em ${base}${late}`
}
// What removing the folder leaves only in the branch, said before it is confirmed.
export function removalText(entry: WorktreeEntry): string {
  const { branch, commits: found } = entry
  if (!found) return 'Não deu para conferir se a branch tem commits ainda não juntados à principal: confira antes. '
  return found.base !== branch && found.ahead ? `Atenção: ${commits(found.ahead)} ainda não ${found.ahead === 1 ? 'foi juntado' : 'foram juntados'} a ${found.base} e ${found.ahead === 1 ? 'fica' : 'ficam'} só na branch ${branch}. ` : ''
}
// The merge command of a branch with commits to join, or why there is none to copy.
export function mergeOf(entry: WorktreeEntry, entries: WorktreeEntry[]): { command: string } | { why: string } | null {
  const { branch, commits: found } = entry
  if (!branch || !found?.ahead || found.base === branch) return null
  const home = entries.find(each => each.branch === found.base && !each.missing), command = home && mergeCommand(home.path, branch)
  return command ? { command } : { why: home ? 'O nome da branch ou da pasta tem caracteres especiais: faça o merge pelo seu Git.' : `Para juntar, abra antes a branch ${found.base} em alguma pasta do repositório.` }
}
// The repository's worktrees, from the project's modal: open a card in one, or remove its folder. Main refuses what
// could lose work and says why.
export function WorktreesPanel({ workspace, onOpen, onClose }: { workspace: string; onOpen(type: 'terminal' | 'agent', cwd: string): void; onClose(): void }) {
  const [entries, setEntries] = useState<WorktreeEntry[] | null>(null)
  const [removing, setRemoving] = useState(''), [busy, setBusy] = useState(false)
  const [error, setError] = useState(''), [note, setNote] = useState('')
  const load = () => api.worktrees(workspace).then(setEntries, error => setError(ipcMessage(error)))
  useEffect(() => { void load() }, [workspace])
  const remove = async (entry: WorktreeEntry) => {
    setBusy(true); setError(''); setNote('')
    try {
      const { leftover } = await api.worktreeRemove(workspace, entry.path)
      setNote(`Cópia removida; a branch ${entry.branch} continua no repositório.${leftover ? ` Sobraram arquivos em ${entry.path}: apague a pasta à mão se não precisar deles.` : ''}`)
    } catch (error) { setError(ipcMessage(error)) }
    setRemoving('')
    await load()
    setBusy(false)
  }
  const copy = (command: string) => { setError(''); setNote(''); navigator.clipboard.writeText(command).then(() => setNote(`Copiado: ${command}. Rode num terminal; o app não faz o merge.`), () => setError(`Não foi possível copiar. O comando é: ${command}`)) }
  // The merge of a branch: its commits, the last one, and the command to copy.
  const branchLines = (entry: WorktreeEntry) => {
    const text = commitsText(entry), merge = entries && mergeOf(entry, entries)
    return <>{text && <small className="worktree-commits">{text}</small>}
      {merge && <small className="worktree-commits">Último commit: “{entry.commits!.last}”</small>}
      {merge && 'why' in merge && <small className="worktree-commits">{merge.why}</small>}</>
  }
  const mergeButton = (entry: WorktreeEntry) => {
    const merge = entries && mergeOf(entry, entries)
    return merge && 'command' in merge && <button type="button" disabled={busy} title={merge.command} onClick={() => copy(merge.command)}>Copiar comando de merge</button>
  }
  return <Modal label="Cópias separadas (worktrees)" onClose={onClose} onSubmit={onClose}>
    <p className="modal-note">Cada cópia é uma pasta do mesmo repositório com a sua própria branch, para trabalhar em mais de uma feature ao mesmo tempo. Para criar uma, marque a opção ao criar um terminal ou card de agente.</p>
    {error && <p className="modal-error" role="alert">{error}</p>}
    {note && <p className="modal-note" role="status">{note}</p>}
    {!entries ? !error && <p>Lendo o repositório…</p> : <ul className="worktrees">{entries.map(entry => <li key={entry.path}>
      <b>⎇ {entry.branch ?? 'sem branch'}</b>{entry.main && <small> · pasta principal</small>}<small> · {state(entry)}{entry.locked && ' · travado'}</small>
      {branchLines(entry)}
      <span className="worktree-path">{entry.path}</span>
      {entry.uses.length > 0 && <small>Em uso por: {entry.uses.join(', ')}</small>}
      {removing === entry.path
        ? <div role="group" aria-label="Confirmar remoção" className="modal-warning"><p>{removalText(entry)}Apaga esta pasta, inclusive arquivos que o Git ignora (como .env e node_modules). A branch {entry.branch} não é apagada.</p>
            <div className="worktree-actions"><button type="button" disabled={busy} onClick={() => setRemoving('')}>Manter</button><button type="button" disabled={busy} onClick={() => void remove(entry)}>{busy ? 'Removendo…' : 'Confirmar: remover pasta'}</button></div></div>
        : <div className="worktree-actions">
            {!entry.missing && <><button type="button" disabled={busy} onClick={() => onOpen('terminal', entry.cwd)}>Abrir terminal</button><button type="button" disabled={busy} onClick={() => onOpen('agent', entry.cwd)}>Abrir card de agente</button></>}
            {mergeButton(entry)}
            {/* Read again: an agent may have made commits since the panel opened. */}
            {!entry.main && <button type="button" disabled={busy} onClick={() => { setError(''); setBusy(true); void load().then(() => { setRemoving(entry.path); setBusy(false) }) }}>Remover…</button>}
          </div>}
    </li>)}</ul>}
    <p className="modal-note">O app não junta o trabalho sozinho: quando a feature estiver pronta, peça a um agente para fazer o merge da branch ou use o Git.</p>
    <div className="modal-actions"><button type="submit">Fechar</button></div>
  </Modal>
}
