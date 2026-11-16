// Trello (factory component, plano-trello T2): pure rules (no DOM, no network), loaded before trello.js and tested in
// src/main/components/trello-model.test.ts. Everything from Trello is untrusted data: only known fields are kept, as
// strings of bounded length; nothing here builds markup.
(function () {
  const MINUTE = 60000
  const str = (value, max) => (typeof value === 'string' ? value.slice(0, max) : '')
  const num = value => (Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0)
  const id = value => (typeof value === 'string' && /^[a-zA-Z0-9]{1,64}$/.test(value) ? value : null)
  // Trello's named colors; anything else shows as neutral.
  const COLORS = new Set(['green', 'yellow', 'orange', 'red', 'purple', 'blue', 'sky', 'lime', 'pink', 'black'])
  const color = value => {
    const base = typeof value === 'string' ? value.replace(/_(light|dark)$/, '') : ''
    return COLORS.has(base) ? base : 'none'
  }
  // The board GET's query: open lists, cards and every label and member, with the fields the card shows only.
  const BOARD_QUERY = 'fields=name,url&lists=open&list_fields=name,pos&labels=all&label_fields=name,color'
    + '&members=all&member_fields=fullName,initials,username'
    + '&cards=open&card_fields=name,desc,idList,idLabels,idMembers,due,dueComplete,shortUrl,badges,pos'
  const boardPath = boardId => '/1/boards/' + encodeURIComponent(boardId) + '?' + BOARD_QUERY
  const BOARDS_PATH = '/1/members/me/boards?filter=open&fields=name,url'
  const ME_PATH = '/1/members/me?fields=username,fullName'

  // The board as the component shows it, or null when the answer does not look like a board (never "empty").
  function parseBoard(json) {
    if (!json || typeof json !== 'object' || !id(json.id) || !Array.isArray(json.lists) || !Array.isArray(json.cards)) return null
    const lists = json.lists.filter(list => list && id(list.id)).map(list => ({ id: list.id, name: str(list.name, 200) || '(sem nome)', pos: Number(list.pos) || 0 }))
      .sort((a, b) => a.pos - b.pos)
    const labels = new Map((Array.isArray(json.labels) ? json.labels : []).filter(label => label && id(label.id)).map(label => [label.id, { id: label.id, name: str(label.name, 80), color: color(label.color) }]))
    const members = new Map((Array.isArray(json.members) ? json.members : []).filter(member => member && id(member.id)).map(member => [member.id, {
      id: member.id, name: str(member.fullName, 120) || str(member.username, 80), initials: str(member.initials, 4) || initials(str(member.fullName, 120) || str(member.username, 80)), username: str(member.username, 80)
    }]))
    const known = new Set(lists.map(list => list.id))
    const cards = json.cards.filter(card => card && id(card.id) && known.has(card.idList)).map(card => {
      const badges = card.badges && typeof card.badges === 'object' ? card.badges : {}
      return {
        id: card.id, name: str(card.name, 500) || '(sem título)', desc: str(card.desc, 16384), listId: card.idList, pos: Number(card.pos) || 0,
        labels: (Array.isArray(card.idLabels) ? card.idLabels : []).map(key => labels.get(key)).filter(Boolean),
        members: (Array.isArray(card.idMembers) ? card.idMembers : []).map(key => members.get(key)).filter(Boolean),
        due: typeof card.due === 'string' && Number.isFinite(Date.parse(card.due)) ? card.due : null, dueComplete: card.dueComplete === true,
        url: typeof card.shortUrl === 'string' && /^https:\/\/trello\.com\//.test(card.shortUrl) ? card.shortUrl : null,
        check: { done: num(badges.checkItemsChecked), total: num(badges.checkItems) }, comments: num(badges.comments), attachments: num(badges.attachments)
      }
    }).sort((a, b) => a.pos - b.pos)
    return { id: json.id, name: str(json.name, 200) || '(quadro)', url: typeof json.url === 'string' && /^https:\/\/trello\.com\//.test(json.url) ? json.url : null, lists, labels: [...labels.values()], members: [...members.values()], cards }
  }
  function parseBoards(json) {
    if (!Array.isArray(json)) return null
    return json.filter(board => board && id(board.id)).map(board => ({ id: board.id, name: str(board.name, 200) || '(quadro)' }))
  }
  function initials(name) {
    const parts = String(name || '').trim().split(/\s+/).filter(Boolean)
    return (parts.length > 1 ? parts[0][0] + parts[parts.length - 1][0] : (parts[0] || '?').slice(0, 2)).toUpperCase()
  }
  // Vencido (past, not complete) in red; perto (within 24 h) in amber; complete or none: nothing.
  function dueState(card, now) {
    if (!card.due || card.dueComplete) return ''
    const at = Date.parse(card.due)
    return at < now ? 'over' : at - now <= 24 * 60 * MINUTE ? 'soon' : ''
  }
  const pad = n => (n < 10 ? '0' : '') + n
  function dueLabel(card) {
    if (!card.due) return ''
    const at = new Date(card.due)
    return pad(at.getDate()) + '/' + pad(at.getMonth() + 1) + ' ' + pad(at.getHours()) + ':' + pad(at.getMinutes())
  }
  // filters: {list, label, mine, overdue, text}; me: the user's member id (mine needs it).
  function filterCards(cards, filters, me, now) {
    const text = String(filters.text || '').trim().toLowerCase()
    return cards.filter(card => (!filters.list || card.listId === filters.list)
      && (!filters.label || card.labels.some(label => label.id === filters.label))
      && (!filters.mine || (me && card.members.some(member => member.id === me)))
      && (!filters.overdue || dueState(card, now) === 'over')
      && (!text || card.name.toLowerCase().includes(text) || card.desc.toLowerCase().includes(text)))
  }
  // What an http.request answer is. truncated never reads as a board (the main caps a body at 1 MiB).
  function classify(result) {
    if (!result || typeof result.status !== 'number') return { kind: 'other' }
    if (result.truncated) return { kind: 'truncated' }
    if (result.status === 401 || result.status === 403) return { kind: 'auth' }
    if (result.status === 404) return { kind: 'missing' }
    if (result.status === 429) return { kind: 'rate' }
    if (result.status >= 500) return { kind: 'server' }
    if (result.status < 200 || result.status >= 300) return { kind: 'other' }
    try { return { kind: 'ok', json: JSON.parse(result.body) } } catch { return { kind: 'other' } }
  }
  // Retry-After (seconds or an HTTP date) when given, else 30 s doubling up to 15 min; never under 5 s.
  function backoff(attempt, retryAfter, now) {
    let wait = null
    if (typeof retryAfter === 'string' && retryAfter.trim()) {
      const seconds = Number(retryAfter)
      if (Number.isFinite(seconds)) wait = seconds * 1000
      else { const at = Date.parse(retryAfter); if (Number.isFinite(at)) wait = at - now }
    }
    if (wait === null) wait = 30000 * Math.pow(2, Math.max(0, attempt - 1))
    return Math.min(15 * MINUTE, Math.max(5000, wait))
  }
  // 60 s ± 10% (random in [0, 1)).
  const jitter = (base, random) => Math.round(base * (0.9 + 0.2 * random))
  function ago(at, now) {
    if (!at) return ''
    const s = Math.max(0, Math.round((now - at) / 1000))
    return s < 60 ? 'há ' + s + 's' : s < 3600 ? 'há ' + Math.floor(s / 60) + ' min' : 'há ' + Math.floor(s / 3600) + ' h'
  }
  const clock = at => { const d = new Date(at); return pad(d.getHours()) + ':' + pad(d.getMinutes()) }
  globalThis.TrelloModel = Object.freeze({ parseBoard, parseBoards, initials, dueState, dueLabel, filterCards, classify, backoff, jitter, ago, clock, boardPath, BOARDS_PATH, ME_PATH })
})()
