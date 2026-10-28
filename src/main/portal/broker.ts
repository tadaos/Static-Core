import type { WebContents } from 'electron'
import { PortalCommand, PortalCommandResult, PortalDialog, PortalErrorCode, type PORTAL_KEYS, type PortalBinding, type PortalNode, type PortalOperation } from '../../../packages/protocol/portal'
import type { PortalViews } from './views'

export type PortalActor = { workspaceId: string; agentId: string; generation: number; name: string }
export type PortalBrokerDependencies = {
  views: PortalViews
  permits(actor: PortalActor, binding: PortalBinding): boolean
  live(actor: PortalActor): boolean
  revokeNode(node: PortalNode): void
  now?: () => number
  timeoutMs?: { navigate: number; other: number }
}
type Job = {
  actor: PortalActor
  binding: PortalBinding
  operation: PortalOperation
  controller: AbortController
  acted: boolean
  ownNavigation: boolean
  guestId?: number
  driverStarted?: boolean
  resolve(result: PortalCommandResult): void
  timer: ReturnType<typeof setTimeout>
}
// paged: Page events enabled, so the page's dialogs reach `dialog` (open until Page.javascriptDialogClosed) and wake
// `opened`, the waits a dialog interrupts.
type Connection = { guest: WebContents; node: PortalNode; blocked: boolean; attached: boolean; paged: boolean; dialog?: PortalDialog; opened: Set<() => void>; world?: { generation: number; id: number }; dispose(): void }
const key = (node: PortalNode) => `${node.workspaceId}:${node.portalId}`
const debuggerOwners = new WeakSet<object>()
const failure = (job: Job, code: PortalErrorCode): PortalCommandResult => ({ ok: false, binding: { ...job.binding }, code, mayHaveActed: job.acted })

// Fixed source only. Selector/text are JSON arguments, never executable agent-supplied JavaScript.
const probe = function (input: { mode: string; selector?: string; maxChars?: number; point?: { x: number; y: number }; text?: string; expected?: string; by?: number }) {
  const error = (code: string) => ({ error: code })
  const visible = (element: Element) => {
    if (element.closest('[hidden],[inert],[aria-hidden="true"]') || element.getClientRects().length === 0) return false
    for (let parent: Element | null = element; parent; parent = parent.parentElement) {
      const style = getComputedStyle(parent)
      if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse' || style.opacity === '0' || style.contentVisibility === 'hidden') return false
    }
    return true
  }
  let element: Element | null = document.body
  if (input.selector) {
    let matches: NodeListOf<Element>
    try { matches = document.querySelectorAll(input.selector) } catch { return error('portal_selector_invalid') }
    if (matches.length > 1) return error('portal_selector_ambiguous')
    if (!matches.length) return error('portal_not_ready')
    element = matches[0]
  } else if (['type', 'insert', 'verify'].includes(input.mode)) element = document.activeElement
  if (input.mode === 'viewport') return { width: innerWidth, height: innerHeight }
  if (!element || !visible(element)) return error('portal_not_ready')
  if (element.closest('iframe,frame,input[type=password],input[type=hidden]')) return error(['type', 'insert', 'verify'].includes(input.mode) ? 'portal_target_not_editable' : 'portal_forbidden')
  if (input.mode === 'scroll') {
    if (input.selector) element.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
    else scrollBy({ top: input.by ?? 0, behavior: 'instant' })
    return { acted: true }
  }
  if (input.mode === 'focus') {
    if (!(element instanceof HTMLElement)) return error('portal_not_ready')
    element.focus()
    return document.activeElement === element ? { focused: true } : error('portal_not_ready')
  }
  if (input.mode === 'read') {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    let text = ''
    let truncated = false
    while (walker.nextNode()) {
      const parent = walker.currentNode.parentElement
      if (!parent || parent.closest('script,style,noscript,iframe,frame,textarea,input,select') || !visible(parent)) continue
      const value = walker.currentNode.textContent ?? ''
      const remaining = (input.maxChars ?? 32768) - text.length
      if (value.length > remaining) {
        text += value.slice(0, remaining)
        truncated = true
        break
      }
      text += value
    }
    return { text, truncated }
  }
  if (['type', 'insert', 'verify'].includes(input.mode)) {
    // D51a (live test 6, 2026-10-28): a date picker has no caret to type at. Its whole value is set in the HTML format,
    // checked as the browser itself sanitizes it (an impossible day becomes empty) and against min/max, before any effect.
    const formats: Record<string, RegExp> = { date: /^\d{4}-\d{2}-\d{2}$/, time: /^\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?$/, 'datetime-local': /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?$/, month: /^\d{4}-\d{2}$/, week: /^\d{4}-W\d{2}$/ }
    const dated = element instanceof HTMLInputElement && Object.prototype.hasOwnProperty.call(formats, element.type) ? element : null
    const editable = element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement && ['text', 'search', 'email', 'url', 'tel', 'number'].includes(element.type) || !!dated || element instanceof HTMLElement && element.isContentEditable
    if (!editable || element.matches(':disabled,[readonly]') || element.closest('[contenteditable=false]')) return error('portal_target_not_editable')
    if (input.mode === 'verify') {
      const actual = element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement ? element.value : element.textContent ?? ''
      return { verified: actual === input.expected && element.isConnected }
    }
    if (dated) {
      const scratch = document.createElement('input')
      scratch.type = dated.type
      scratch.min = dated.min
      scratch.max = dated.max
      scratch.value = input.text!
      if (!formats[dated.type].test(input.text!) || scratch.value === '' || scratch.validity.rangeUnderflow || scratch.validity.rangeOverflow) return error('portal_value_invalid')
    }
    if (input.mode === 'insert' && dated) {
      // As a user picking a value: the whole value replaced, then input and change.
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(dated, input.text!)
      const expected = dated.value
      dated.dispatchEvent(new Event('input', { bubbles: true, composed: true }))
      dated.dispatchEvent(new Event('change', { bubbles: true }))
      return { verified: dated.value === expected && expected !== '' && dated.isConnected, expected }
    }
    if (input.mode === 'insert') {
      const text = input.text!
      let expected: string
      if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
        const start = element.selectionStart ?? element.value.length
        const end = element.selectionEnd ?? start
        expected = element.value.slice(0, start) + text + element.value.slice(end)
        const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
        Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(element, expected)
        if (element.selectionStart !== null) element.setSelectionRange(start + text.length, start + text.length)
      } else {
        const selection = document.getSelection()
        const range = selection?.rangeCount && element.contains(selection.getRangeAt(0).commonAncestorContainer) ? selection.getRangeAt(0) : document.createRange()
        if (!selection?.rangeCount || !element.contains(range.commonAncestorContainer)) {
          range.selectNodeContents(element)
          range.collapse(false)
        }
        range.deleteContents()
        const node = document.createTextNode(text)
        range.insertNode(node)
        range.setStartAfter(node)
        range.collapse(true)
        selection?.removeAllRanges()
        selection?.addRange(range)
        expected = element.textContent ?? ''
      }
      element.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: text }))
      const actual = element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement ? element.value : element.textContent ?? ''
      return { verified: actual === expected && element.isConnected, expected }
    }
    return { editable: true }
  }
  // A control below the card's fold is brought into view before its point is taken (D42).
  if (input.mode === 'click' && input.selector) element.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
  const rect = element.getBoundingClientRect()
  const point = input.point ??{ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
  if (point.x < 0 || point.y < 0 || point.x >= innerWidth || point.y >= innerHeight) return error('portal_out_of_bounds')
  const hit = document.elementFromPoint(point.x, point.y)
  if (!hit || hit.closest('iframe,frame') || input.selector && hit !== element && !element.contains(hit)) return error('portal_not_ready')
  return point
}

const KEYS: Record<(typeof PORTAL_KEYS)[number], { key: string; code: string; vk: number; text?: string }> = {
  Enter: { key: 'Enter', code: 'Enter', vk: 13, text: '\r' }, Escape: { key: 'Escape', code: 'Escape', vk: 27 }, Tab: { key: 'Tab', code: 'Tab', vk: 9 },
  Backspace: { key: 'Backspace', code: 'Backspace', vk: 8 }, Delete: { key: 'Delete', code: 'Delete', vk: 46 }, Space: { key: ' ', code: 'Space', vk: 32, text: ' ' },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', vk: 38 }, ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', vk: 40 }, ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', vk: 39 }, Home: { key: 'Home', code: 'Home', vk: 36 }, End: { key: 'End', code: 'End', vk: 35 },
  PageUp: { key: 'PageUp', code: 'PageUp', vk: 33 }, PageDown: { key: 'PageDown', code: 'PageDown', vk: 34 }
}

export class PortalBroker {
  private queues = new Map<string, Job[]>()
  private active = new Map<string, Job>()
  private connections = new Map<number, Connection>()
  private driverTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private closing = false
  private unsubscribe: () => void
  constructor(private deps: PortalBrokerDependencies) {
    this.unsubscribe = deps.views.lifecycle.onInvalidate((binding, context) => {
      const active = this.active.get(key(binding))
      if (context.owner === active && active?.operation.command === 'navigate') {
        active.binding = deps.views.lifecycle.snapshot({ workspaceId: binding.workspaceId, portalId: binding.portalId }).binding
        active.ownNavigation = true
        this.showDriver(active)
        this.cancelQueued(binding, 'portal_generation_changed')
        return
      }
      this.cancel(binding, context.cause === 'destroy' ? 'portal_destroyed' : 'portal_generation_changed')
      if (context.cause === 'destroy') {
        for (const [id, connection] of this.connections) {
          if (key(connection.node) !== key(binding)) continue
          connection.dispose()
          this.connections.delete(id)
        }
      }
    })
  }
  private guard(job: Job): void {
    if (job.controller.signal.aborted) throw new Error(String(job.controller.signal.reason))
    if (this.closing) throw new Error('portal_shutdown')
    this.deps.views.lifecycle.require(job.binding)
    if (!this.deps.live(job.actor)) throw new Error('portal_forbidden')
    if (job.actor.workspaceId !== job.binding.workspaceId || !job.ownNavigation && !this.deps.permits(job.actor, job.binding)) throw new Error('portal_forbidden')
  }
  private showDriver(job: Job): void {
    let domain = ''
    try {
      const url = job.operation.command === 'navigate' ? job.operation.url : this.deps.views.lifecycle.snapshot({ workspaceId: job.binding.workspaceId, portalId: job.binding.portalId }).url
      domain = new URL(url).hostname.slice(0, 253)
    } catch { /* Blank Portal. */ }
    this.deps.views.lifecycle.update(job.binding, { driving: true, driver: { agentId: job.actor.agentId, name: job.actor.name.replace(/[\p{Cc}\p{Cf}]/gu, '').slice(0, 128), domain } })
  }
  execute(actor: PortalActor, input: unknown): Promise<PortalCommandResult> {
    const parsed = PortalCommand.safeParse(input)
    if (!parsed.success) return Promise.reject(new Error('portal_limit_exceeded'))
    const nodeKey = key(parsed.data.binding)
    const queue = this.queues.get(nodeKey) ?? []
    if (queue.length >= 16) return Promise.resolve({ ok: false, binding: parsed.data.binding, code: 'portal_busy', mayHaveActed: false })
    return new Promise(resolve => {
      const job: Job = { ...parsed.data, actor: { ...actor }, controller: new AbortController(), acted: false, ownNavigation: false, resolve, timer: undefined! }
      const timeout = parsed.data.operation.command === 'navigate' ? this.deps.timeoutMs?.navigate ?? 15000 : this.deps.timeoutMs?.other ?? 5000
      job.timer = setTimeout(() => {
        job.controller.abort('portal_timeout')
        const index = queue.indexOf(job)
        if (index >= 0) {
          queue.splice(index, 1)
          job.resolve(failure(job, 'portal_timeout'))
        }
      }, timeout)
      queue.push(job)
      this.queues.set(nodeKey, queue)
      void this.pump(nodeKey)
    })
  }
  private async pump(nodeKey: string): Promise<void> {
    if (this.active.has(nodeKey)) return
    const queue = this.queues.get(nodeKey)
    const job = queue?.shift()
    if (!job) {
      this.queues.delete(nodeKey)
      return
    }
    this.active.set(nodeKey, job)
    try {
      this.guard(job)
      this.deps.views.lifecycle.update(job.binding, { hasGrant: true, error: null })
      this.showDriver(job)
      job.driverStarted = true
      clearTimeout(this.driverTimers.get(nodeKey))
      const data = await this.run(job)
      this.guard(job)
      job.resolve(PortalCommandResult.parse({ ok: true, binding: { ...job.binding }, data, ...this.opened(job) }))
    } catch (error) {
      const code = PortalErrorCode.safeParse(error instanceof Error ? error.message : '')
      // D51b: a click, key or answer that opened a dialog did act; the page now waits for the agent's answer (Electron 44
      // probe 2026-10-28: the input event's own reply only comes once the dialog closes).
      if (code.success && code.data === 'portal_dialog_open' && job.acted && ['click', 'key', 'dialog'].includes(job.operation.command)) {
        job.resolve(PortalCommandResult.parse({ ok: true, binding: { ...job.binding }, data: { acted: true }, ...this.opened(job) }))
        return
      }
      const result: PortalCommandResult = { ...failure(job, code.success ? code.data : 'portal_transport_failed'), ...this.opened(job) }
      if (job.driverStarted && !result.ok) {
        try { this.deps.views.lifecycle.update(job.binding, { error: { code: result.code, mayHaveActed: result.mayHaveActed } }) } catch { /* Retired generation. */ }
      }
      job.resolve(result)
    } finally {
      clearTimeout(job.timer)
      if (job.driverStarted) {
        try { this.deps.views.lifecycle.update(job.binding, { driving: false }) } catch { /* Retired target. */ }
        const timer = setTimeout(() => {
          this.driverTimers.delete(nodeKey)
          try { this.deps.views.lifecycle.update(job.binding, { driver: null }) } catch { /* Old instance. */ }
        }, 10000)
        timer.unref()
        if (this.closing) clearTimeout(timer)
        else this.driverTimers.set(nodeKey, timer)
      }
      if (job.controller.signal.aborted) {
        // An aborted job's command may still be in flight: its session is detached, never reused. Only another owner
        // taking the debugger (detached, above) blocks the Portal until Retomar automação; after the broker's own abort
        // (a timeout, D48) the next job attaches again, if no one else holds the debugger by then.
        let blocked = false
        for (const [id, connection] of this.connections) {
          if (connection.guest.id !== job.guestId) continue
          blocked ||= connection.blocked
          connection.dispose()
          connection.attached = false
          if (!connection.blocked) this.connections.delete(id)
        }
        if (blocked) this.cancelQueued(job.binding, 'portal_debugger_detached')
      }
      this.active.delete(nodeKey)
      void this.pump(nodeKey)
    }
  }
  private connection(job: Job): Connection {
    this.guard(job)
    const guest = this.deps.views.guest(job.binding)
    job.guestId = guest.id
    let connection = this.connections.get(guest.id)
    if (connection?.blocked) throw new Error('portal_debugger_detached')
    if (connection) return connection
    if (guest.debugger.isAttached() || debuggerOwners.has(guest.debugger)) throw new Error('portal_debugger_detached')
    try { guest.debugger.attach('1.3') } catch {
      if (guest.debugger.isAttached()) throw new Error('portal_debugger_detached')
      try { guest.debugger.attach() } catch { throw new Error('portal_debugger_detached') }
    }
    debuggerOwners.add(guest.debugger)
    const detached = () => {
      connection!.blocked = true
      connection!.attached = false
      debuggerOwners.delete(guest.debugger)
      this.cancel(job.binding, 'portal_debugger_detached')
    }
    guest.debugger.on('detach', detached)
    const navigating = (_event: unknown, _url: string, inPlace: boolean, mainFrame: boolean) => {
      if (mainFrame && !inPlace) connection!.world = undefined
    }
    guest.on('did-start-navigation', navigating)
    const message = (_event: unknown, method: string, params: Record<string, unknown> | undefined) => {
      if (method === 'Page.javascriptDialogOpening') {
        const type = PortalDialog.shape.type.safeParse(params?.type)
        connection!.dialog = { type: type.success ? type.data : 'alert', message: String(params?.message ?? '').slice(0, 4096), defaultPrompt: String(params?.defaultPrompt ?? '').slice(0, 4096) }
        for (const opened of [...connection!.opened]) opened()
      }
      if (method === 'Page.javascriptDialogClosed') connection!.dialog = undefined
    }
    guest.debugger.on('message', message)
    connection = { guest, node: { workspaceId: job.binding.workspaceId, portalId: job.binding.portalId }, blocked: false, attached: true, paged: false, opened: new Set(), dispose: () => {
      guest.debugger.removeListener('detach', detached)
      guest.debugger.removeListener('message', message)
      guest.removeListener('did-start-navigation', navigating)
      debuggerOwners.delete(guest.debugger)
      if (connection!.attached && !guest.isDestroyed()) {
        try { guest.debugger.detach() } catch { /* Target may already be gone. */ }
      }
    } }
    this.connections.set(guest.id, connection)
    return connection
  }
  // A dialog opening ends the wait too: the page is blocked and the command's reply would only come after the answer.
  // One already known (opened between two commands) stops the next before it is sent; only `answering` goes to it.
  private async wait<T>(job: Job, work: () => Promise<T>, answering?: PortalDialog): Promise<T> {
    this.guard(job)
    const connection = job.guestId === undefined ? undefined : this.connections.get(job.guestId)
    let abort!: () => void
    let opened!: () => void
    try {
      return await Promise.race([Promise.resolve().then(() => {
        this.guard(job)
        if (connection?.dialog && connection.dialog !== answering) throw new Error('portal_dialog_open')
        return work()
      }), new Promise<never>((_resolve, reject) => {
        abort = () => reject(new Error(String(job.controller.signal.reason)))
        opened = () => reject(new Error('portal_dialog_open'))
        connection?.opened.add(opened)
        job.controller.signal.addEventListener('abort', abort, { once: true })
        if (job.controller.signal.aborted) abort()
      })])
    } finally {
      job.controller.signal.removeEventListener('abort', abort)
      connection?.opened.delete(opened)
    }
  }
  // The connection with Page events on (D51b), before any command of the job.
  private async attach(job: Job): Promise<Connection> {
    const connection = this.connection(job)
    if (!connection.paged) {
      await this.wait(job, () => connection.guest.debugger.sendCommand('Page.enable'))
      connection.paged = true
    }
    return connection
  }
  private opened(job: Job): { dialog?: PortalDialog } {
    const dialog = job.guestId === undefined ? undefined : this.connections.get(job.guestId)?.dialog
    return dialog ? { dialog: { ...dialog } } : {}
  }
  private async cdp(job: Job, method: string, params?: Record<string, unknown>, effect = false, answering?: PortalDialog): Promise<any> {
    const connection = await this.attach(job)
    this.guard(job)
    const response = await this.wait(job, () => {
      if (effect) job.acted = true
      return connection.guest.debugger.sendCommand(method, params)
    }, answering)
    this.guard(job)
    return response
  }
  private async inspect(job: Job, mode: string, expected?: string): Promise<any> {
    const connection = this.connection(job)
    if (connection.world?.generation !== job.binding.generation) {
      const tree = await this.cdp(job, 'Page.getFrameTree')
      if (typeof tree.frameTree?.frame?.id !== 'string') throw new Error('portal_not_ready')
      const world = await this.cdp(job, 'Page.createIsolatedWorld', { frameId: tree.frameTree.frame.id, worldName: 'staticcore-portal' })
      if (!Number.isInteger(world.executionContextId)) throw new Error('portal_not_ready')
      connection.world = { generation: job.binding.generation, id: world.executionContextId }
    }
    const operation = job.operation
    const args = { mode, ...('selector' in operation ? { selector: operation.selector } : {}), ...('point' in operation ? { point: operation.point } : {}), ...('maxChars' in operation ? { maxChars: operation.maxChars } : {}), ...('by' in operation ? { by: operation.by } : {}), ...(['type', 'insert'].includes(mode) && operation.command === 'type' ? { text: operation.text } : {}), ...(mode === 'verify' ? { expected } : {}) }
    const response = await this.cdp(job, 'Runtime.evaluate', { expression: `(${probe.toString()})(${JSON.stringify(args)})`, contextId: connection.world.id, returnByValue: true, awaitPromise: false }, ['insert', 'scroll', 'focus'].includes(mode))
    if (response.exceptionDetails || !response.result || !response.result.value) throw new Error('portal_transport_failed')
    const value = response.result.value
    if (value.error) throw new Error(PortalErrorCode.safeParse(value.error).success ? value.error : 'portal_transport_failed')
    return value
  }
  private async run(job: Job): Promise<unknown> {
    const operation = job.operation
    // D51c: main's record of the page's downloads; no CDP, so an open dialog does not hide it.
    if (operation.command === 'downloads') return { downloads: this.deps.views.downloads(job.binding).slice(-20) }
    // D51b: an open dialog blocks the page; only the agent's answer goes to it, never an automatic one. A dialog
    // already open when the Portal's first command attaches stays unseen: Page.enable itself waits for it to close.
    const connection = await this.attach(job)
    if (operation.command === 'dialog') {
      const answered = connection.dialog
      if (!answered) throw new Error('portal_no_dialog')
      if (operation.text !== undefined && answered.type !== 'prompt') throw new Error('portal_value_invalid')
      await this.cdp(job, 'Page.handleJavaScriptDialog', { accept: operation.action === 'accept', ...(operation.text !== undefined ? { promptText: operation.text } : {}) }, true, answered)
      if (connection.dialog === answered) connection.dialog = undefined
      return { acted: true }
    }
    if (connection.dialog) throw new Error('portal_dialog_open')
    if (operation.command === 'navigate') {
      await this.wait(job, () => this.deps.views.navigate({ workspaceId: job.binding.workspaceId, portalId: job.binding.portalId, url: operation.url }, {
        owner: job,
        signal: job.controller.signal,
        domReady: true,
        beforeLoad: () => {
          this.guard(job)
          job.acted = true
        }
      }))
      const state = this.deps.views.lifecycle.snapshot({ workspaceId: job.binding.workspaceId, portalId: job.binding.portalId })
      return { url: state.url, title: state.title }
    }
    if (operation.command === 'read') return this.inspect(job, 'read')
    if (operation.command === 'click') {
      const point = await this.inspect(job, 'click')
      await this.cdp(job, 'Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount: 1 }, true)
      await this.cdp(job, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount: 1 }, true)
      return { acted: true }
    }
    if (operation.command === 'type') {
      await this.inspect(job, 'type')
      // Native DOM editing works with an unfocused guest and never steals the user's PTY focus.
      const inserted = await this.inspect(job, 'insert')
      if (inserted.verified !== true || typeof inserted.expected !== 'string') throw new Error('portal_transport_failed')
      const verified = await this.inspect(job, 'verify', inserted.expected)
      if (verified.verified !== true) throw new Error('portal_transport_failed')
      return { acted: true }
    }
    if (operation.command === 'scroll') return this.inspect(job, 'scroll')
    if (operation.command === 'key') {
      if (operation.selector) await this.inspect(job, 'focus')
      const key = KEYS[operation.key]
      // keyDown with text lets Enter submit a form and Space press a button, as a real key would.
      await this.cdp(job, 'Input.dispatchKeyEvent', { type: key.text ? 'keyDown' : 'rawKeyDown', key: key.key, code: key.code, windowsVirtualKeyCode: key.vk, ...(key.text ? { text: key.text, unmodifiedText: key.text } : {}) }, true)
      await this.cdp(job, 'Input.dispatchKeyEvent', { type: 'keyUp', key: key.key, code: key.code, windowsVirtualKeyCode: key.vk }, true)
      return { acted: true }
    }
    const viewport = await this.inspect(job, 'viewport')
    if (!Number.isInteger(viewport.width) || !Number.isInteger(viewport.height) || viewport.width < 1 || viewport.height < 1 || viewport.width > 4096 || viewport.height > 4096) throw new Error('portal_limit_exceeded')
    const image = await this.cdp(job, 'Page.captureScreenshot', { format: 'png', captureBeyondViewport: false, fromSurface: true })
    if (typeof image.data !== 'string' || image.data.length > 4 * 1024 * 1024 || !/^[A-Za-z0-9+/]*={0,2}$/.test(image.data)) throw new Error('portal_limit_exceeded')
    const bytes = Buffer.from(image.data, 'base64')
    if (bytes.length < 24 || !bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) || bytes.toString('ascii', 12, 16) !== 'IHDR') throw new Error('portal_transport_failed')
    const width = bytes.readUInt32BE(16)
    const height = bytes.readUInt32BE(20)
    if (width < 1 || height < 1 || width > 4096 || height > 4096) throw new Error('portal_limit_exceeded')
    return { format: 'png', data: image.data, width, height }
  }
  private cancelQueued(node: PortalNode, code: PortalErrorCode): void {
    for (const job of this.queues.get(key(node))?.splice(0) ?? []) {
      clearTimeout(job.timer)
      job.controller.abort(code)
      job.resolve(failure(job, code))
    }
  }
  cancel(node: PortalNode, code: PortalErrorCode = 'portal_forbidden'): void {
    this.active.get(key(node))?.controller.abort(code)
    this.cancelQueued(node, code)
  }
  permissionRevoked(node: PortalNode, owner?: object): void {
    const active = this.active.get(key(node))
    if (owner === active && active?.operation.command === 'navigate') {
      this.cancelQueued(node, 'portal_generation_changed')
      return
    }
    this.cancel(node, 'portal_forbidden')
  }
  permits(actor: PortalActor, binding: PortalBinding): boolean {
    try {
      this.deps.views.lifecycle.require(binding)
      return this.deps.live(actor) && this.deps.permits(actor, binding)
    } catch {
      return false
    }
  }
  // The page's open dialog, as the broker last saw it (D51b), for stcore portal list.
  dialog(node: PortalNode): PortalDialog | undefined {
    for (const connection of this.connections.values()) if (key(connection.node) === key(node) && connection.dialog) return { ...connection.dialog }
    return undefined
  }
  recover(node: PortalNode): PortalBinding {
    const state = this.deps.views.lifecycle.snapshot(node)
    const guest = this.deps.views.guest(state.binding)
    const previous = this.connections.get(guest.id)
    if (previous?.blocked && guest.debugger.isAttached()) throw new Error('portal_debugger_detached')
    previous?.dispose()
    this.connections.delete(guest.id)
    return this.deps.views.targetChanged(state.binding)
  }
  interrupt(workspaceId: string, portalId: string): void {
    const node = { workspaceId, portalId }
    this.cancel(node, 'portal_cancelled')
    clearTimeout(this.driverTimers.get(key(node)))
    this.driverTimers.delete(key(node))
    const state = this.deps.views.lifecycle.snapshot(node)
    this.deps.views.lifecycle.update(state.binding, { driver: null, driving: false })
    this.deps.revokeNode(node)
  }
  close(): void {
    this.closing = true
    this.unsubscribe()
    for (const job of this.active.values()) this.cancel(job.binding, 'portal_shutdown')
    for (const queue of this.queues.values()) if (queue[0]) this.cancelQueued(queue[0].binding, 'portal_shutdown')
    for (const connection of this.connections.values()) connection.dispose()
    this.connections.clear()
    for (const timer of this.driverTimers.values()) clearTimeout(timer)
    this.driverTimers.clear()
  }
}
