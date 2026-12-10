// Desktop playtest: real clicks/keys through the canvas UI at 1440x900.
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { existsSync, readFileSync, readdirSync, statSync, mkdirSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
const dir = resolve('.');
const OUT = join(dir, 'out/playtest/desktop'); mkdirSync(OUT, { recursive: true });
function findPlaywright() {
  const roots = [dir, resolve(dir, '..'), '/', ...readdirSync(resolve(dir, '..')).map((d) => resolve(dir, '..', d))];
  for (const r of roots) { const p = join(r, 'node_modules', 'playwright-core'); if (existsSync(p)) return createRequire(join(r, 'package.json'))('playwright-core'); }
  throw new Error('playwright-core not found');
}
const { chromium } = findPlaywright();
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.webp': 'image/webp', '.ogg': 'audio/ogg', '.ttf': 'font/ttf' };
const remoteIndex = join(dir, 'starhermit-remote.json');
const remote = existsSync(remoteIndex) ? Object.fromEntries(Object.entries(JSON.parse(readFileSync(remoteIndex, 'utf8')).files).map(([name, meta]) => [meta.sha256, name])) : {};
const server = createServer((req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^\/+/, '') || 'index.html';
  if (path === 'api/v1/time') { res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ serverTime: Date.now(), serverTimeIso: new Date().toISOString() })); return; }
  if (path.startsWith('_remote/')) {
    const name = remote[path.split('/').at(-1)]; const f = name && join(dir, name);
    if (!f || !existsSync(f) || !statSync(f).isFile()) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'content-type': types[extname(f)] ?? 'application/octet-stream' }).end(readFileSync(f)); return;
  }
  const parts = path.split('/');
  if (parts.some((p) => p.startsWith('.') || p === '..') || ['tests', 'tools', 'node_modules', 'out'].includes(parts[0])) { res.writeHead(404).end(); return; }
  const file = join(dir, path);
  if (!existsSync(file) || !statSync(file).isFile()) { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}/`;
// Headless Chrome with software WebGL2 (SwiftShader): WebGPU frames screenshot blank here, and the
// shared gpu-chrome launcher offers no WebGL2 on the cluster, so launch our own.
const exe = process.env.CHROME_PATH;
const browser = await chromium.launch({ ...(exe ? { executablePath: exe } : { channel: 'chrome' }), headless: true,
  args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', ...(process.env.CHROME_EXTRA_ARGS ? JSON.parse(process.env.CHROME_EXTRA_ARGS) : [])] });
const gpu = 'swiftshader-webgl2'; const close = () => browser.close();
console.log('# chrome on', gpu);
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();
// WebGPU presents blank frames to screenshots in this environment; force the runtime's WebGL2 path.
await page.addInitScript(() => { try { Object.defineProperty(navigator, 'gpu', { get: () => undefined }); } catch (e) {} });
page.on('console', (m) => { if (m.type() === 'error') console.log('console error:', m.text()); });
page.on('pageerror', (e) => console.log('pageerror', e.message));
await page.goto(url, { waitUntil: 'load' });
await page.waitForFunction(() => ['running', 'error'].includes(document.documentElement.dataset.starhermit), null, { timeout: 120000 });
await page.waitForTimeout(3000);
let n = 0;
const shot = async (tag = '') => { await page.screenshot({ path: join(OUT, String(++n).padStart(2, '0') + '.png') }); console.log('shot', n, tag); };
const key = async (k, w = 700) => { await page.keyboard.down(k); await page.waitForTimeout(100); await page.keyboard.up(k); await page.waitForTimeout(w); };
const click = async (x, y, w = 700) => { await page.mouse.move(x, y); await page.waitForTimeout(80); await page.mouse.click(x, y); await page.waitForTimeout(w); };
const EXPLORE = process.env.EXPLORE !== '0';




const log = [];
const note = (m) => { console.log('NOTE', m); log.push(m); };
const acc = () => page.evaluate(() => document.getElementById('starhermit-access')?.innerText ?? '').catch(() => '');
const cardNames = () => page.evaluate(() => [...document.querySelectorAll('[role=button]')].map((e) => e.getAttribute('aria-label')).filter((a) => /^(10|[2-9JQKA])[♠♥♦♣]$/.test(a || '')));
const btnNames = () => page.evaluate(() => [...document.querySelectorAll('[role=button]')].map((e) => e.getAttribute('aria-label') || e.textContent));
const btn = (n) => page.getByRole('button', { name: n, exact: typeof n === 'string' }).first();
const press = async (n, w = 700) => { try { await btn(n).click({ timeout: 2500, force: true }); await page.waitForTimeout(w); return true; } catch { return false; } };
const RANK = { J: 11, Q: 12, K: 13, A: 14 };
const rank = (c) => RANK[c.slice(0, -1)] ?? Number(c.slice(0, -1));
const suit = (c) => c.slice(-1);
// danger for passing: Q/K/A of spades, then high hearts, then highest others
const passScore = (c) => (c === 'Q♠' ? 100 : suit(c) === '♠' && rank(c) >= 13 ? 90 + rank(c) : suit(c) === '♥' ? 40 + rank(c) : rank(c));
const playOrder = (cs) => { const hi = cs.filter((c) => c === 'Q♠' || (suit(c) === '♥' && rank(c) >= 10)); const rest = cs.filter((c) => !hi.includes(c)).sort((a, b) => rank(a) - rank(b)); return [...rest.slice(0, 1), ...hi.sort((a, b) => rank(b) - rank(a)), ...rest.slice(1)]; }; // low first, Q♠ last unless forced
let sinceShot = 0;
const maybeShot = async (tag, every = 3) => { if (++sinceShot >= every) { sinceShot = 0; await shot(tag); } };
const playFor = async (label, ms, until = null) => {
  const t0 = Date.now(); let lastScore = '';
  while (Date.now() - t0 < ms) {
    const names = await btnNames(); const a = await acc();
    const sc = (a.match(/You: -?\d+\s+\w+: -?\d+\s+\w+: -?\d+\s+\w+: -?\d+/) ?? [''])[0].replace(/\s+/g, ' ');
    if (sc && sc !== lastScore) { lastScore = sc; note(label + ' score ' + sc); }
    const res = names.find((n) => /^(Next match|New championship|Play again)/.test(n || ''));
    if (res) { await shot(label + ' RESULTS'); note(label + ' results shown: ' + names.filter((n) => n && !/^(10|[2-9JQKA])[♠♥♦♣]$/.test(n)).join(' / ')); return res; }
    const cards = await cardNames();
    const head = a.split('\n').slice(0, 16).join(' ');
    const passing = names.some((n) => /^Pass \d\/\d/.test(n || '')) && /Pass \d cards|Choose|pass/i.test(head) && !/Your turn/.test(head);
    if (passing && cards.length) {
      const pick = [...cards].sort((x, y) => passScore(y) - passScore(x)).slice(0, 3);
      note(label + ' passing ' + pick.join(' ') + ' from ' + cards.join(' '));
      for (const c of pick) { await press(c, 250); }
      await shot(label + ' pass-selected');
      await press(/^Pass \d\/\d/, 1500); await shot(label + ' passed'); continue;
    }
    if (/Your turn/.test(head) && cards.length) {
      const before = cards.length; let played = false;
      for (const c of playOrder(cards)) { const bb = await btn(c).boundingBox().catch(() => null); if (!bb) continue; await page.mouse.move(bb.x + 20, bb.y + 20); await page.waitForTimeout(250); await page.mouse.click(bb.x + 20, bb.y + 20); await page.waitForTimeout(700); const a2 = await acc(); if ((await cardNames()).length < before || !/Your turn/.test(a2.split('\n').slice(0, 16).join(' '))) { played = true; break; } }
      if (played) await maybeShot(label, 3); else { await page.waitForTimeout(300); }
      continue;
    }
    await page.waitForTimeout(500);
  }
  await shot(label + ' timeout'); return null;
};
const boot = async () => {
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(() => ['running', 'error'].includes(document.documentElement.dataset.starhermit), null, { timeout: 120000 }); await page.waitForTimeout(3000);
};
await shot('title'); note('title buttons ' + (await btnNames()).join(' / '));

// ---- Tournament, Hard opponents, three matches
await boot(); for (let k = 0; k < 6 && !(await btnNames()).some((x) => /^Tournament/.test(x || '')); k++) { await press('Play', 2500); }
await press(/^Tournament/, 1200); await shot('tournament setup'); note('tournament ' + (await btnNames()).join(' / '));
for (let i = 0; i < 4 && !(await btnNames()).some((n) => /Opponents.*Hard/.test(n || '')); i++) await press(/^Opponents/, 500);
await shot('opponents hard');
await press(/^Start championship/, 2500);
await key('Escape', 800); await shot('tour pause'); note('tour pause ' + (await btnNames()).join(' / ')); await press(/Fast AI/i, 600); await shot('fast ai'); await press(/^Resume/, 800);
for (let m = 0; m < 3; m++) { const rr = await playFor("tour" + m, 1200000); if (!rr) break; await press(new RegExp('^' + (/New championship/.test(rr) ? 'New championship' : 'Next match')), 2500); if (/New championship/.test(rr)) break; await shot('tour' + m + ' next'); }
await shot('tournament end');

// ---- Practice, Expert
await boot();
for (let k = 0; k < 6 && !(await btnNames()).some((x) => /^Practice/.test(x || '')); k++) { await press('Play', 2500); } await shot('modes'); note('modes ' + (await btnNames()).join(' / '));
await press(/^Practice/, 1200); await shot('practice setup'); note('practice ' + (await btnNames()).join(' / '));
await press(/^Expert/, 2500); await shot('practice table'); await key('KeyH', 800); await shot('hint');
let r = await playFor("practice", 240000);
if (r) { await press(/^Play again/, 2500); r = await playFor('practice-2', 200000); }
await key('Escape', 800); await shot('pause'); note('pause ' + (await btnNames()).join(' / '));
await press(/^Resume/, 800);

console.log(log.join('\n'));
import('node:fs').then((fs) => fs.writeFileSync(join(OUT, 'log.txt'), log.join('\n')));
await new Promise((r) => setTimeout(r, 500));
await close(); server.close();
