// How the page hands its extraction to main: in slices, each with a deadline of its own there.
import { FILE_EXTRACT_SLICE_CHARS, FileExtractionError, type FileExtractSlice } from '../../packages/protocol/file'

export type Fragment = { text: string; end: boolean; anchor?: string; objects?: true }
// When the current slice began, and the ms spent on objects in it (objects.ts).
export type SliceClock = { start: number; objects: number }
export const newClock = (): SliceClock => ({ start: performance.now(), objects: 0 })

// Past any of these a slice goes out with what it has, so that the next step begins with the whole deadline: the time
// spent on objects is never taken from the text that follows them.
const SLICE_MS = 500
const SLICE_OBJECT_MS = 50

export function slicer(open: () => AsyncGenerator<Fragment>, clock: SliceClock): () => Promise<FileExtractSlice> {
  let source: AsyncGenerator<Fragment> | undefined
  let pending: Fragment | undefined
  return async () => {
    try {
      Object.assign(clock, newClock())
      source ??= open()
      const fragments: Fragment[] = []
      let size = 0
      while (fragments.length < 128 && size < FILE_EXTRACT_SLICE_CHARS) {
        if (fragments.length && (clock.objects > SLICE_OBJECT_MS || performance.now() - clock.start > SLICE_MS)) break
        if (!pending) {
          const item = await source.next()
          if (item.done) return { done: true, fragments }
          pending = item.value
        }
        if (size + pending.text.length > FILE_EXTRACT_SLICE_CHARS) break
        size += pending.text.length
        fragments.push(pending)
        pending = undefined
      }
      return { done: false, fragments }
    } catch (error) {
      const code = FileExtractionError.safeParse(error instanceof Error ? error.message : undefined)
      return { error: code.success ? code.data : 'file_extraction_failed' }
    }
  }
}
