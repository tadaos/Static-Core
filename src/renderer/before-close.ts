// What a card still has to save when the app closes: each one registers how to send it now, and main waits (at most 2 s)
// for all of them (app:flush).
const savers = new Set<() => Promise<unknown>>()
export const beforeClose = (save: () => Promise<unknown>) => { savers.add(save); return () => { savers.delete(save) } }
export const saveBeforeClose = () => Promise.allSettled([...savers].map(save => save()))
