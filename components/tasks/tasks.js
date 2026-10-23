// The project's task list (§6.4, a factory component): kept with storage, under one key, for this project. Without
// the Armazenamento permission it says so and keeps the list only on screen; Tentar de novo reads it again.
const KEY = 'tasks'
let tasks = []
let saved = false
const $ = id => document.getElementById(id)
const say = text => { $('state').textContent = text }
const denied = error => error && error.message === 'component_permission_denied'
const render = () => {
  const list = $('list')
  list.replaceChildren(...tasks.map((task, index) => {
    const item = document.createElement('li')
    const label = document.createElement('label')
    const box = document.createElement('input')
    box.type = 'checkbox'
    box.checked = task.done
    box.addEventListener('change', () => { tasks[index] = { ...task, done: box.checked }; void save() })
    const text = document.createElement('span')
    text.textContent = task.text
    label.append(box, text)
    const remove = document.createElement('button')
    remove.type = 'button'
    remove.textContent = 'Remover'
    remove.setAttribute('aria-label', `Remover ${task.text}`)
    remove.addEventListener('click', () => { tasks.splice(index, 1); render(); void save() })
    item.append(label, remove)
    return item
  }))
}
const problem = error => {
  if (denied(error)) say('Sem permissão de Armazenamento: a lista não é guardada. Permita em Permissões, no card.')
  else say('Não foi possível guardar a lista agora.')
  const retry = document.createElement('button')
  retry.type = 'button'
  retry.textContent = 'Tentar de novo'
  retry.addEventListener('click', () => void load())
  $('state').append(' ', retry)
}
async function load() {
  try {
    const value = await window.staticcore.storage.get(KEY)
    tasks = Array.isArray(value) ? value.filter(task => task && typeof task.text === 'string').map(task => ({ text: task.text.slice(0, 200), done: task.done === true })) : []
    saved = true
    render()
    say(tasks.length ? `${tasks.filter(task => !task.done).length} pendente(s)` : 'Nenhuma tarefa.')
  } catch (error) { saved = false; render(); problem(error) }
}
async function save() {
  render()
  try {
    await window.staticcore.storage.set(KEY, tasks)
    saved = true
    say(`${tasks.filter(task => !task.done).length} pendente(s)`)
  } catch (error) { saved = false; problem(error) }
}
addEventListener('DOMContentLoaded', () => {
  $('add').addEventListener('submit', event => {
    event.preventDefault()
    const text = $('text').value.trim()
    if (!text || tasks.length >= 200) return
    tasks.push({ text, done: false })
    $('text').value = ''
    void save()
  })
})
addEventListener('keydown', event => { if (event.key === 'Escape' && window.staticcore) window.staticcore.escape() })
const waiting = setInterval(() => {
  if (!window.staticcore) return
  clearInterval(waiting)
  void load()
}, 50)
