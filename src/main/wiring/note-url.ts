export function noteHttpsUrl(raw: unknown): URL | undefined {
  // URL normalizes controls and can repair a missing authority.
  if (typeof raw !== 'string' || raw.length > 8192 || /\p{Cc}/u.test(raw) || !/^https:\/\/[^/?#\\]/i.test(raw)) return
  try {
    const url = new URL(raw)
    if (url.protocol === 'https:' && url.hostname && !url.username && !url.password) return url
  } catch { return }
}
