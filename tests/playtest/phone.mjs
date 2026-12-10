// Adaptive phone playtest: finds real controls via the accessibility tree and taps them with touch.
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { existsSync, readFileSync, readdirSync, statSync, mkdirSync, appendFileSync, writeFileSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
const dir = resolve('.');
const shots = join(dir, 'out/playtest/phone');
mkdirSync(shots, { recursive: true });
function findPlaywright() {
  for (const r of [dir, resolve(dir, '..'), ...readdirSync(resolve(dir, '..')).map((d) => resolve(dir, '..', d))]) {
    const p = join(r, 'node_modules', 'playwright-core');
    if (existsSync(p)) return createRequire(join(r, 'package.json'))('playwright-core');
  }
  throw new Error('playwright-core not found');
}
const { chromium } = findPlaywright();
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.ttf': 'font/ttf', '.woff2': 'font/woff2' };
const server = createServer((req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^\/+/, '') || 'index.html';
  const parts = path.split('/');
  if (parts.some((p) => p.startsWith('.') || p === '..') || ['tests', 'tools', 'node_modules', 'out'].includes(parts[0])) { res.writeHead(404).end(); return; }
  const file = join(dir, path);
  if (!existsSync(file) || !statSync(file).isFile()) { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}/`;
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true, args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'] });
const close = () => browser.close();
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 });
const page = await ctx.newPage();
const LOG = join(shots, 'log.txt'); writeFileSync(LOG, '');
const log = (...a) => { const l = a.join(' '); console.log(l); appendFileSync(LOG, l + '\n'); };
page.on('pageerror', (e) => log('PAGEERROR', e.message));
let n = 0, acts = 0;
const shot = async (label = '') => { await page.screenshot({ path: join(shots, String(n++).padStart(2, '0') + '.png') }); if (label) log(`[shot ${n - 1}] ${label}`); };
const snap = async () => { try { return await page.locator('body').ariaSnapshot({ timeout: 5000 }); } catch (e) { return 'ERR ' + e.message; } };
const dump = async (label) => { const s = await snap(); log(`--- ${label}\n${s}`); return s; };
await page.goto(url, { waitUntil: 'load' });
await page.waitForFunction(() => document.documentElement.dataset.starhermit === 'running', null, { timeout: 120000 }).catch(() => {});
const btn = (re) => page.getByRole('button', { name: re }).first();
const tapBtn = async (re, wait = 1500) => {
  const b = btn(re);
  if (!(await b.count()) || !(await b.isVisible().catch(() => false))) return false;
  const bb = await b.boundingBox(); if (!bb) return false;
  await page.touchscreen.tap(bb.x + bb.width / 2, bb.y + bb.height / 2);
  log('tap', String(re), Math.round(bb.x + bb.width / 2), Math.round(bb.y + bb.height / 2));
  await page.waitForTimeout(wait); if (++acts % 6 === 0) await shot(); return true;
};
const waitBtn = async (re, ms = 60000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await btn(re).count()) return true; await page.waitForTimeout(1000); } return false; };
await waitBtn(/play/i, 120000);
await page.waitForTimeout(2000);
const names = async () => page.getByRole('button').evaluateAll((els) => els.map((b) => [b.getAttribute('aria-label') ?? b.innerText ?? '', b.disabled === true || b.getAttribute('aria-disabled') === 'true']));
const CARD = /^(10|[2-9AKQJ])[♠♥♦♣]$/;
const body = async () => (await snap());
const nav = async (path) => { for (const re of path) { if (!(await tapBtn(re, 1800))) log('MISSING', String(re)); } };
// Plays until the screen leaves "play" state or limit; returns last snapshot.
let passIdx = 0, att = 0, lastSig = '', triedSet = new Set();
async function playHand(label, maxActs = 120) {
  let last = '', stuck = 0;
  for (let i = 0; i < maxActs; i++) {
    const s = await snap();
    if (s === last) stuck++; else stuck = 0; last = s;
    const bs = await names();
    const RK = (c) => ({ A: 14, K: 13, Q: 12, J: 11 }[c.slice(0, -1)] ?? Number(c.slice(0, -1)));
    const cards = bs.filter(([n, d]) => CARD.test(n.trim()) && !d).map(([n]) => n.trim())
      .sort((a, b) => ((/♥|Q♠/.test(a) ? 100 : 0) - (/♥|Q♠/.test(b) ? 100 : 0)) || (process.env.STRAT === 'high' ? RK(b) - RK(a) : RK(a) - RK(b)));
    const other = bs.map(([n]) => n.trim());
    const pb = other.find((n) => /^Pass \d\/3$/.test(n));
    if (pb) { const k = Number(pb[5]); if (k < 3) { const pick = cards[(passIdx++) % cards.length]; await tapBtn(new RegExp('^' + pick + '$'), 700); } else { await tapBtn(/^Pass 3\/3$/, 2500); passIdx = 0; } continue; }
    const cont = other.find((n) => /^(continue|next|next match|next lesson|deal|next hand|ok|got it|close|done|start|play again|new game|finish|collect|next round|results|confirm|pass cards|back to|retry|try again|claim)/i.test(n));
    if (i % 4 === 0 || stuck === 3) log(`#${i} cards=${cards.join(',')} other=${other.filter((n)=>!CARD.test(n)).join('|')}`);
    if (/champion(ship)? (complete|over|results)|final standings/i.test(s) && !cards.length && !cont) break;
    if (!cards.length && other.some((n) => /^Leave to title/i.test(n))) { await shot('results-screen'); await dump('results'); if (!cont) break; }
    if (cont && (!cards.length || /pass|continue|next|deal|ok|done/i.test(cont))) { await tapBtn(new RegExp('^' + cont.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$'), 1800); continue; }
    if (cards.length) {
      // try a card; if nothing changes, try the next one
      const sig = cards.join(',');
      if (sig !== lastSig) { triedSet = new Set(); lastSig = sig; }
      const cand = cards.filter((c) => !triedSet.has(c));
      if (!cand.length) { triedSet = new Set(); att++; await page.waitForTimeout(1500); if (att > 6) { log('NOPROGRESS', label); await shot('noprogress'); break; } continue; }
      const nm = cand[0]; triedSet.add(nm);
      await tapBtn(new RegExp('^' + nm + '$'), 650);
      continue;
    }
    if (stuck > 4 && stuck % 3 === 0) await tapBtn(/^undo/i, 1500);
    await page.waitForTimeout(1500);
    if (stuck > 12) { log('STUCK', label); await shot('stuck'); break; }
  }
  await shot(label + '-end'); await dump(label + '-end');
}
await shot('title'); await dump('title');
const modes = (process.env.MODE ?? 'learn,tournament').split(',');
await nav([/^play/i]);
await dump('modes');
const first = async (skip) => { const bs = await names(); const c = bs.find(([n, d]) => !d && n && !skip.test(n)); if (!c) return false; log('first ->', c[0]); return tapBtn(new RegExp('^' + c[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$'), 2000); };
for (const mode of modes) {
  log('=== MODE', mode);
  if (mode === 'learn') { await nav([/^learn/i, /^1\./]); await playHand('lesson', 90); await nav([/^pause/i]); await dump('pause'); await shot('pause'); await nav([/^resume/i]); }
  if (mode === 'journey') { await nav([/^journey/i]); await dump('journey'); await shot('journey'); await first(/^(back|pause|sign|settings|help)/i); await dump('stage'); await shot('stage'); await playHand('journey1', 250); }
  if (mode === 'tournament') { await nav([/^tournament/i]); await dump('tournament'); await shot('tournament'); for (let k=0;k<3;k++){ const m=(await names()).find(([n])=>/^Matches/i.test(n)); log('matches btn',m&&m[0]); if(m&&/·\s*1\b/.test(m[0])) break; await tapBtn(/^Matches/i,800);} await shot('setup'); await nav([/start championship/i]); await dump('t-start'); await playHand('tourn', 1500); }
  await dump('post-' + mode);
  if (mode !== modes[modes.length - 1]) { await page.goto(url); await waitBtn(/^play/i, 120000); await page.waitForTimeout(2000); await nav([/^play/i]); }
}
await close(); server.close(); process.exit(0);
