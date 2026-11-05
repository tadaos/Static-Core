// Builds assets/icon.ico (16-256, PNG entries) from assets/icon*.svg with Playwright Chromium.
// usage: node scripts/build-icon.cjs [assetsDir=assets] [previewDir=progress/v5/design]
const { chromium } = require(require.resolve('playwright', { paths: [process.cwd()] }));
const fs = require('fs'), path = require('path');
const [assets = 'assets', out = 'progress/v5/design'] = process.argv.slice(2);
const src = (s) => s <= 16 ? 'icon-16.svg' : s <= 48 ? 'icon-32.svg' : 'icon.svg';
const sizes = [16, 24, 32, 48, 64, 128, 256];
(async () => {
  const b = await chromium.launch(); const p = await b.newPage();
  const pngs = {};
  for (const s of [...sizes, 1024]) {
    const svg = fs.readFileSync(path.join(assets, src(s)), 'utf8');
    await p.setViewportSize({ width: s, height: s });
    await p.setContent(`<html><body style="margin:0;background:transparent">${svg.replace('<svg ', `<svg width="${s}" height="${s}" `)}</body></html>`);
    pngs[s] = await p.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width: s, height: s } });
  }
  fs.writeFileSync(path.join(out, 'icone-1024.png'), pngs[1024]);
  // ICO with PNG entries
  const head = Buffer.alloc(6); head.writeUInt16LE(1, 2); head.writeUInt16LE(sizes.length, 4);
  let off = 6 + 16 * sizes.length; const dir = [], data = [];
  for (const s of sizes) { const e = Buffer.alloc(16); e[0] = s & 255; e[1] = s & 255; e.writeUInt16LE(1, 4); e.writeUInt16LE(32, 6); e.writeUInt32LE(pngs[s].length, 8); e.writeUInt32LE(off, 12); off += pngs[s].length; dir.push(e); data.push(pngs[s]); }
  fs.writeFileSync(path.join(assets, 'icon.ico'), Buffer.concat([head, ...dir, ...data]));
  // preview sheet: each size at 1x and 8x nearest, on dark and light
  const imgs = sizes.map(s => `<div><img src="data:image/png;base64,${pngs[s].toString('base64')}" style="width:${s}px"><br><img src="data:image/png;base64,${pngs[s].toString('base64')}" style="width:${Math.min(s * 4, 256)}px;image-rendering:pixelated"><br>${s}</div>`).join('');
  const html = `<html><body style="margin:0;font:12px sans-serif">${['#202020', '#f3f3f3'].map(bg => `<div style="display:flex;gap:16px;align-items:end;padding:16px;background:${bg};color:#888">${imgs}</div>`).join('')}</body></html>`;
  await p.setViewportSize({ width: 1300, height: 700 }); await p.setContent(html);
  await p.screenshot({ path: path.join(out, 'icone-tamanhos.png'), fullPage: true });
  await b.close();
})();
