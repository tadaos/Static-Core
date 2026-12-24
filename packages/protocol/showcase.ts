import { z } from 'zod'

// Contrato 6.11, card Vitrine: what an agent made, shown to the person, several items in one card. Main owns the items;
// the node's data is only its title.
export const SHOWCASE_MAX_ITEMS = 24
export const SHOWCASE_COMMENT_CHARS = 2000
export const ShowcaseKind = z.enum(['html', 'image', 'media', 'markdown', 'text'])
export type ShowcaseKind = z.infer<typeof ShowcaseKind>
// path: absolute, with links resolved. note: a short text of the agent on the item.
export type ShowcaseItem = { id: string; title: string; kind: ShowcaseKind; path: string; note?: string }

export const ShowcaseRef = z.object({ workspaceId: z.string().uuid(), nodeId: z.string().uuid() }).strict()
export type ShowcaseRef = z.infer<typeof ShowcaseRef>
export const ShowcaseItemRef = ShowcaseRef.extend({ itemId: z.string().uuid() }).strict()
export type ShowcaseItemRef = z.infer<typeof ShowcaseItemRef>
// seq grows with each state of any showcase in this run. chosen: the item the person chose. shown: the last one the
// renderer said is on screen, in this run.
export type ShowcaseState = ShowcaseRef & { seq: number; items: ShowcaseItem[]; chosen: string | null; shown: string | null }
// itemId null: none of them is on screen any more.
export const ShowcaseShownInput = ShowcaseRef.extend({ itemId: z.string().uuid().nullable() }).strict()
export type ShowcaseShownInput = z.infer<typeof ShowcaseShownInput>
export type ShowcaseItemChanged = ShowcaseItemRef & { missing: boolean }

export const ShowcaseViewBinding = ShowcaseItemRef.extend({ viewId: z.string().uuid(), generation: z.number().int().positive() }).strict()
export type ShowcaseViewBinding = z.infer<typeof ShowcaseViewBinding>
export type ShowcaseViewReservation = { binding: ShowcaseViewBinding; src: string; partition: string }
export type ShowcaseViewNotification = { binding: ShowcaseViewBinding; event: { type: 'ready' } | { type: 'error'; code: 'load_failed' | 'renderer_gone' } }

// The linked agent cards; preferred: the one that gets the answer unless the person picks another (null: they must).
export type ShowcaseTargets = { targets: { nodeId: string; name: string }[]; preferred: string | null }
export const ShowcaseFeedbackInput = ShowcaseItemRef.extend({
  choose: z.boolean(),
  comment: z.string().trim().max(SHOWCASE_COMMENT_CHARS).regex(/^[^\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]*$/).default(''),
  target: z.string().uuid().optional()
}).strict().refine(input => input.choose || input.comment.length > 0, 'Escolha o item ou escreva um comentário')
export type ShowcaseFeedbackInput = z.input<typeof ShowcaseFeedbackInput>
// delivered: the engine took it. not_sent: it never got there (reason). uncertain: it may have; never sent again by itself.
export type ShowcaseFeedbackResult = { status: 'delivered' | 'not_sent' | 'uncertain'; reason: string | null }

// showcase.show, from an agent. title defaults to the one the item had, else the file's name.
export const ShowcaseShowInput = z.object({
  name: z.string().min(1).max(200).optional(),
  items: z.array(z.object({
    path: z.string().min(1).max(4096), title: z.string().max(200).optional(), note: z.string().max(1000).optional()
  }).strict()).min(1).max(SHOWCASE_MAX_ITEMS),
  mode: z.enum(['replace', 'append']).optional()
}).strict()
export type ShowcaseShowInput = z.infer<typeof ShowcaseShowInput>
export type ShowcaseShowResult = {
  name: string; nodeId: string; created: boolean; total: number
  items: ({ path: string; id: string; title: string; kind: ShowcaseKind } | { path: string; error: string })[]
}
