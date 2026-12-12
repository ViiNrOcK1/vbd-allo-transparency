// Peak and current B3TR / VOT3 holdings of the top sellers and the wallets
// that funded them (Vinny, 2026-12-12: a holder says the "11M VOT3 storage
// wallet" never existed — check balances over time, not cumulative flows).
//
//   workflow input investigate=balances[:hours]   (sell window, default 120)
//
// For the top 2 sellers and their 6 biggest non-contract B3TR/VOT3 sources:
// replay every B3TR and VOT3 transfer in block order and report the peak
// balance of each token, the peak combined, when, and today's balance.
// Public log: counts only. Addresses: investigate/out.json (encrypted).
import { readFile, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { toEventSelector } from 'viem';
import { MAINNET } from '../src/abi.mjs';

const say = (...a) => console.log('[balances]', ...a);
const NODE = 'https://mainnet.vechain.org';
const HOURS = Number(String(process.env.APP ?? '').split(':')[1] || 120);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function req(p, b) {
  for (let i = 0; ; i++) {
    const r = await fetch(NODE + p, b ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) } : undefined).catch(() => null);
    if (r?.ok) return r.json();
    if (i >= 6) throw new Error(`HTTP ${r?.status} ${p}`);
    await sleep(1500 * (i + 1));
  }
}
const lc = (a) => String(a).toLowerCase();
const pad = (a) => '0x' + '0'.repeat(24) + lc(a).slice(2);
const addrOf = (t) => ('0x' + t.slice(26)).toLowerCase();
const T = toEventSelector('Transfer(address,address,uint256)');
const units = (h) => Number(BigInt(h) / 10n ** 15n) / 1000;
const iso = (ts) => new Date(ts * 1000).toISOString().slice(0, 16);
const best = await req('/blocks/best');
async function all(criteria) {
  const out = [];
  for (let offset = 0; offset < 20000; offset += 1000) {
    const page = await req('/logs/event', { range: { unit: 'block', from: 0, to: best.number }, options: { offset, limit: 1000 }, criteriaSet: [criteria], order: 'asc' });
    out.push(...page);
    if (page.length < 1000) break;
  }
  return out;
}

execFileSync('node', ['scripts/dumps.mjs'], { stdio: 'inherit', env: { ...process.env, APP: `dumps:${HOURS}` } });
const D = JSON.parse(await readFile('investigate/out.json', 'utf8'));
const top = (D.allSellers ?? []).sort((a, b) => b.b3tr - a.b3tr).slice(0, 2).map((s) => s.wallet);
const targets = new Set(top);
const KNOWN = new Set(Object.values(MAINNET).map(lc));
for (const w of top) {
  const by = new Map();
  for (const token of [MAINNET.b3tr, MAINNET.vot3]) for (const l of await all({ address: token, topic0: T, topic2: pad(w) })) {
    const f = addrOf(l.topics[1]);
    if (f === '0x0000000000000000000000000000000000000000' || KNOWN.has(f)) continue;
    by.set(f, (by.get(f) ?? 0) + units(l.data));
  }
  [...by].sort((a, b) => b[1] - a[1]).slice(0, 6).forEach(([a]) => targets.add(a));
}
const rows = [];
for (const w of targets) {
  const ev = [];
  for (const [token, sym] of [[MAINNET.b3tr, 'B3TR'], [MAINNET.vot3, 'VOT3']]) {
    for (const l of await all({ address: token, topic0: T, topic2: pad(w) })) ev.push({ sym, d: units(l.data), b: l.meta.blockNumber, ts: l.meta.blockTimestamp });
    for (const l of await all({ address: token, topic0: T, topic1: pad(w) })) ev.push({ sym, d: -units(l.data), b: l.meta.blockNumber, ts: l.meta.blockTimestamp });
  }
  ev.sort((x, y) => x.b - y.b || y.d - x.d);
  const bal = { B3TR: 0, VOT3: 0 };
  const peak = { B3TR: [0, null], VOT3: [0, null], both: [0, null] };
  for (const e of ev) {
    bal[e.sym] += e.d;
    if (bal[e.sym] > peak[e.sym][0]) peak[e.sym] = [bal[e.sym], iso(e.ts)];
    const both = bal.B3TR + bal.VOT3;
    if (both > peak.both[0]) peak.both = [both, iso(e.ts)];
  }
  // Month-end snapshots of the combined balance for the last 12 months.
  const snaps = {};
  { const b = { B3TR: 0, VOT3: 0 }; for (const e of ev) { b[e.sym] += e.d; snaps[iso(e.ts).slice(0, 7)] = Math.round(b.B3TR + b.VOT3); } }
  rows.push({ wallet: w, isTopSeller: top.includes(w), transfers: ev.length, now: { B3TR: Math.round(bal.B3TR), VOT3: Math.round(bal.VOT3) }, peakB3TR: [Math.round(peak.B3TR[0]), peak.B3TR[1]], peakVOT3: [Math.round(peak.VOT3[0]), peak.VOT3[1]], peakCombined: [Math.round(peak.both[0]), peak.both[1]], monthEnd: snaps });
}
say(`replayed ${rows.length} wallets; largest peak combined holding: ${Math.max(...rows.map((r) => r.peakCombined[0])).toLocaleString('en-US')}`);
await writeFile('investigate/out.json', JSON.stringify({ rows }));
say('done');
