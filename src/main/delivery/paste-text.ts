// Some TUIs drop characters from a paste (5.35: '→' in Codex; D46, delivery capture 2026-10-28: the dash '—') while
// letters (accents included), digits, ASCII punctuation and spacing survive: the text without anything outside
// letters, marks, digits, whitespace and printable ASCII, for the comparison of the end before the cursor (plan.ts).
export const withoutSymbols = (value: string) => value.replace(/[^\p{L}\p{M}\p{N}\s\x21-\x7e]/gu, '')
