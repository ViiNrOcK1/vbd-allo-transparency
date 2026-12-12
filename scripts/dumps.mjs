// Who sold B3TR in the last N hours (Vinny, 2026-12-10: B3TR fell ~40% in a
// day after the VeChain Foundation's statement; the chat blames the
// Foundation — check it on-chain instead of guessing).
//
//   workflow input investigate=dumps[:hours]   (default 48)
//
// Every B3TR Transfer in the window. A transfer counts as a sale when it goes
// into a liquidity pool that holds B3TR (token0/token1 = B3TR). The seller is
// the transaction's origin (routers and aggregators sit in between). Sellers
// are labelled when they are a tracker team wallet, the DAO treasury, or a
// contract; names come from .vet. Public log: counts, totals, hours and
// labels only. Addresses: investigate/out.json (encrypted by the workflow).
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { decodeFunctionResult, encodeFunctionData, parseAbi, toEventSelector } from 'viem';
import { MAINNET } from '../src/abi.mjs';

const say = (...a) => console.log('[dumps]', ...a);
const NODE = 'https://mainnet.vechain.org';
const HOURS = Number(String(process.env.APP ?? '').split(':')[1] || 48);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function req(p, b) {
  for (let i = 0; ; i++) {
    const r = await fetch(NODE + p, b ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) } : undefined).catch(() => null);
    if (r?.ok) return r.json();
    if (i >= 6) throw new Error(`HTTP ${r?.status} ${p}`);
    await sleep(1500 * (i + 1));
  }
}
const ABI = parseAbi([
  'function token0() view returns (address)',
  'function token1() view returns (address)',
  'function getNames(address[] addresses) view returns (string[] names)',
]);
async function call(to, fn, args = []) {
  const [r] = await req('/accounts/*', { clauses: [{ to, value: '0x0', data: encodeFunctionData({ abi: ABI, functionName: fn, args }) }] });
  if (r.reverted || !r.data || r.data === '0x') return null;
  try { return decodeFunctionResult({ abi: ABI, functionName: fn, data: r.data }); } catch { return null; }
}
const T_TRANSFER = toEventSelector('Transfer(address,address,uint256)');
const RESOLVE_UTILS = '0xA11413086e163e41901bb81fdc5617c975Fa5a1A';
const TREASURY = MAINNET.treasury.toLowerCase();
const B3TR = MAINNET.b3tr.toLowerCase();
const addrOf = (t) => ('0x' + t.slice(26)).toLowerCase();
const b3 = (w) => Number(w / 10n ** 15n) / 1000;

const best = await req('/blocks/best');
const from = best.number - Math.ceil((HOURS * 3600) / 10);
const logs = [];
for (let start = from; start <= best.number; ) {
  const end = Math.min(best.number, start + 2000);
  for (let offset = 0; ; offset += 1000) {
    const page = await req('/logs/event', { range: { unit: 'block', from: start, to: end }, options: { offset, limit: 1000 }, criteriaSet: [{ address: MAINNET.b3tr, topic0: T_TRANSFER }], order: 'asc' });
    logs.push(...page);
    if (page.length < 1000) break;
  }
  start = end + 1;
}
say(`${logs.length} B3TR transfers in the last ${HOURS}h (blocks ${from}..${best.number})`);

// Which receivers are B3TR pools: check the biggest receivers by volume.
const inflow = new Map();
for (const l of logs) { const to = addrOf(l.topics[2]); inflow.set(to, (inflow.get(to) ?? 0n) + BigInt(l.data)); }
const topRecv = [...inflow].sort((a, b) => (b[1] > a[1] ? 1 : -1)).slice(0, 150).map(([a]) => a);
const pools = new Set();
for (const a of topRecv) {
  const [t0, t1] = [await call(a, 'token0'), await call(a, 'token1')];
  if (t0 && t1 && [String(t0).toLowerCase(), String(t1).toLowerCase()].includes(B3TR)) pools.add(a);
}
say(`${pools.size} B3TR liquidity pools among the top receivers`);

let summary = {};
try { summary = JSON.parse(await readFile('site/data/summary.json', 'utf8')); } catch {}
const teamOf = new Map();
for (const a of summary.apps ?? []) for (const w of a.teamWallets ?? []) teamOf.set(w.toLowerCase(), a.name.trim());

const sellers = new Map();
const hourly = new Map();
let sold = 0n;
for (const l of logs) {
  const to = addrOf(l.topics[2]);
  if (!pools.has(to)) continue;
  const from_ = addrOf(l.topics[1]);
  if (pools.has(from_)) continue; // pool-to-pool hops inside one swap
  const v = BigInt(l.data);
  const who = (l.meta.txOrigin ?? from_).toLowerCase();
  sold += v;
  const s = sellers.get(who) ?? { b3tr: 0n, n: 0, first: l.meta.blockTimestamp, last: 0, tx: l.meta.txID };
  s.b3tr += v; s.n++; s.last = l.meta.blockTimestamp;
  sellers.set(who, s);
  const h = new Date(l.meta.blockTimestamp * 1000).toISOString().slice(0, 13);
  hourly.set(h, (hourly.get(h) ?? 0n) + v);
}
// Every app team wallet that sold in the window, not just the top 25.
const byApp = new Map();
for (const [w, s] of sellers) {
  const app = w === TREASURY ? 'DAO treasury' : teamOf.get(w);
  if (!app) continue;
  const g = byApp.get(app) ?? { b3tr: 0n, swaps: 0, wallets: new Set(), first: s.first, last: s.last };
  g.b3tr += s.b3tr; g.swaps += s.n; g.wallets.add(w); g.first = Math.min(g.first, s.first); g.last = Math.max(g.last, s.last);
  byApp.set(app, g);
}
const appSales = [...byApp].sort((a, b) => (b[1].b3tr > a[1].b3tr ? 1 : -1)).map(([app, g]) => ({ app, b3tr: Math.round(b3(g.b3tr)), swaps: g.swaps, wallets: [...g.wallets], first: g.first, last: g.last }));
say(`app team wallets that sold: ${appSales.length}`);
for (const x of appSales) say(`  APP ${x.app}: ${x.b3tr.toLocaleString('en-US')} B3TR in ${x.swaps} swaps from ${x.wallets.length} wallet(s), ${new Date(x.first * 1000).toISOString().slice(5, 16)}→${new Date(x.last * 1000).toISOString().slice(5, 16)} UTC`);
const top = [...sellers].sort((a, b) => (b[1].b3tr > a[1].b3tr ? 1 : -1)).slice(0, 40);
const names = (await call(RESOLVE_UTILS, 'getNames', [top.map(([a]) => a)])) ?? [];
const label = (a, i) => (a === TREASURY ? 'DAO treasury' : teamOf.has(a) ? `team wallet: ${teamOf.get(a)}` : names[i] ? `.vet ${String(names[i]).replace(/^[^.]*\./, '*.')}` : 'unnamed');
say(`sold into pools: ${Math.round(b3(sold)).toLocaleString('en-US')} B3TR by ${sellers.size} wallets`);
say(`by hour (UTC): ${JSON.stringify([...hourly].map(([h, v]) => [h.slice(5) + 'h', Math.round(b3(v))]))}`);
const topShare = top.slice(0, 10).reduce((t, [, s]) => t + s.b3tr, 0n);
say(`top 10 sellers: ${Math.round(Number((topShare * 1000n) / (sold || 1n)) / 10)}% of the volume`);
top.forEach(([a, s], i) => say(`  #${i + 1} ${Math.round(b3(s.b3tr)).toLocaleString('en-US')} B3TR in ${s.n} swaps, ${new Date(s.first * 1000).toISOString().slice(5, 16)}→${new Date(s.last * 1000).toISOString().slice(11, 16)} | ${label(a, i)}`));
// Where the biggest sellers' B3TR came from: two hops back over B3TR and VOT3
// transfers, all time. Known VeBetterDAO contracts are labelled by name, so a
// link to the treasury, the B3TR multisig, the timelock or emissions shows.
const KNOWN = new Map(Object.entries(MAINNET).map(([k, v]) => [v.toLowerCase(), k]));
KNOWN.set('0x0000000000000000000000000000000000000000', 'mint (B3TR converted to VOT3)');
const pad = (a) => '0x' + '0'.repeat(24) + a.slice(2);
async function sources(w) {
  const by = new Map();
  for (const token of [MAINNET.b3tr, MAINNET.vot3]) {
    for (let offset = 0; offset < 5000; offset += 1000) {
      const page = await req('/logs/event', { range: { unit: 'block', from: 0, to: best.number }, options: { offset, limit: 1000 }, criteriaSet: [{ address: token, topic0: T_TRANSFER, topic2: pad(w) }], order: 'asc' });
      for (const l of page) {
        const f = addrOf(l.topics[1]);
        const k = `${token === MAINNET.b3tr ? 'B3TR' : 'VOT3'}|${f}`;
        const g = by.get(k) ?? { amt: 0n, n: 0, first: l.meta.blockTimestamp, last: 0 };
        g.amt += BigInt(l.data); g.n++; g.last = l.meta.blockTimestamp;
        by.set(k, g);
      }
      if (page.length < 1000) break;
    }
  }
  return [...by].sort((x, y) => (y[1].amt > x[1].amt ? 1 : -1)).slice(0, 6).map(([k, g]) => { const [tok, f] = k.split('|'); return { token: tok, from: f, known: KNOWN.get(f) ?? null, b3tr: Math.round(b3(g.amt)), transfers: g.n, first: new Date(g.first * 1000).toISOString().slice(0, 10), last: new Date(g.last * 1000).toISOString().slice(0, 10) }; });
}
const traces = [];
for (const [w, s] of top.slice(0, 6)) {
  const acc = await req(`/accounts/${w}`);
  const hop1 = await sources(w);
  const hop2 = [];
  for (const h of hop1.filter((x) => !x.known && x.from !== w).slice(0, 2)) {
    const a2 = await req(`/accounts/${h.from}`);
    hop2.push({ via: h.from, hasCode: a2.hasCode, vet: Math.round(Number(BigInt(a2.balance) / 10n ** 18n)), sources: await sources(h.from) });
  }
  traces.push({ wallet: w, sold: Math.round(b3(s.b3tr)), hasCode: acc.hasCode, vet: Math.round(Number(BigInt(acc.balance) / 10n ** 18n)), hop1, hop2 });
  const known = [...hop1, ...hop2.flatMap((h) => h.sources)].filter((x) => x.known).map((x) => x.known);
  say(`trace seller #${traces.length}: VET held ${traces.at(-1).vet.toLocaleString('en-US')}; known VeBetterDAO sources within 2 hops: ${[...new Set(known)].join(', ') || 'none'}; unknown wallets in its top sources: ${hop1.filter((x) => !x.known).length}`);
}
await mkdir('investigate', { recursive: true });
await writeFile('investigate/out.json', JSON.stringify({ hours: HOURS, pools: [...pools], traces, appSales, allSellers: [...sellers].map(([a, s]) => ({ wallet: a, b3tr: Math.round(b3(s.b3tr)), swaps: s.n, first: s.first, last: s.last, tx: s.tx })), top: top.map(([a, s], i) => ({ wallet: a, name: names[i] || null, label: label(a, i), b3tr: Math.round(b3(s.b3tr)), swaps: s.n, first: s.first, last: s.last })) }));
say('done');
