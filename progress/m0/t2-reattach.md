# T2: Reanexação via @xterm/headless + serialize

**Dono:** Claude Code #2 · **Status:** ✅ (2026-10-20)

## Objetivo
Um "renderer" novo (reload da UI) reconstrói exatamente o estado do terminal a partir de um snapshot do supervisor + deltas posteriores, incluindo alternate screen, cursor, resize e scrollback.

## Como
- `spike/claude/t2/t2-reattach.cjs` + fixture `tui-fixture.cjs` (TUI própria: spam colorido com PT-BR/emoji no buffer normal, desenho em alternate screen com cursor estacionado, redraw no resize, saída do alt screen).
- Terminal A (supervisor) espelha o PTY. Snapshot = `{seq, cols, rows, data: serialize({scrollback:1000})}`. Terminal B novo aplica o snapshot + chunks com `seq > watermark`, e o resultado é comparado com A: texto completo (scrollback + viewport), cursor, flag alt, dimensões.
- Cenários: snapshot no meio do stream, ocioso, no alt screen desenhando, alt ocioso, alt após resize, volta ao normal, resize entre o snapshot e os deltas.

## Resultado
- **5 execuções × 8 snapshots = 40/40 idênticos** após a correção abaixo.

## Achado importante (vira regra do supervisor)
- 1ª versão: 2 falhas no meio do stream (o B perdia as linhas 37–43). Causa: o watermark usava o **seq recebido** (`onData`), mas o `Terminal.write` do headless é assíncrono; o `serialize()` reflete só o que já foi **parseado**. Correção: `parsedSeq`, atualizado no callback do `write`; o snapshot usa `parsedSeq`. **Regra: watermark = último chunk parseado pelo emulador, nunca o último recebido.**
- O resize precisa ser aplicado no PTY e no headless do supervisor no mesmo ponto da sequência (dono único do resize = supervisor). Deltas com resize no meio funcionaram.

## Limites / pendente para o M1
- Teste com TUI própria; claude/codex reais em alt screen ficam para os testes de uso (o Codex usa `--no-alt-screen` no harness).
- Medir memória por PTY com scrollback 1000–5000 (não medido).
- O snapshot pode ser grande com scrollback alto; considerar a compressão ou o limite no protocolo.
