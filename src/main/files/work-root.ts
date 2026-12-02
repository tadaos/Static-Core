import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { FileRef } from '../../../packages/protocol/file'
import { inspectLocal } from './paths'

export async function prepareWorkRoot(userData: string, workspace: string): Promise<string> {
  const workspaceId = FileRef.shape.workspaceId.parse(workspace)
  await inspectLocal(userData, true)
  const parent = join(userData, 'file-work')
  await mkdir(parent, { mode: 0o700, recursive: true })
  await inspectLocal(parent, true)
  const root = join(parent, workspaceId)
  await mkdir(root, { mode: 0o700, recursive: true })
  await inspectLocal(root, true)
  return root
}
