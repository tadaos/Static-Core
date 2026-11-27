// Run with Node on Windows. All mutations are confined to the generated fixture.
const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash } = require('node:crypto')
const assert = require('node:assert/strict')

const size = 512 * 1024
const bytes = byte => Buffer.alloc(size, byte)
const hash = buffer => createHash('sha256').update(buffer).digest('hex')
const known = new Set([hash(bytes(65)), hash(bytes(66))])
const metadata = (left, right) => ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs'].every(key => left[key] === right[key])
const identity = (left, right) => left.dev === right.dev && left.ino === right.ino

async function capture(file, checkpoint = async () => {}) {
  const handle = await fs.open(file, 'r')
  try {
    const before = await handle.stat({ bigint: true })
    const data = Buffer.alloc(size)
    const head = await handle.read(data, 0, size / 2, 0)
    await checkpoint()
    const tail = await handle.read(data, size / 2, size / 2, size / 2)
    const after = await handle.stat({ bigint: true })
    const atPath = await fs.stat(file, { bigint: true })
    return {
      sizeOK: head.bytesRead + tail.bytesRead === size,
      sameHandleMetadata: metadata(before, after),
      samePathIdentity: identity(after, atPath),
      samePathMetadata: metadata(after, atPath),
      fixtureKnown: known.has(hash(data)),
    }
  } finally { await handle.close() }
}

async function checkAncestors(directory) {
  for (let current = directory; ; current = path.dirname(current)) {
    const stat = await fs.lstat(current)
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('destino redirecionado')
    if (current === path.dirname(current)) return
  }
}

async function stagedExport(directory, destination, fail) {
  await checkAncestors(directory)
  const staging = await fs.mkdtemp(path.join(directory, '.stage-'))
  const temp = path.join(staging, 'payload')
  try {
    const output = await fs.open(temp, 'wx')
    try {
      await output.writeFile('parte')
      if (fail) throw Object.assign(new Error('falha injetada'), { code: 'ENOSPC' })
      await output.writeFile(' restante')
      await output.sync()
    } finally { await output.close() }
    await fs.link(temp, path.join(directory, destination))
  } finally {
    await fs.unlink(temp).catch(error => { if (error.code !== 'ENOENT') throw error })
    await fs.rmdir(staging)
  }
}

async function main() {
  assert.equal(process.platform, 'win32')
  const root = await fs.mkdtemp(path.join(__dirname, '.s2-'))
  try {
    const original = path.join(root, 'source')
    await fs.writeFile(original, bytes(65))
    console.log('baseline', await capture(original))
    const results = { inPlace: [], replace: [] }
    for (let repeat = 0; repeat < 12; repeat++) {
      await fs.writeFile(original, bytes(65))
      results.inPlace.push(await capture(original, async () => {
        const writer = await fs.open(original, 'r+')
        try { await writer.writeFile(bytes(66)); await writer.sync() } finally { await writer.close() }
      }))
      await fs.writeFile(original, bytes(65))
      results.replace.push(await capture(original, async () => {
        const pending = path.join(root, 'other')
        await fs.writeFile(pending, bytes(66), { flag: 'wx' })
        try { await fs.rename(pending, original) } catch (error) {
          if (error.code !== 'EPERM' && error.code !== 'EBUSY') throw error
          if (repeat === 0) console.log('atomic replacement with reader open:', error.code)
          // A different save strategy can still publish a new file while the old handle remains open.
          const backup = path.join(root, 'old')
          await fs.rename(original, backup)
          await fs.rename(pending, original)
          await fs.unlink(backup)
        }
      }))
    }
    for (const [key, samples] of Object.entries(results)) {
      console.log(key, JSON.stringify({ count: samples.length, accepted: samples.filter(x => x.sizeOK && x.sameHandleMetadata && x.samePathMetadata).length, mixed: samples.filter(x => !x.fixtureKnown).length, samples: [...new Set(samples.map(x => JSON.stringify(x)))].map(JSON.parse) }))
    }
    assert.ok(results.inPlace.every(x => !x.fixtureKnown))
    assert.ok(results.replace.every(x => x.fixtureKnown && !x.samePathIdentity))

    await fs.writeFile(original, bytes(65))
    const pausedWriter = await fs.open(original, 'r+')
    try {
      await pausedWriter.write(bytes(66), 0, size / 2, 0)
      await pausedWriter.sync()
      console.log('writer paused halfway', JSON.stringify([await capture(original), await capture(original)]))
      await pausedWriter.write(bytes(66), size / 2, size / 2, size / 2)
    } finally { await pausedWriter.close() }

    const final = path.join(root, 'export')
    await fs.writeFile(final, 'preservar', { flag: 'wx' })
    await assert.rejects(fs.open(final, 'wx'), { code: 'EEXIST' })
    await assert.rejects(stagedExport(root, 'export'), { code: 'EEXIST' })
    assert.equal(await fs.readFile(final, 'utf8'), 'preservar')
    const direct = await fs.open(path.join(root, 'direct'), 'wx')
    await direct.writeFile('incompleto')
    await direct.close()
    assert.equal(await fs.readFile(path.join(root, 'direct'), 'utf8'), 'incompleto')
    await assert.rejects(stagedExport(root, 'failed', true), { code: 'ENOSPC' })
    await assert.rejects(fs.stat(path.join(root, 'failed')), { code: 'ENOENT' })
    const collision = path.join(root, 'alias')
    await fs.link(final, collision)
    assert.equal((await fs.stat(collision)).nlink, 2)
    await assert.rejects(fs.open(collision, 'wx'), { code: 'EEXIST' })
    await assert.rejects(stagedExport(root, 'alias'), { code: 'EEXIST' })
    assert.equal(await fs.readFile(final, 'utf8'), 'preservar')
    const junction = path.join(root, 'junction')
    const diverted = path.join(root, 'diverted')
    await fs.mkdir(diverted)
    await fs.symlink(diverted, junction, 'junction')
    try {
      await assert.rejects(stagedExport(junction, 'unexpected'), /redirecionado/)
      await fs.writeFile(path.join(junction, 'probe'), 'dentro da fixture', { flag: 'wx' })
      assert.equal(await fs.readFile(path.join(diverted, 'probe'), 'utf8'), 'dentro da fixture')
    } finally { await fs.unlink(junction) }
    await stagedExport(root, 'saved')
    assert.equal(await fs.readFile(path.join(root, 'saved'), 'utf8'), 'parte restante')
    assert.equal((await fs.stat(path.join(root, 'saved'))).nlink, 1)
    console.log('export', JSON.stringify({ collision: 'preserved', directWxPartial: true, stagedEnospc: 'no final', hardLinkCollision: 'preserved', junction: 'refused; raw wx follows', success: 'complete', stagingOrphans: (await fs.readdir(root)).filter(name => name.startsWith('.stage-')).length }))
  } finally {
    // The absolute target is freshly generated under this script, never supplied by a caller.
    assert.ok(path.isAbsolute(root) && path.dirname(root) === __dirname && path.basename(root).startsWith('.s2-'))
    await fs.rm(root, { recursive: true })
  }
}

main().catch(error => { console.error(error); process.exitCode = 1 })
