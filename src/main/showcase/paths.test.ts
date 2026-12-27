import { afterEach, beforeEach, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inspectItem, kindOf, openFile, readText, resolveAsset } from './paths'

let base: string, project: string, outside: string
beforeEach(() => {
  base = realpathSync.native(mkdtempSync(join(tmpdir(), 'stcore-showcase-paths-')))
  project = join(base, 'project'); outside = join(base, 'project-2')
  for (const folder of [project, outside, join(project, 'site', 'css'), join(project, 'site', '.git')]) mkdirSync(folder, { recursive: true })
  for (const file of ['site/index.html', 'site/css/a b.css', 'site/.git/config.json', 'site/.env.json', 'site/server.ts', 'data.json']) writeFileSync(join(project, file), 'x')
  writeFileSync(join(outside, 'secret.json'), 'segredo')
  // Junctions need no privilege on Windows.
  symlinkSync(outside, join(project, 'site', 'link'), 'junction')
  symlinkSync(join(project, 'site', '.git'), join(project, 'site', 'hidden'), 'junction')
})
afterEach(() => rmSync(base, { recursive: true, force: true, maxRetries: 3 }))

it('gives each extension its kind', () => {
  expect(['a.HTML', 'a.htm', 'a.svg', 'a.JPG', 'a.mp4', 'a.ogg', 'a.md', 'a.txt', 'Makefile', 'a.pdf'].map(kindOf))
    .toEqual(['html', 'html', 'image', 'image', 'media', 'media', 'markdown', 'text', 'text', 'text'])
})

it('takes only files whose real path is in the folders of the work', async () => {
  const inspect = (path: string, roots = [project]) => inspectItem(path, project, roots)
  await expect(inspect(join(project, 'site', 'index.html'))).resolves.toEqual({ path: join(project, 'site', 'index.html'), kind: 'html', name: 'index.html' })
  await expect(inspect('site/../data.json')).resolves.toMatchObject({ path: join(project, 'data.json'), kind: 'text' })
  // A sibling whose name starts the same, a way up, a link out.
  for (const path of [join(outside, 'secret.json'), '../project-2/secret.json', 'site/link/secret.json']) await expect(inspect(path)).rejects.toThrow('Outside the project: save the file')
  await expect(inspect(join(outside, 'secret.json'), [project, outside])).resolves.toMatchObject({ path: join(outside, 'secret.json') })
  await expect(inspect('nada.html')).rejects.toThrow('File not found')
  await expect(inspect('site')).rejects.toThrow('Not a readable file')
  await expect(inspect('a\0b')).rejects.toThrow('Not a plain local path')
  if (process.platform === 'win32') for (const path of ['\\\\server\\share\\a.html', '//server/share/a.html', '\\\\?\\C:\\a.html', 'site\\index.html:x']) await expect(inspect(path)).rejects.toThrow('Not a plain local path')
})

it('says the same of what is and is not there outside, also behind a link', async () => {
  symlinkSync(join(outside, 'nada'), join(project, 'quebrado'), 'junction')
  const said = (path: string) => inspectItem(path, project, [project]).then(() => 'shown', (error: Error) => error.message)
  const existing = await said('site/link/secret.json')
  expect(existing).toContain('Outside the project')
  for (const path of ['site/link/nada.json', 'site/link/nada/x.json', 'quebrado', 'quebrado/x.json', join(outside, 'nada.json')]) expect(await said(path), path).toBe(existing)
  expect(await said('site/nova/x.json')).toContain('File not found')
})

it.runIf(process.platform === 'win32')('tells a folder from its sibling that differs only by case', async context => {
  await expect(inspectItem('SITE/INDEX.HTML', project, [project])).resolves.toMatchObject({ path: join(project, 'site', 'index.html') })
  const folder = join(base, 'sensivel'), upper = join(folder, 'Work'), lower = join(folder, 'work')
  mkdirSync(folder)
  try { execFileSync('fsutil.exe', ['file', 'setCaseSensitiveInfo', folder, 'enable'], { stdio: 'ignore', windowsHide: true }) } catch { return context.skip() }
  for (const each of [upper, lower]) { mkdirSync(each); writeFileSync(join(each, 'a.html'), 'x') }
  writeFileSync(join(lower, 'secret.json'), 'segredo')
  await expect(inspectItem(join(upper, 'a.html'), upper, [upper])).resolves.toMatchObject({ kind: 'html' })
  await expect(inspectItem(join(lower, 'a.html'), upper, [upper])).rejects.toThrow('Outside the project')
  // Nor does a page reach the sibling through a link of its folder.
  symlinkSync(lower, join(upper, 'link'), 'junction')
  expect(await resolveAsset(join(upper, 'a.html'), 'link/secret.json')).toBeUndefined()
})

it('holds the size limits and takes as text only UTF-8', async () => {
  const file = (name: string, content: string | Buffer, size?: number) => { const path = join(project, name); writeFileSync(path, content); if (size) truncateSync(path, size); return path }
  await expect(inspectItem(file('a.md', 'a', 1024 * 1024 + 1), project, [project])).rejects.toThrow('1 MiB')
  await expect(inspectItem(file('a.png', 'a', 32 * 1024 * 1024 + 1), project, [project])).rejects.toThrow('32 MiB')
  await expect(inspectItem(file('a.mp4', 'a', 32 * 1024 * 1024 + 1), project, [project])).resolves.toMatchObject({ kind: 'media' })
  await expect(inspectItem(file('a.pdf', Buffer.from([0x25, 0xff, 0xfe])), project, [project])).rejects.toThrow('PDF or Office')
  await expect(readText(file('nul.txt', 'a\0b'))).rejects.toThrow('showcase_not_text')
  expect(await readText(file('b.txt', '\ufeffação\n'))).toBe('ação\n')
})

it('serves a page only web files under its folder, by their real path', async () => {
  const page = join(project, 'site', 'index.html'), get = (path: string) => resolveAsset(page, path)
  expect(await get('index.html')).toMatchObject({ path: page, type: 'text/html; charset=utf-8' })
  expect(await get('css/a%20b.css')).toMatchObject({ path: join(project, 'site', 'css', 'a b.css') })
  for (const path of ['', 'css', 'css/', '../data.json', '..%2Fdata.json', '%2e%2e/data.json', '..%5Cdata.json', 'css/%2E%2E/%2e%2e/data.json', '.env.json', '.git/config.json', 'hidden/config.json',
    'link/secret.json', 'server.ts', 'nada.css', 'index.html%3A%3A%24DATA', 'css%00.css', '%zz.css', 'C%3A/data.json'])
    expect(await get(path), path).toBeUndefined()
})

it('refuses a file that became a link since it was shown', async () => {
  const folder = join(project, 'site', 'css'), path = join(folder, 'secret.json')
  writeFileSync(path, 'x')
  await (await openFile(path, 10)).handle.close()
  await expect(openFile(path, 0)).rejects.toThrow('showcase_file_too_large')
  rmSync(folder, { recursive: true })
  symlinkSync(outside, folder, 'junction')
  await expect(openFile(path, 10)).rejects.toThrow('showcase_file_missing')
})
