// Only attribute operations. Do not substitute readFile to identify online-only files.
const fs = require('node:fs/promises')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { performance } = require('node:perf_hooks')
const assert = require('node:assert/strict')

const measure = elapsed => ({
  medianMs: +[...elapsed].sort((a, b) => a - b)[Math.floor(elapsed.length / 2)].toFixed(3),
  minMs: +Math.min(...elapsed).toFixed(3),
  maxMs: +Math.max(...elapsed).toFixed(3),
})

function attrs(file) {
  const start = performance.now()
  const result = spawnSync('pwsh.exe', [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-File', path.join(__dirname, 's2-attributes.ps1'), '-LiteralPath', file,
  ], { encoding: 'utf8', windowsHide: true, timeout: 5000 })
  const elapsed = performance.now() - start
  if (result.error || result.status !== 0) throw new Error('attribute helper failed: ' + (result.error?.code ?? result.status))
  return { ...JSON.parse(result.stdout), elapsed }
}

async function main() {
  assert.ok(process.argv.length >= 3, 'supply one online-only file and optionally one local control')
  for (const [index, file] of process.argv.slice(2).entries()) {
    const before = attrs(file)
    const latencies = []
    let stat
    for (let sample = 0; sample < 101; sample++) {
      const start = performance.now()
      stat = await fs.stat(file)
      latencies.push(performance.now() - start)
    }
    const after = attrs(file)
    const third = attrs(file)
    assert.equal(before.bits, after.bits)
    assert.equal(after.bits, third.bits)
    const { elapsed, ...attributes } = before
    console.log(JSON.stringify({
      sample: index + 1, attributes, unchanged: true,
      nodeStat: { size: stat.size, blocks: stat.blocks, isFile: stat.isFile(), ...measure(latencies.slice(1)), firstMs: +latencies[0].toFixed(3) },
      pwshEndToEnd: measure([elapsed, after.elapsed, third.elapsed]),
    }))
  }
}
main().catch(error => { console.error(error.code ?? error.message); process.exitCode = 1 })
