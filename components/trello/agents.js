// Trello (plano-trello T3/T4): what agents connected to the card read and ask, without DOM, tested with a fake bridge in
// src/main/components/trello-agents.test.ts. Keys: status, board, index (page 0), index.<n> (asked pages, at most
// BUDGET.pages), task.<id> (pinned by the user or asked by an agent, LRU) and requests (each request by its message id,
// so no request silently replaces another's). Nothing from Trello is ever treated as an instruction here.
//
// One serial reconciler owns the bridge. `desired` is what should be exposed (key → {version, value, bytes}); `host`
// is what the bridge confirmed (key → version, or UNKNOWN after a dropped or failed call, when the SDK's own retry may
// still land). A single loop applies one operation at a time (removals first, so the host never holds more than the
// budget), waits for the answer, treats dropped or an error as not applied (UNKNOWN) and tries again after a pause that
// keeps under the host's 20/s. Nothing else calls expose or unexpose. Changing the board (reset) only changes `desired`;
// an epoch check is synchronous with the change, so an answer of an older epoch can never write. What counts (requests
// done, the footer) is what the host confirmed for the current version.
(function () {
  const M = globalThis.TrelloModel
  const TOTAL = 250 * 1024, KEYS = 30, PAUSE = 250, ATTEMPTS = 8, UNKNOWN = -1
  const code = error => String(error && error.message || error).match(/component_[a-z_]+/)?.[0] || ''
  function create(deps) {
    // deps: expose(key, value) → Promise<{dropped?}>, unexpose(key) → Promise<{dropped?}>, get(path) → Promise<http
    // result>, now() → ms, sleep(ms) → Promise, changed() (render), lost(kind) ('auth' | 'missing' | 'denied').
    const sleep = deps.sleep || (ms => new Promise(resolve => setTimeout(resolve, ms)))
    const desired = new Map(), host = new Map(), waiters = new Map() // key → [{version, resolve}]
    const tasks = new Map() // id → { used }
    const pins = new Set(), pages = new Set(), pendingDetail = new Map()
    let previous = null, member = null
    let epoch = 0, version = 0, board = null, indexPages = null, revision = 0, requests = [], statusInfo = null
    let running = null, idleWaiters = []

    const confirmed = key => desired.has(key) && host.get(key) === desired.get(key).version
    const settle = (key, outcome, upTo) => {
      const list = waiters.get(key) || []
      const keep = []
      for (const waiter of list) { if (waiter.version <= upTo) waiter.resolve(waiter.version === upTo ? outcome : 'superseded'); else keep.push(waiter) }
      if (keep.length) waiters.set(key, keep); else waiters.delete(key)
    }
    // The next operation: a key to remove (desired absent, host present or unknown) first, then one to publish.
    // A key whose last call failed waits behind every other pending operation (no key starves the others).
    const cooling = new Set()
    function next() {
      const pending = []
      for (const [key] of host) if (!desired.has(key)) pending.push({ key, op: 'unexpose' })
      for (const [key, want] of desired) if (host.get(key) !== want.version) pending.push({ key, op: 'expose', want })
      return pending.find(step => !cooling.has(step.key) && step.op === 'unexpose') || pending.find(step => !cooling.has(step.key)) || pending[0] || null
    }
    async function loop() {
      let failures = 0
      for (let step = next(); step; step = next()) {
        const { key, op, want } = step
        // Only cooling keys are left: wait before trying again (keeps under the host's 20/s).
        if (cooling.has(key)) { await sleep(Math.min(4000, PAUSE * Math.pow(2, failures++))); cooling.clear(); continue }
        let result, error = null
        try { result = op === 'expose' ? await deps.expose(key, want.value) : await deps.unexpose(key) } catch (failure) { error = failure }
        const applied = !error && !(result && result.dropped)
        if (op === 'unexpose') { if (applied) host.delete(key); else host.set(key, UNKNOWN) }
        else if (applied) { host.set(key, want.version); settle(key, 'applied', want.version) }
        else {
          host.set(key, UNKNOWN)
          // The host refuses this value for good (over its limits) or it keeps failing: give it up, then remove it.
          const final = code(error) === 'component_limit_exceeded' || ++want.attempts >= ATTEMPTS
          if (final && desired.get(key) === want) { desired.delete(key); settle(key, code(error) === 'component_limit_exceeded' ? 'trello_limit' : 'trello_expose_failed', want.version) }
        }
        if (applied) { failures = 0; cooling.delete(key) } else cooling.add(key)
        deps.changed()
      }
      running = null
      for (const resolve of idleWaiters.splice(0)) resolve()
    }
    const kick = () => { if (!running) running = Promise.resolve().then(loop) }

    const desiredBytes = except => [...desired].reduce((sum, [key, want]) => (key === except ? sum : sum + want.bytes), 0)
    // Room in `desired` for key (LRU unpinned tasks other than key go first). False when it cannot fit.
    function room(key, bytes) {
      const fits = () => desiredBytes(key) + bytes <= TOTAL && (desired.has(key) || desired.size < KEYS)
      if (fits()) return true
      const order = [...tasks.entries()].filter(([id]) => !pins.has(id) && 'task.' + id !== key).sort((a, b) => a[1].used - b[1].used)
      for (const [id] of order) { dropTask(id); if (fits()) return true }
      return fits()
    }
    // Sets the desired value of key for epoch `at` (synchronously checked). Resolves 'applied', 'superseded' (a newer
    // value of the key came first) or a closed code.
    function want(key, value, at, limit) {
      if (at !== epoch) return Promise.resolve('trello_stale')
      const bytes = M.bytes(value)
      if (bytes > Math.min(limit || 65536, 65536)) return Promise.resolve('trello_too_large')
      if (!room(key, bytes)) return Promise.resolve('trello_limit')
      const entry = { version: ++version, value, bytes, attempts: 0 }
      const previous = desired.get(key)
      desired.set(key, entry)
      if (previous) settle(key, 'superseded', previous.version)
      const done = new Promise(resolve => { const list = waiters.get(key) || []; list.push({ version: entry.version, resolve }); waiters.set(key, list) })
      kick()
      return done
    }
    function unwant(key) {
      const previous = desired.get(key)
      if (!previous) return
      desired.delete(key)
      settle(key, 'superseded', previous.version)
      kick()
    }
    function dropTask(id) { tasks.delete(id); pins.delete(id); unwant('task.' + id) }

    function publishStatus() {
      const info = statusInfo || {}
      return want('status', { source: 'trello', state: info.state || 'loading', board: board ? { id: board.id, name: board.name.slice(0, 120) } : null, revision,
        sampledAt: info.sampledAt ? new Date(info.sampledAt).toISOString() : null, stale: !!(info.stale && board), reason: info.stale ? String(info.stale).slice(0, 200) : null,
        nextAttempt: info.nextAt ? new Date(info.nextAt).toISOString() : null }, epoch, M.BUDGET.status)
    }
    function record(envelope, op, target, state, failure) {
      const item = { requestId: String(envelope && envelope.id || '').slice(0, 64), agentId: String(envelope && envelope.from && envelope.from.agentId || '').slice(0, 64),
        agent: String(envelope && envelope.from && envelope.from.name || '').slice(0, 80), op, target, state, ...(failure ? { code: failure } : {}), at: new Date(deps.now()).toISOString() }
      requests = [item, ...requests.filter(each => each.requestId !== item.requestId)].slice(0, 24)
      let value = { source: 'trello', items: requests }
      while (M.bytes(value) > M.BUDGET.requests && value.items.length > 1) value = { ...value, items: value.items.slice(0, -1) }
      return want('requests', value, epoch, M.BUDGET.requests)
    }
    const ok = outcome => outcome === 'applied' || outcome === 'superseded'
    async function detail(id) {
      const running = pendingDetail.get(id)
      if (running) return running
      const at = epoch
      const job = (async () => {
        if (!board || !board.cards.some(each => each.id === id)) return 'trello_unknown_task'
        let result
        try { result = await deps.get(M.cardPath(id)) } catch (error) {
          if (at !== epoch) return 'trello_stale'
          if (code(error) === 'component_permission_denied') { deps.lost('denied'); return 'trello_unavailable' }
          return 'trello_failed'
        }
        if (at !== epoch) return 'trello_stale'
        const answer = M.classify(result)
        if (answer.kind === 'auth' || answer.kind === 'missing') { deps.lost(answer.kind); return 'trello_unavailable' }
        if (answer.kind === 'rate') return 'trello_rate_limited'
        if (answer.kind !== 'ok') return 'trello_failed'
        const current = board && board.cards.find(each => each.id === id)
        if (!current) return 'trello_unknown_task'
        tasks.set(id, { used: deps.now() })
        const outcome = want('task.' + id, M.taskValue(current, board, answer.json, new Date(deps.now()).toISOString()), at, M.BUDGET.task)
        // Past the tasks' own count or bytes, the oldest unpinned go first (never this one).
        const entries = [...tasks.keys()].map(key => ({ id: key, bytes: desired.get('task.' + key) ? desired.get('task.' + key).bytes : 0, used: key === id ? Infinity : tasks.get(key).used }))
        for (const gone of M.evict(entries, pins)) if (gone !== id) dropTask(gone)
        deps.changed()
        const settled = await outcome
        if (at !== epoch) return 'trello_stale'
        if (!ok(settled)) { if (!desired.has('task.' + id)) tasks.delete(id); return settled }
        if (settled === 'superseded' && !desired.has('task.' + id)) return 'trello_stale'
        return null
      })()
      pendingDetail.set(id, job)
      try { return await job } finally { if (pendingDetail.get(id) === job) pendingDetail.delete(id) }
    }
    return {
      get epoch() { return epoch },
      get board() { return board },
      pins, tasks,
      isExposed: confirmed,
      // Resolves once the reconciler has nothing left to do (tests, and nothing else).
      idle: () => (running ? new Promise(resolve => idleWaiters.push(resolve)) : Promise.resolve()),
      exposedCount() {
        if (!indexPages || !confirmed('index')) return null
        const listed = indexPages[0].tasks.length + [...pages].reduce((sum, n) => sum + (confirmed('index.' + n) && indexPages[n] ? indexPages[n].tasks.length : 0), 0)
        return { listed, detailed: [...tasks.keys()].filter(id => confirmed('task.' + id)).length }
      },
      status(info) { statusInfo = info; return publishStatus() },
      // v2 V4: what agents may propose and whether the write token is there; kept across a board change.
      actions(write) { return want('actions', M.actionsValue(write), epoch, M.BUDGET.actions) },
      // A board or account change: new epoch; everything but status and requests leaves `desired` (the loop removes it).
      // The user's member id became known (after the first sample): queue follows without a new board GET.
      setMe(me) {
        member = me
        if (board) return want('queue', M.queueValue(board, member, revision), epoch, M.BUDGET.queue)
        return Promise.resolve('trello_unavailable')
      },
      queueOf: () => (board ? M.myQueue(board, member) : []),
      reset(info) {
        epoch++
        previous = null
        board = null; indexPages = null; tasks.clear(); pins.clear(); pages.clear(); pendingDetail.clear()
        for (const key of [...desired.keys()]) if (key !== 'status' && key !== 'requests' && key !== 'actions') unwant(key)
        if (info) statusInfo = info
        return publishStatus()
      },
      // A good sample of epoch `at`: board, index and asked pages; tasks whose card left the board go away. All of it is
      // set synchronously after the epoch check, so nothing of an older epoch is ever written.
      // me: the user's member id ('' or null while unknown), for queue. changes compares with the previous sample of
      // this epoch (none after a reset: the first sample says nothing changed).
      async sampled(next, at, info, me) {
        if (at !== epoch) return 'trello_stale'
        board = next; statusInfo = info; revision++
        if (me !== undefined) member = me
        indexPages = M.indexPages(next, revision)
        const sampledAt = new Date(deps.now()).toISOString()
        const outcomes = [['board', want('board', M.boardValue(next), at, M.BUDGET.board)], ['index', want('index', indexPages[0], at, M.BUDGET.index)],
          ['queue', want('queue', M.queueValue(next, member, revision), at, M.BUDGET.queue)], ['changes', want('changes', M.changesValue(previous, next, revision), at, M.BUDGET.changes)]]
        previous = M.snapshot(next, sampledAt)
        for (const n of [...pages]) { if (indexPages[n]) void want('index.' + n, indexPages[n], at, M.BUDGET.index); else { pages.delete(n); unwant('index.' + n) } }
        const open = new Set(next.cards.map(card => card.id))
        for (const id of [...tasks.keys()]) if (!open.has(id)) dropTask(id)
        void publishStatus()
        deps.changed()
        const failures = []
        for (const [key, outcome] of outcomes) { const settled = await outcome; if (!ok(settled)) failures.push(key + ':' + settled) }
        return failures.length ? failures.join(',') : null
      },
      async pin(id) {
        if (pins.has(id)) { pins.delete(id); deps.changed(); return null }
        if (pins.size >= M.BUDGET.pins) return 'trello_pin_limit'
        pins.add(id); deps.changed()
        const failed = await detail(id)
        if (failed) { pins.delete(id); deps.changed() }
        return failed
      },
      // ctx: { ready(): boolean (board shown, not stopped), busy(): boolean, refresh(): Promise<boolean> }.
      async message(envelope, ctx) {
        const request = M.parseRequest(envelope && envelope.payload)
        if (!request) return record(envelope, 'invalid', null, 'error', 'trello_invalid_request')
        const target = request.op === 'detail' ? request.id : request.op === 'page' ? request.n : null
        if (!board || !ctx.ready()) return record(envelope, request.op, target, 'error', 'trello_unavailable')
        if (request.op === 'page') {
          if (request.n === 0) return record(envelope, 'page', 0, confirmed('index') ? 'done' : 'error', confirmed('index') ? undefined : 'trello_unavailable')
          if (!indexPages || !indexPages[request.n]) return record(envelope, 'page', request.n, 'error', 'trello_unknown_page')
          if (!pages.has(request.n) && pages.size >= M.BUDGET.pages) { const oldest = pages.values().next().value; pages.delete(oldest); unwant('index.' + oldest) }
          pages.add(request.n)
          const at = epoch, settled = await want('index.' + request.n, indexPages[request.n], at, M.BUDGET.index)
          if (at !== epoch) return record(envelope, 'page', request.n, 'error', 'trello_stale')
          if (!ok(settled)) { pages.delete(request.n); return record(envelope, 'page', request.n, 'error', settled) }
          deps.changed()
          return record(envelope, 'page', request.n, 'done')
        }
        if (request.op === 'refresh') {
          if (ctx.busy()) return record(envelope, 'refresh', null, 'error', 'trello_busy')
          void record(envelope, 'refresh', null, 'pending')
          const refreshed = await ctx.refresh()
          return record(envelope, 'refresh', null, refreshed ? 'done' : 'error', refreshed ? undefined : 'trello_failed')
        }
        if (!board.cards.some(card => card.id === request.id)) return record(envelope, 'detail', request.id, 'error', 'trello_unknown_task')
        if (!pendingDetail.has(request.id) && pendingDetail.size >= 4) return record(envelope, 'detail', request.id, 'error', 'trello_busy')
        void record(envelope, 'detail', request.id, 'pending')
        const failed = await detail(request.id)
        return record(envelope, 'detail', request.id, failed ? 'error' : 'done', failed || undefined)
      }
    }
  }
  globalThis.TrelloAgents = Object.freeze({ create })
})()
