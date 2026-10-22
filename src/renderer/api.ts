import type { DesktopApi } from '../../packages/protocol'
declare global { interface Window { stcore: DesktopApi } }
export const api = window.stcore
