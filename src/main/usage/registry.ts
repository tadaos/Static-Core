import { antigravity } from './providers/antigravity'
import { claude } from './providers/claude'
import { codex } from './providers/codex'
import type { UsageProviderDef } from './providers/common'

// A new CLI is one reader file and one line here. CLIs without a known usage source stay out (plan decision 2).
export const USAGE_PROVIDERS: readonly UsageProviderDef[] = Object.freeze([claude, codex, antigravity])

export type { UsageProviderDef } from './providers/common'
