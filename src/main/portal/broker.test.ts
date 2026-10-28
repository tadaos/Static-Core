import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { runInNewContext } from 'node:vm'
import { expect, it, vi } from 'vitest'
import { PortalBroker } from './broker'
import { PortalLifecycle } from './lifecycle'
import type { PortalViews } from './views'
import type { PortalOperation } from '../../../packages/protocol/portal'

function fixture(timeout = 3000) {
  const lifecycle = new PortalLifecycle()
  const node = { workspaceId: randomUUID(), portalId: randomUUID() }
  let binding = lifecycle.create(node)
  let allowed = true
  let live = true
  let attached = false
  const debug = Object.assign(new EventEmitter(), {
    isAttached: vi.fn(() => attached),
    attach: vi.fn(() => { attached = true }),
    detach: vi.fn(() => { attached = false }),
    sendCommand: vi.fn(async (method: string, params?: Record<string, any>): Promise<any> => {
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } }
      if (method === 'Page.createIsolatedWorld') return { executionContextId: 1 }
      if (method === 'Runtime.evaluate') {
        const expression = params!.expression as string
        const input = JSON.parse(expression.slice(expression.lastIndexOf(')(') + 2, -1))
        return { result: { value: input.mode === 'read' ? { text: 'visible', truncated: false } : input.mode === 'viewport' ? { width: 800, height: 600 } : input.mode === 'click' ? { x: 20, y: 30 } : { editable: true } } }
      }
      return {}
    })
  })
  const guest = Object.assign(new EventEmitter(), { id: 1, debugger: debug, isDestroyed: () => false })
  const views = {
    lifecycle,
    downloads: vi.fn((_node: unknown) => [] as unknown[]),
    guest: (current: typeof binding) => { lifecycle.require(current); return guest },
    targetChanged: (current: typeof binding) => { binding = lifecycle.changeGeneration(current); return binding },
    navigate: vi.fn(async (_input: unknown, options?: any) => {
      options?.beforeLoad?.()
      binding = lifecycle.changeGeneration(binding, { cause: 'navigation', owner: options?.owner })
      lifecycle.update(binding, { url: 'http://localhost:3000/', title: 'Local' })
    })
  }
  const revokeNode = vi.fn(() => { allowed = false })
  const broker = new PortalBroker({ views: views as unknown as PortalViews, permits: () => allowed, live: () => live, revokeNode, timeoutMs: { navigate: timeout, other: timeout } })
  const actor = { workspaceId: node.workspaceId, agentId: randomUUID(), generation: 1, name: 'agent' }
  const execute = (operation: PortalOperation) => broker.execute(actor, { binding, operation })
  return { broker, execute, lifecycle, views, debug, actor, node, binding: () => binding, revoke: () => { allowed = false }, exit: () => { live = false }, revokeNode }
}
it('serializes one CDP transaction and refuses old generation or missing grant before attach', async () => {
  const f = fixture()
  const first = f.execute({ command: 'read', maxChars: 10 })
  const second = f.execute({ command: 'click', point: { x: 1, y: 2 } })
  expect((await first).ok).toBe(true)
  expect((await second).ok).toBe(true)
  expect(f.debug.attach).toHaveBeenCalledOnce()
  expect(f.debug.sendCommand.mock.calls.map(call => call[0])).toEqual(['Page.enable', 'Page.getFrameTree', 'Page.createIsolatedWorld', 'Runtime.evaluate', 'Runtime.evaluate', 'Input.dispatchMouseEvent', 'Input.dispatchMouseEvent'])
  const old = f.binding()
  f.views.targetChanged(old)
  expect(await f.broker.execute(f.actor, { binding: old, operation: { command: 'read', maxChars: 1 } })).toMatchObject({ code: 'portal_generation_changed', mayHaveActed: false })
  f.revoke()
  expect(await f.execute({ command: 'read', maxChars: 1 })).toMatchObject({ code: 'portal_forbidden', mayHaveActed: false })
  f.broker.close()
})
it.each(['portal_selector_ambiguous', 'portal_out_of_bounds', 'portal_target_not_editable'] as const)('refuses %s before input effects', async code => {
  const f = fixture()
  const normal = f.debug.sendCommand.getMockImplementation()!
  f.debug.sendCommand.mockImplementation((method, params) => method === 'Runtime.evaluate' ? Promise.resolve({ result: { value: { error: code } } }) : normal(method, params))
  const operation: PortalOperation = code === 'portal_target_not_editable' ? { command: 'type', selector: 'input[type=password]', text: 'test' } : { command: 'click', point: { x: 9999, y: 9999 } }
  expect(await f.execute(operation)).toMatchObject({ ok: false, code, mayHaveActed: false })
  expect(f.debug.sendCommand).toHaveBeenCalledTimes(4)
  f.broker.close()
})
it('revalidates revoke after await and sends no subsequent input command', async () => {
  const f = fixture()
  f.debug.sendCommand.mockImplementation(async () => {
    f.revoke()
    return { result: { value: { x: 1, y: 1 } } }
  })
  expect(await f.execute({ command: 'click', point: { x: 1, y: 1 } })).toMatchObject({ code: 'portal_forbidden', mayHaveActed: false })
  expect(f.debug.sendCommand).toHaveBeenCalledOnce()
  f.broker.close()
})
it('timeout after mouse press is uncertain, detaches its session, and never retries', async () => {
  vi.useFakeTimers()
  const f = fixture(30)
  const normal = f.debug.sendCommand.getMockImplementation()!
  f.debug.sendCommand.mockImplementation((method, params) => method === 'Input.dispatchMouseEvent' ? new Promise(() => {}) : normal(method, params))
  const pending = f.execute({ command: 'click', point: { x: 1, y: 1 } })
  await vi.advanceTimersByTimeAsync(35)
  expect(await pending).toMatchObject({ code: 'portal_timeout', mayHaveActed: true })
  expect(f.debug.sendCommand.mock.calls.map(call => call[0])).toEqual(['Page.enable', 'Page.getFrameTree', 'Page.createIsolatedWorld', 'Runtime.evaluate', 'Input.dispatchMouseEvent'])
  expect(f.debug.detach).toHaveBeenCalledOnce()
  // D48: no one else took the debugger, so the next command attaches a new session (the click is not sent again).
  expect(await f.execute({ command: 'read', maxChars: 1 })).toMatchObject({ ok: true })
  expect(f.debug.attach).toHaveBeenCalledTimes(2)
  expect(f.debug.sendCommand.mock.calls.filter(call => call[0] === 'Input.dispatchMouseEvent')).toHaveLength(1)
  f.broker.close()
  vi.useRealTimers()
})
it('a navigate past its deadline leaves the Portal usable, the queued command included, unless another owner took the debugger (D48)', async () => {
  vi.useFakeTimers()
  for (const taken of [false, true]) {
    const f = fixture(30)
    f.views.navigate.mockImplementation(async (_input: unknown, options?: any) => { options?.beforeLoad?.(); await new Promise(() => {}) })
    const pending = f.execute({ command: 'navigate', url: 'http://localhost:3000/#/b' })
    const queued = f.execute({ command: 'read', maxChars: 1 })
    await vi.advanceTimersByTimeAsync(35)
    expect(await pending).toMatchObject({ code: 'portal_timeout', mayHaveActed: true })
    if (!taken) {
      expect(await queued).toMatchObject({ ok: true })
      expect(f.debug.attach).toHaveBeenCalledTimes(2)
    } else {
      // DevTools attached between the two commands: the Portal waits for Retomar automação.
      expect(await queued).toMatchObject({ ok: true })
      f.debug.attach.mockImplementation(() => { throw new Error('Another debugger is already attached') })
      f.debug.isAttached.mockReturnValue(true)
      f.debug.emit('detach', {}, 'replaced_with_devtools')
      expect(await f.execute({ command: 'read', maxChars: 1 })).toMatchObject({ code: 'portal_debugger_detached', mayHaveActed: false })
    }
    f.broker.close()
  }
  vi.useRealTimers()
})
it('detach, interrupt and generation changes abort active and queued operations', async () => {
  for (const scenario of ['detach', 'interrupt', 'generation'] as const) {
    const f = fixture()
    f.debug.sendCommand.mockImplementation(() => new Promise(() => {}))
    const active = f.execute({ command: 'read', maxChars: 10 })
    const queued = f.execute({ command: 'type', text: 'literal' })
    await Promise.resolve()
    if (scenario === 'detach') f.debug.emit('detach', {}, 'replaced_with_devtools')
    if (scenario === 'interrupt') f.broker.interrupt(f.node.workspaceId, f.node.portalId)
    if (scenario === 'generation') f.views.targetChanged(f.binding())
    const code = scenario === 'detach' ? 'portal_debugger_detached' : scenario === 'interrupt' ? 'portal_cancelled' : 'portal_generation_changed'
    expect(await active).toMatchObject({ code })
    expect(await queued).toMatchObject({ code })
    expect(f.debug.sendCommand).toHaveBeenCalledOnce()
    if (scenario === 'interrupt') expect(f.revokeNode).toHaveBeenCalledWith(f.node)
    f.broker.close()
  }
})
it('limits pending queue, rejects control text and click ambiguity without any input', async () => {
  const f = fixture()
  f.debug.sendCommand.mockImplementation(() => new Promise(() => {}))
  const work = [f.execute({ command: 'read', maxChars: 1 })]
  for (let index = 0; index < 16; index++) work.push(f.execute({ command: 'read', maxChars: 1 }))
  expect(await f.execute({ command: 'read', maxChars: 1 })).toMatchObject({ code: 'portal_busy' })
  await expect(f.broker.execute(f.actor, { binding: f.binding(), operation: { command: 'type', text: 'bad\n' } })).rejects.toThrow('portal_limit_exceeded')
  await expect(f.broker.execute(f.actor, { binding: f.binding(), operation: { command: 'click', selector: 'a', point: { x: 0, y: 0 } } })).rejects.toThrow('portal_limit_exceeded')
  f.broker.close()
  await Promise.all(work)
})
it('allows only its own correlated navigation to finish after binding rotation, without replay', async () => {
  const f = fixture()
  f.lifecycle.onInvalidate((binding, context) => {
    f.revoke()
    f.broker.permissionRevoked(binding, context.owner)
  })
  expect(await f.execute({ command: 'navigate', url: 'http://localhost:3000/' })).toMatchObject({ ok: true, binding: f.binding(), data: { title: 'Local' } })
  expect(await f.execute({ command: 'read', maxChars: 1 })).toMatchObject({ code: 'portal_forbidden' })
  f.broker.close()
})
it('runs the fixed read probe against visible/hidden/password DOM fixtures in an isolated world', async () => {
  const f = fixture()
  const normal = f.debug.sendCommand.getMockImplementation()!
  const element = (kind: string) => ({
    parentElement: null,
    kind,
    closest: (selector: string) => kind === 'password' && selector.includes('input') || kind === 'hidden' && selector.includes('[hidden]') ? {} : null,
    getClientRects: () => [{}]
  })
  const body = element('body')
  const texts = [
    { parentElement: element('visible'), textContent: 'Visible text' },
    { parentElement: element('hidden'), textContent: 'HIDDEN' },
    { parentElement: element('password'), textContent: 'PASSWORD' },
    { parentElement: element('transparent'), textContent: 'TRANSPARENT' }
  ]
  f.debug.sendCommand.mockImplementation(async (method, params) => {
    if (method !== 'Runtime.evaluate') return normal(method, params)
    let index = -1
    const walker = { nextNode: () => ++index < texts.length, get currentNode() { return texts[index] } }
    const value = runInNewContext(params!.expression as string, { document: { body, createTreeWalker: () => walker }, NodeFilter: { SHOW_TEXT: 4 }, getComputedStyle: (item: { kind: string }) => ({ display: 'block', visibility: 'visible', opacity: item.kind === 'transparent' ? '0' : '1' }) })
    expect(params!.contextId).toBe(1)
    return { result: { value } }
  })
  expect(await f.execute({ command: 'read', maxChars: 7 })).toMatchObject({ ok: true, data: { text: 'Visible', truncated: true } })
  expect(await f.execute({ command: 'read', maxChars: 100 })).toMatchObject({ ok: true, data: { text: 'Visible text', truncated: false } })
  f.broker.close()
})
it('scrolls to a selector or by pixels, and a selector click brings its element into view first (D42)', async () => {
  const f = fixture()
  const normal = f.debug.sendCommand.getMockImplementation()!
  const calls: string[] = []
  const element = { parentElement: null, closest: () => null, getClientRects: () => [{}], scrollIntoView: (options: { block: string }) => { calls.push('into-view:' + options.block) }, getBoundingClientRect: () => ({ left: 10, top: 500, width: 40, height: 20 }) }
  f.debug.sendCommand.mockImplementation(async (method, params) => {
    if (method !== 'Runtime.evaluate') return normal(method, params)
    const value = runInNewContext(params!.expression as string, {
      document: { body: element, querySelectorAll: () => [element], elementFromPoint: () => element },
      getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
      scrollBy: (options: { top: number }) => { calls.push('by:' + options.top) }, innerWidth: 800, innerHeight: 600
    })
    return { result: { value } }
  })
  expect(await f.execute({ command: 'scroll', selector: '#nova-tarefa' })).toMatchObject({ ok: true, data: { acted: true } })
  expect(await f.execute({ command: 'scroll', by: -300 })).toMatchObject({ ok: true, data: { acted: true } })
  expect(await f.execute({ command: 'click', selector: '#nova-tarefa' })).toMatchObject({ ok: true })
  expect(calls).toEqual(['into-view:center', 'by:-300', 'into-view:center'])
  f.broker.close()
})
it('presses a key in the focused element, focusing a selector first; Enter carries its text so a form submits (D43)', async () => {
  const f = fixture()
  const normal = f.debug.sendCommand.getMockImplementation()!
  f.debug.sendCommand.mockImplementation(async (method, params) => method === 'Runtime.evaluate' && String(params!.expression).includes('"mode":"focus"') ? { result: { value: { focused: true } } } : normal(method, params))
  expect(await f.execute({ command: 'key', key: 'Enter', selector: 'input.edit' })).toMatchObject({ ok: true, data: { acted: true } })
  expect(await f.execute({ command: 'key', key: 'Escape' })).toMatchObject({ ok: true })
  const keys = f.debug.sendCommand.mock.calls.filter(call => call[0] === 'Input.dispatchKeyEvent').map(call => call[1])
  expect(keys).toEqual([
    { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r', unmodifiedText: '\r' },
    { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 },
    { type: 'rawKeyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
    { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }
  ])
  expect(f.debug.sendCommand.mock.calls.filter(call => call[0] === 'Runtime.evaluate').map(call => JSON.parse(String(call[1]!.expression).slice(String(call[1]!.expression).lastIndexOf(')(') + 2, -1)).mode)).toEqual(['focus'])
  f.broker.close()
})
it('validates PNG dimensions/size and never captures full page or writes a file', async () => {
  const f = fixture()
  const normal = f.debug.sendCommand.getMockImplementation()!
  const header = Buffer.alloc(24)
  Buffer.from('89504e470d0a1a0a', 'hex').copy(header)
  header.write('IHDR', 12, 'ascii')
  header.writeUInt32BE(800, 16)
  header.writeUInt32BE(600, 20)
  f.debug.sendCommand.mockImplementation((method, params) => method === 'Page.captureScreenshot' ? Promise.resolve({ data: header.toString('base64') }) : normal(method, params))
  expect(await f.execute({ command: 'screenshot', format: 'png' })).toMatchObject({ ok: true, data: { width: 800, height: 600, format: 'png' } })
  const screenshot = f.debug.sendCommand.mock.calls.find(call => call[0] === 'Page.captureScreenshot')!
  expect(screenshot[1]).toMatchObject({ captureBeyondViewport: false, format: 'png', fromSurface: true })
  expect(screenshot[1]).not.toHaveProperty('clip')
  header.writeUInt32BE(8192, 16)
  expect(await f.execute({ command: 'screenshot', format: 'png' })).toMatchObject({ code: 'portal_limit_exceeded', mayHaveActed: false })
  f.broker.close()
})
it.each(['accept', 'reject', 'late-reject'])('types in an unfocused guest and verifies the field (%s)', async scenario => {
  const rejects = scenario !== 'accept'
  const f = fixture()
  const normal = f.debug.sendCommand.getMockImplementation()!
  class Input {
    private stored = 'before after'
    type = 'text'
    selectionStart = 7
    selectionEnd = 7
    parentElement = null
    isConnected = true
    get value() { return this.stored }
    set value(value: string) { this.stored = value }
    closest() { return null }
    matches() { return false }
    getClientRects() { return [{}] }
    setSelectionRange(start: number, end: number) {
      this.selectionStart = start
      this.selectionEnd = end
    }
    dispatchEvent() {
      if (scenario === 'reject') this.value = ''
      return true
    }
  }
  const input = new Input()
  const guestFocus = vi.fn()
  f.debug.sendCommand.mockImplementation(async (method, params) => {
    if (method !== 'Runtime.evaluate') return normal(method, params)
    const value = runInNewContext(params!.expression as string, {
      document: { body: {}, activeElement: input, querySelectorAll: () => [input] },
      HTMLInputElement: Input,
      HTMLTextAreaElement: class {},
      HTMLElement: class {},
      InputEvent: class {},
      getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
      focus: guestFocus
    })
    if (scenario === 'late-reject' && (params!.expression as string).includes('"mode":"insert"')) input.value = ''
    return { result: { value } }
  })
  const result = await f.execute({ command: 'type', selector: '#input', text: 'literal' })
  expect(result).toMatchObject(rejects ? { ok: false, code: 'portal_transport_failed', mayHaveActed: true } : { ok: true, data: { acted: true } })
  expect(input.value).toBe(rejects ? '' : 'before literalafter')
  expect(guestFocus).not.toHaveBeenCalled()
  expect(f.debug.sendCommand.mock.calls.some(([method]) => method === 'Input.insertText')).toBe(false)
  f.broker.close()
})
it('fills a date field with its whole HTML value and input/change, and refuses a value the field would not take (D51a)', async () => {
  const f = fixture()
  const normal = f.debug.sendCommand.getMockImplementation()!
  const events: string[] = []
  // The browser's sanitization: a value outside the format, or an impossible day, becomes empty.
  const sanitize = (type: string, value: string) => {
    if (type !== 'date') return value
    const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
    return date && new Date(Date.UTC(+date[1], +date[2] - 1, +date[3])).getUTCDate() === +date[3] ? value : ''
  }
  class Input {
    private stored = ''
    type = 'text'
    min = ''
    max = ''
    selectionStart = null
    selectionEnd = null
    parentElement = null
    isConnected = true
    get value() { return this.stored }
    set value(value: string) { this.stored = sanitize(this.type, value) }
    get validity() { return { rangeUnderflow: !!this.min && !!this.stored && this.stored < this.min, rangeOverflow: !!this.max && !!this.stored && this.stored > this.max } }
    closest() { return null }
    matches() { return false }
    getClientRects() { return [{}] }
    dispatchEvent(event: { type: string }) { events.push(event.type); return true }
  }
  const field = Object.assign(new Input(), { type: 'date', max: '2026-12-31' })
  f.debug.sendCommand.mockImplementation(async (method, params) => {
    if (method !== 'Runtime.evaluate') return normal(method, params)
    const value = runInNewContext(params!.expression as string, {
      document: { body: {}, activeElement: field, querySelectorAll: () => [field], createElement: () => new Input() },
      HTMLInputElement: Input, HTMLTextAreaElement: class {}, HTMLElement: class {},
      Event: class { constructor(public type: string) {} },
      getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' })
    })
    return { result: { value } }
  })
  for (const text of ['30/11/2026', '2026-02-30', '2027-01-15']) {
    expect(await f.execute({ command: 'type', selector: '#prazo', text })).toMatchObject({ ok: false, code: 'portal_value_invalid', mayHaveActed: false })
  }
  expect(field.value).toBe('')
  expect(events).toEqual([])
  expect(await f.execute({ command: 'type', selector: '#prazo', text: '2026-11-30' })).toMatchObject({ ok: true, data: { acted: true } })
  expect(field.value).toBe('2026-11-30')
  expect(events).toEqual(['input', 'change'])
  f.broker.close()
})
it('reports the page dialog a click opened, blocks other commands, and answers it only by the agent\'s dialog command (D51b)', async () => {
  const f = fixture()
  const normal = f.debug.sendCommand.getMockImplementation()!
  const answered: Array<Record<string, unknown>> = []
  let release = () => {}
  const open = (type: string, message: string) => f.debug.emit('message', {}, 'Page.javascriptDialogOpening', { type, message, defaultPrompt: '', url: 'http://localhost:3000/', hasBrowserHandler: true })
  // As Electron 44 does: the input event's reply comes only once the dialog is answered.
  f.debug.sendCommand.mockImplementation(async (method, params) => {
    if (method === 'Input.dispatchMouseEvent' && params!.type === 'mouseReleased') {
      return new Promise(resolve => { release = () => resolve({}); setTimeout(() => open('confirm', 'Excluir a meta?'), 5) })
    }
    if (method === 'Page.handleJavaScriptDialog') {
      answered.push(params!)
      f.debug.emit('message', {}, 'Page.javascriptDialogClosed', { result: params!.accept, userInput: '' })
      release()
      return {}
    }
    return normal(method, params)
  })
  const dialog = { type: 'confirm', message: 'Excluir a meta?', defaultPrompt: '' }
  expect(await f.execute({ command: 'click', selector: '#excluir' })).toMatchObject({ ok: true, data: { acted: true }, dialog })
  expect(f.broker.dialog(f.node)).toEqual(dialog)
  const evaluations = f.debug.sendCommand.mock.calls.filter(call => call[0] === 'Runtime.evaluate').length
  expect(await f.execute({ command: 'read', maxChars: 10 })).toMatchObject({ ok: false, code: 'portal_dialog_open', mayHaveActed: false, dialog })
  expect(f.debug.sendCommand.mock.calls.filter(call => call[0] === 'Runtime.evaluate')).toHaveLength(evaluations)
  expect(await f.execute({ command: 'dialog', action: 'accept', text: 'x' })).toMatchObject({ ok: false, code: 'portal_value_invalid', mayHaveActed: false, dialog })
  expect(answered).toEqual([])
  const result = await f.execute({ command: 'dialog', action: 'dismiss' })
  expect(result).toMatchObject({ ok: true, data: { acted: true } })
  expect(result).not.toHaveProperty('dialog')
  expect(answered).toEqual([{ accept: false }])
  expect(f.broker.dialog(f.node)).toBeUndefined()
  expect(await f.execute({ command: 'dialog', action: 'accept' })).toMatchObject({ ok: false, code: 'portal_no_dialog', mayHaveActed: false })
  // A prompt opened by the page on its own is reported to the next command and takes the agent's text.
  open('prompt', 'Nome da meta?')
  expect(await f.execute({ command: 'read', maxChars: 10 })).toMatchObject({ code: 'portal_dialog_open', dialog: { type: 'prompt', message: 'Nome da meta?' } })
  expect(await f.execute({ command: 'dialog', action: 'accept', text: 'Reserva' })).toMatchObject({ ok: true })
  expect(answered).toEqual([{ accept: false }, { accept: true, promptText: 'Reserva' }])
  expect(await f.execute({ command: 'read', maxChars: 10 })).toMatchObject({ ok: true, data: { text: 'visible' } })
  // Leaving a page with a beforeunload handler: the navigation waits for the agent's answer.
  f.views.navigate.mockImplementation(async (_input: unknown, options?: any) => { options?.beforeLoad?.(); open('beforeunload', ''); await new Promise(() => {}) })
  expect(await f.execute({ command: 'navigate', url: 'http://localhost:3000/#/b' })).toMatchObject({ ok: false, code: 'portal_dialog_open', mayHaveActed: true, dialog: { type: 'beforeunload' } })
  expect(answered).toHaveLength(2)
  f.broker.close()
})
it('a dialog that opens between two CDP commands of a job stops the next one before it is sent, and is answered on the same session (D51b)', async () => {
  for (const hops of [1, 2, 4, 6]) {
    const f = fixture()
    const normal = f.debug.sendCommand.getMockImplementation()!
    let modal = false, opened = false
    const later = (count: number, work: () => void) => { if (count) queueMicrotask(() => later(count - 1, work)); else work() }
    f.debug.sendCommand.mockImplementation(async (method, params) => {
      if (method === 'Page.getFrameTree' && !opened) {
        opened = true
        later(hops, () => { modal = true; f.debug.emit('message', {}, 'Page.javascriptDialogOpening', { type: 'confirm', message: 'Sair?', defaultPrompt: '' }) })
        return { frameTree: { frame: { id: 'main' } } }
      }
      // As Electron: the page answers nothing while the dialog is open.
      if (method === 'Runtime.evaluate' && modal) return new Promise(() => {})
      if (method === 'Page.handleJavaScriptDialog') {
        modal = false
        f.debug.emit('message', {}, 'Page.javascriptDialogClosed', { result: false, userInput: '' })
        return {}
      }
      return normal(method, params)
    })
    expect(await f.execute({ command: 'read', maxChars: 10 })).toMatchObject({ ok: false, code: 'portal_dialog_open', mayHaveActed: false, dialog: { type: 'confirm', message: 'Sair?' } })
    expect(f.debug.sendCommand.mock.calls.map(call => call[0])).not.toContain('Runtime.evaluate')
    expect(await f.execute({ command: 'dialog', action: 'dismiss' })).toMatchObject({ ok: true, data: { acted: true } })
    expect(await f.execute({ command: 'read', maxChars: 10 })).toMatchObject({ ok: true, data: { text: 'visible' } })
    expect(f.debug.attach).toHaveBeenCalledOnce()
    expect(f.debug.detach).not.toHaveBeenCalled()
    f.broker.close()
  }
})
it('lists the Portal\'s downloads from main without touching the page, still under the connection\'s permission (D51c)', async () => {
  const f = fixture()
  const saved = { name: 'metas.csv', path: 'C:\\data\\portal-downloads\\p\\metas.csv', bytes: 7, state: 'completed' }
  f.views.downloads.mockReturnValue([saved])
  expect(await f.execute({ command: 'downloads' })).toMatchObject({ ok: true, data: { downloads: [saved] } })
  expect(f.views.downloads).toHaveBeenCalledWith(f.binding())
  expect(f.debug.attach).not.toHaveBeenCalled()
  f.revoke()
  expect(await f.execute({ command: 'downloads' })).toMatchObject({ ok: false, code: 'portal_forbidden' })
  f.broker.close()
})
it('interrupt wins over synchronous revoke listeners and clears the driver immediately', async () => {
  const f = fixture()
  f.revokeNode.mockImplementation(() => {
    f.revoke()
    f.broker.permissionRevoked(f.node)
  })
  f.debug.sendCommand.mockImplementation(() => new Promise(() => {}))
  const active = f.execute({ command: 'read', maxChars: 1 })
  const queued = f.execute({ command: 'read', maxChars: 1 })
  expect(f.lifecycle.snapshot(f.node)).toMatchObject({ driving: true, driver: { agentId: f.actor.agentId } })
  f.broker.interrupt(f.node.workspaceId, f.node.portalId)
  expect(f.lifecycle.snapshot(f.node)).toMatchObject({ driving: false, driver: null })
  expect(await active).toMatchObject({ code: 'portal_cancelled' })
  expect(await queued).toMatchObject({ code: 'portal_cancelled' })
  expect(f.lifecycle.snapshot(f.node)).toMatchObject({ driving: false, driver: null })
  f.broker.close()
})
