// Claude Code readiness (owned by Claude Code #2). Fingerprint: claude 2.1.305 (see progress/m0/t3-readiness.md).
// before-paste: positive idle recognition via the T3 detector.
// before-enter: poll the PARSED emulator (no fixed delay as readiness) until the input box holds
// exactly our paste and nothing else; anything else => not ready (delivery withholds Enter).
const fs = require('node:fs');
const path = require('node:path');
const { call } = require('./rpc.cjs');
const { detect } = require('../claude/t3/detector.cjs');

const VERSION = '2.1.305';
const wait = ms => new Promise(r => setTimeout(r, ms));
async function screenOf(session) {
  const c = JSON.parse(fs.readFileSync(path.join(__dirname, '../harness/connection.json'), 'utf8'));
  return call(c.pipe, 'screen', { id: session.harness_id, token: c.token });
}
// Lines between the input box rules (the detector's box), trimmed.
function inputLines(scr, box) { return scr.lines.slice(box.top + 1, box.bottom).map(l => l.replace(/^❯\s?/, '').trimEnd()); }

function pasteMatches(scr, text) {
  const v = detect(scr, { version: VERSION });
  if (!v.box) return { ok: false, why: 'no-input-box' };
  // Expected while our paste sits in the box; cursor position is checked per mode below.
  const hard = v.reasons.filter(r => !['input-not-empty', 'idle-not-positively-recognized', 'cursor-not-in-input', 'cursor-not-at-start'].includes(r) && !r.startsWith('multiline-input'));
  if (hard.length) return { ok: false, why: hard.join(',') };
  const lines = inputLines(scr, v.box).filter(l => l.trim());
  const extra = text.split('\n').length - 1;
  // 2.1.305: LARGE multi-line pastes collapse to "[Pasted text #N +K lines]" (format check only).
  // Smaller pastes render LITERALLY, soft-wrapped at the terminal width, with an NBSP after ❯ and
  // 2-space continuation indent. For those, compare the content with all whitespace removed
  // (wrapping/indent are presentation), and require the cursor on the last input line.
  const collapsed = extra > 0 && lines.length === 1 && scr.cursor.y === v.box.top + 1 && new RegExp(`^\\[Pasted text #\\d+ \\+${extra} lines?\\]$`).test(lines[0].trim());
  const squash = s => s.replace(/\s+/g, '');
  const literal = squash(lines.join('')) === squash(text) && scr.cursor.y === v.box.bottom - 1;
  const ok = collapsed || literal;
  return { ok, mode: collapsed ? 'collapsed' : literal ? 'literal' : null, why: ok ? null : `input=${JSON.stringify(lines).slice(0, 160)}` };
}

module.exports = async function claudeReadiness(session, screen, { phase, text }) {
  if (phase === 'before-paste') {
    const v = detect(screen, { version: VERSION });
    return v.ready ? { ready: true } : { ready: false, reason: 'claude_not_ready:' + v.reasons.join(',') };
  }
  if (phase === 'before-enter') {
    let last = { why: 'not-checked' };
    for (let i = 0; i < 20; i++) {           // up to ~3s for the emulator to parse the paste
      const scr = i === 0 ? screen : await screenOf(session);
      last = pasteMatches(scr, text);
      if (last.ok) {
        // revalidate once more immediately before Enter (human key between paste and Enter)
        const again = pasteMatches(await screenOf(session), text);
        return again.ok ? { ready: true } : { ready: false, reason: 'changed_before_enter:' + again.why };
      }
      await wait(150);
    }
    return { ready: false, reason: 'paste_not_confirmed:' + last.why };
  }
  return { ready: false, reason: 'unknown_phase' };
};
module.exports.pasteMatches = pasteMatches; // exported for offline tests
