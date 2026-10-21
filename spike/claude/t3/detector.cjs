// T3: Claude Code TUI readiness detector (claude 2.1.305 fingerprint). Positive recognition only:
// READY requires the input box (❯ between two ─── rules near the bottom) with empty input or a
// dim-only placeholder, cursor on the input line, and no blocking signal anywhere on screen.
// Anything unrecognized => NOT_READY (the queue pauses). Never infer "no dialog" from absence alone.
const SUPPORTED = ['2.1.305'];
const RULE = /^─{20,}\s*$/;
const BLOCKERS = [
  [/esc to interrupt/i, 'busy'],
  [/Do you want to (proceed|make this edit|create|run)/i, 'permission'],
  [/^\s*❯\s*\d+\.\s/m, 'numbered-choice'],          // permission / AskUserQuestion pickers
  [/Enter to (confirm|select)|↑\/↓ to (navigate|select)|Esc to cancel/i, 'picker'],
  [/trust this folder|Quick safety check/i, 'trust-dialog'],
  [/Press .* to (continue|exit)/i, 'modal'],
];

function detect(scr, { version } = {}) {
  const reasons = [];
  if (version && !SUPPORTED.includes(version)) return { ready: false, reasons: ['unknown-version'] };
  if (scr.exit) return { ready: false, reasons: ['exited'] };
  const text = scr.lines.join('\n');
  for (const [re, why] of BLOCKERS) if (re.test(text)) reasons.push(why);

  // locate the input box: last pair of rules with a ❯ line between them
  let box = null;
  for (let i = scr.lines.length - 1; i >= 2 && !box; i--) {
    if (!RULE.test(scr.lines[i])) continue;
    for (let j = i - 1; j >= 0 && i - j <= 12; j--) {
      if (RULE.test(scr.lines[j])) { box = { top: j, bottom: i }; break; }
    }
  }
  if (!box) reasons.push('no-input-box');
  else {
    const inner = scr.lines.slice(box.top + 1, box.bottom);
    if (inner.length !== 1) reasons.push(`multiline-input(${inner.length})`);
    const row = box.top + 1;
    const line = scr.lines[row] ?? '';
    if (!line.startsWith('❯')) reasons.push('no-prompt-glyph');
    const content = line.slice(1).trim();
    // 2.1.305 renders the placeholder (Try "...") in plain color, not dim: the reliable signal is
    // the cursor parked right after "❯ " (x=2). Typed text moves the cursor.
    const placeholder = /^Try ".*"$/.test(content) && scr.cursor.x === 2;
    if (content && !placeholder) reasons.push(content.startsWith('/') ? 'slash-command' : 'input-not-empty');
    if (scr.cursor.y !== row) reasons.push('cursor-not-in-input');
    if (!content && scr.cursor.x !== 2) reasons.push('cursor-not-at-start');

    // Busy: in 2.1.305 the input box stays EMPTY while a turn runs and "esc to interrupt" is not
    // shown; the only difference is the status line right above the box. Positive idle signals:
    // a finished-turn line ("✻ <verb> for Ns · done ...") or the startup banner with no spinner.
    let k = box.top - 1; while (k > 0 && !scr.lines[k].trim()) k--;
    const above = (scr.lines[k] ?? '').trim(); // last non-empty line above the input box
    const spinner = /^[·✢✳✶✻✽*]\s+\S.*…/.test(above) || /running \w+ hooks/i.test(above);
    const doneLine = /^✻ .+ for \d+[smh].* · done\b/.test(above);
    const startup = scr.lines.slice(0, box.top).some(l => /Claude Code v\d/.test(l)) && !scr.lines.slice(0, box.top).some(l => /^\s*[·✢✳✶✻✽*]\s+\S.*…/.test(l));
    if (spinner) reasons.push('busy-spinner');
    else if (!doneLine && !(startup && placeholder)) reasons.push('idle-not-positively-recognized');
  }
  return { ready: reasons.length === 0, reasons, box };
}

module.exports = { detect, SUPPORTED };
