import { setTimeout as delay } from 'node:timers/promises'
import type { AgentRecord, TaskRecord } from 'staticrelay/protocol'
import { AgentAskInput, AgentCancelInput, AgentSpawnInput, AgentStatusInput, exceeds, invokedFrame, invokedName, invokedParent, invokedSettings, invokedUpdate, parentOf, unframed, type InvokedView } from '../../packages/protocol/invoked'
import { EngineRefusal, agentState, type EngineLink, type EngineMirror } from './engine-client'
import { capped } from './requests'

// Contrato 6.7, Agentes invocados: the agent.* methods of the pipe, for an agent card's agent only (the dispatcher takes
// the parent from the authenticated session, never from the input). Everything is read from the engine's own records:
// nothing is kept here but the names being started. An invoked agent gets no stcore server, so it can start none.
export const MAX_RUNNING = 4
// Idle ones stay for a next question; past this many the oldest idle one leaves the engine, and comes back if asked.
export const MAX_KEPT = 8

export class EngineChildren {
  private starting = new Set<string>()
  // Those being put away, until the engine did it; those guard is putting right.
  private leaving = new Map<string, Promise<unknown>>()
  private guarded = new Set<string>()

  async run(engine: EngineLink, parentName: string, title: string, method: string, input: unknown): Promise<InvokedView | InvokedView[]> {
    if (!await engine.connect(true)) throw new Error('The agent engine is not running')
    const parent = () => {
      const record = engine.mirror.agents.get(parentName)
      if (!record || record.removed) throw new Error('Your card has no agent in the agent engine')
      return record
    }
    parent()
    const own = (name: string) => {
      const record = engine.mirror.agents.get(name)
      if (!record || invokedParent(record) !== parentName) throw new Error(`"${name}" is not an agent you started; agent_status without agent lists yours`)
      return record
    }
    if (method === 'agent.status') {
      const { agent } = AgentStatusInput.parse(input)
      if (agent) return view(engine.mirror, own(agent))
      return this.children(engine.mirror, parentName).filter(child => !child.removed).map(child => { const { result: _, ...row } = view(engine.mirror, child); return row })
    }
    if (method === 'agent.cancel') {
      const { agent } = AgentCancelInput.parse(input), task = lastTask(engine.mirror, own(agent).name)
      if (task?.status !== 'running') throw new Error(`"${agent}" is not working on anything`)
      // The engine answers once the turn is over, which may outlast the pipe's call; the task is cancelled before that.
      await Promise.race([engine.command({ type: 'task.cancel', taskId: task.id }), delay(1500, undefined, { ref: false })])
      return view(engine.mirror, own(agent))
    }
    if (method === 'agent.ask') {
      const { agent, text } = AgentAskInput.parse(input), child = own(agent)
      if (this.busy(engine.mirror, child)) throw new Error(`"${agent}" is still working; wait for it with agent_status, or stop it with agent_cancel`)
      return this.start(engine, parentName, agent, invokedFrame(title, text), async () => {
        await this.leaving.get(agent)
        if (own(agent).removed) await engine.command({ type: 'agent.restore', name: agent })
        // The parent's permissions may have narrowed since.
        const update = invokedUpdate(own(agent), parent())
        if (update) await engine.command(update)
      })
    }
    if (method !== 'agent.spawn') throw new Error('Unknown RPC method')
    const { provider, task, model, effort } = AgentSpawnInput.parse(input)
    let n = 1
    while (engine.mirror.agents.has(invokedName(parentName, n)) || this.starting.has(invokedName(parentName, n))) n++
    const name = invokedName(parentName, n)
    return this.start(engine, parentName, name, invokedFrame(title, task), async () => {
      const { cwd } = parent()
      await engine.command({ type: 'agent.add', agent: {
        name, adapter: provider, ...(cwd ? { cwd } : {}), ...(model ? { model } : {}), ...(effort ? { options: { effort } } : {}), ...invokedSettings(parent(), provider), peers: ['user'],
        role: `You were started by the agent of the staticCore card ${JSON.stringify(title)} to do a job for it. Your final message of each turn goes back to it as the answer: make it complete, and say what you did not check. The person sees your work on that card and answers your permission requests there. schedule_message does not work for you: what you schedule is taken back at once.`
      } })
    })
  }

  // What must hold at any time, not only as a task starts, looked at whenever the engine's agents change. An agent that may
  // do more than its parent now may is brought down to it: idle, it is updated; working, it is stopped (held, which
  // is how the card knows why) and updated once its turn is over. And no one below an invoked agent works by schedule,
  // past the limit and out of reach of agent_cancel.
  guard(engine: EngineLink) {
    const m = engine.mirror
    const once = (key: string, act: () => Promise<unknown>) => {
      if (this.guarded.has(key)) return
      this.guarded.add(key)
      void act().then(() => true, error => { console.warn('[engine] invoked agent', key, error instanceof Error ? error.message : error); return false })
        .then(done => { this.guarded.delete(key); if (done) this.guard(engine) })
    }
    for (const { id, agent } of m.schedules.values()) if (family(m, agent).some(name => invokedParent(m.agents.get(name)))) once(`schedule ${id}`, () => engine.command({ type: 'schedule.remove', scheduleId: id }))
    for (const agent of m.agents.values()) {
      const parent = m.agents.get(invokedParent(agent) ?? '')
      if (!parent || parent.removed || agent.removed) continue
      const update = invokedUpdate(agent, parent), wide = !!update && exceeds(agent, invokedSettings(parent, agent.adapter))
      if (agent.busy) { if (wide && !agent.held) once(agent.name, () => engine.command({ type: 'turn.interrupt', agent: agent.name, hold: true, tasks: true })) }
      else if (update) once(agent.name, async () => {
        const below = wide ? [...m.tasks.values()].filter(task => task.status === 'running' && family(m, task.from).includes(agent.name)) : []
        await engine.command(update)
        await Promise.allSettled(below.map(task => engine.command({ type: 'task.cancel', taskId: task.id })))
      })
    }
  }

  private children = (m: EngineMirror, parent: string) => [...m.agents.values()].filter(agent => invokedParent(agent) === parent)
  private busy = (m: EngineMirror, agent: AgentRecord) => this.starting.has(agent.name) || !agent.removed && (agent.busy || lastTask(m, agent.name)?.status === 'running')
  // Before one more is in the engine (its name is already held in starting). The choice is made and held in one step.
  private async makeRoom(engine: EngineLink, parent: string) {
    const m = engine.mirror, kept = this.children(m, parent).filter(child => !child.removed && !this.leaving.has(child.name))
    const size = new Set([...kept.map(child => child.name), ...[...this.starting].filter(name => invokedParent({ name }) === parent)]).size
    const last = (child: AgentRecord) => lastTask(m, child.name)?.id ?? 0
    const oldest = size > MAX_KEPT ? kept.filter(child => !this.busy(m, child)).sort((a, b) => last(a) - last(b))[0]?.name : undefined
    if (!oldest) return
    // One the engine no longer has (its card's sync took it) left room all the same.
    const gone = engine.command({ type: 'agent.remove', name: oldest }).catch(error => { if (!(error instanceof EngineRefusal)) throw error }).finally(() => this.leaving.delete(oldest))
    this.leaving.set(oldest, gone)
    await gone
  }
  // One task for the agent once `prepare` has put it in the engine. The limit is checked and the name held in one step,
  // so that calls side by side never go past it.
  private async start(engine: EngineLink, parent: string, name: string, text: string, prepare: () => Promise<void>): Promise<InvokedView> {
    const running = new Set([...this.children(engine.mirror, parent).filter(child => this.busy(engine.mirror, child)).map(child => child.name), ...[...this.starting].filter(each => invokedParent({ name: each }) === parent)])
    if (running.size >= MAX_RUNNING) throw new Error(`You already have ${running.size} agents working, the most allowed; wait for one with agent_status, or stop it with agent_cancel`)
    const known = engine.mirror.agents.has(name)
    this.starting.add(name)
    try {
      await this.makeRoom(engine, parent)
      await prepare()
      const { taskId } = await engine.command({ type: 'task.start', to: name, text }) as { taskId: number }
      // The engine's event normally comes before its answer; the view is of this task, never of an earlier one.
      for (let tries = 0; !engine.mirror.tasks.has(taskId) && tries < 40; tries++) await delay(25)
      const child = engine.mirror.agents.get(name), task = engine.mirror.tasks.get(taskId)
      if (!child || !task) throw new Error('the engine has not reported it yet')
      return view(engine.mirror, child, task)
    } catch (error) {
      if (!(error instanceof EngineRefusal)) throw new Error(`The agent engine did not confirm it (${error instanceof Error ? error.message : error}); "${name}" may be working: check agent_status before any retry`)
      if (!known) await engine.command({ type: 'agent.remove', name }).catch(() => {})
      throw new Error(`The agent engine refused it: ${error.message}`)
    } finally { this.starting.delete(name) }
  }
}
// The agent and everyone above it.
function family(m: EngineMirror, name: string): string[] {
  const names: string[] = []
  for (let at: string | undefined = name; at && !names.includes(at); at = parentOf(m.agents.get(at))) names.push(at)
  return names
}
function lastTask(m: EngineMirror, name: string): TaskRecord | undefined {
  let last: TaskRecord | undefined
  for (const task of m.tasks.values()) if (task.to === name && (!last || task.id > last.id)) last = task
  return last
}
function view(m: EngineMirror, agent: AgentRecord, task = lastTask(m, agent.name)): InvokedView {
  const model = agent.model ?? agent.status?.model
  // Only guard holds an invoked agent; its next task lets it go.
  const result = task?.status === 'interrupted' && agent.held ? "stopped because your card's permissions were narrowed; agent_ask goes on with the new ones" : task?.result
  return { agent: agent.name, provider: agent.adapter, ...(model ? { model } : {}),
    state: !task ? 'interrupted' : task.status !== 'running' ? task.status : agentState(m, agent.name) === 'waiting' ? 'waiting' : 'running',
    task: unframed(task?.text ?? '').slice(0, 300), ...(result ? { result: capped(result, '\n[cut at 128 KiB]') } : {}) }
}
