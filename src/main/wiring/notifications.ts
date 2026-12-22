import { app, Notification } from 'electron'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import type { Core } from './core'

// System notifications (plano de usabilidade D2): the app's only way to give one, behind one preference
// (Configurações → Notificações), off until the person turns it on. False: none was given; the inbox still has it.
export type Push = (title: string, body: string, onClick?: () => void) => boolean
export function wireNotifications({ handle }: Pick<Core, 'handle'>): Push {
  const file = join(app.getPath('userData'), 'notifications.json')
  let enabled = false
  try { enabled = JSON.parse(readFileSync(file, 'utf8')).enabled === true } catch { /* Never set. */ }
  handle('notifications:enabled', () => enabled)
  handle('notifications:set', (value: unknown) => {
    const next = z.boolean().parse(value)
    writeFileSync(file, JSON.stringify({ enabled: next }))
    return enabled = next
  })
  return (title, body, onClick) => {
    if (!enabled || !Notification.isSupported()) return false
    const notification = new Notification({ title: title.slice(0, 120), body })
    if (onClick) notification.on('click', onClick)
    notification.show()
    return true
  }
}
