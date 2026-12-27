declare module 'sax' {
  export type Tag = { local: string; uri: string; attributes: Record<string, { value: string; local: string; uri: string }> }
  type Parser = {
    onopentag: (tag: Tag) => void
    onclosetag: () => void
    ondoctype: () => void
    onerror: (error: Error) => void
    write(text: string): Parser
    close(): void
  }
  export function parser(strict: boolean, options: { xmlns: true; strictEntities: true; position: false }): Parser
}
