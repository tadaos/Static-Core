import { app } from 'electron'
import { existsSync } from 'node:fs'
import { delimiter, isAbsolute, join } from 'node:path'
import { dispatcherCommand } from '../../hooks/settings'
import { installMainLog } from '../main-log'

// The instance (its data directory and pipe) and the external tools: called before the app is ready.
export function configureInstance() {
  const instance = process.env.STCORE_INSTANCE || (app.isPackaged ? 'stable' : 'dev')
  if (!/^[a-zA-Z0-9_-]{1,32}$/.test(instance)) throw new Error('STCORE_INSTANCE inválida')
  if (process.env.STCORE_DATA_DIR && !isAbsolute(process.env.STCORE_DATA_DIR)) throw new Error('STCORE_DATA_DIR precisa ser um caminho absoluto')
  app.setPath('userData', process.env.STCORE_DATA_DIR || join(app.getPath('appData'), 'staticCore', instance))
  installMainLog(app.getPath('userData'))
  // The stcore CLI and the pipe ACL helper live outside the asar when packaged (extraResources).
  const cliDirectory = app.isPackaged ? join(process.resourcesPath, 'cli') : join(__dirname, '../cli')
  const aclHelper = app.isPackaged ? join(process.resourcesPath, 'pipe-acl.ps1') : join(__dirname, 'pipe-acl.ps1')
  // Hooks run the CLI with an absolute external Node (Node 24 is a requirement for now). Without both, sessions get
  // no hooks, never see SessionStart, and automatic delivery stays off.
  const cliScript = join(cliDirectory, 'index.cjs')
  const externalNode = () => (process.env.Path ?? process.env.PATH ?? '').split(delimiter).map(directory => join(directory.replace(/^"|"$/g, ''), 'node.exe')).find(file => existsSync(file))
  function hookCommand(shell: 'bash' | 'powershell') {
    const node = externalNode()
    return node && existsSync(cliScript) ? dispatcherCommand(node, cliScript, shell) : null
  }
  return { instance, cliDirectory, aclHelper, cliScript, externalNode, hookCommand }
}
export type Environment = ReturnType<typeof configureInstance>
