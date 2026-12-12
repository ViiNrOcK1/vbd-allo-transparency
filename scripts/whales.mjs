// Deep profile of the wallets that sold the most B3TR (Vinny, 2026-12-12:
// "dig deeper, take more hops, anything at all").
//
//   workflow input investigate=whales[:hours]   (sell window, default 120)
//
// For each top seller:
//   - who they are: balances, age, .vet name, Stargate nodes, tx counts
//   - where their B3TR came from, all time: app rewards, voter rewards,
//     DEX buys, exchanges, VOT3 unstakes, other wallets
//   - when they sold: before / after the Foundation statement (Dec 10
//     15:51 UTC), hour by hour; did they unstake VOT3 or pull liquidity
//     in the days before (pre-positioning)
//   - where the proceeds went: VET / wrapped VET out after the first sale,
//     followed forward up to 4 hops until an exchange / hub
//   - governance: their votes on the B3TR governor
//   - 5 hops back over VET, B3TR, VOT3 (exchanges and contracts are not
//     walked through), and which sellers share a funder, a destination or
//     a gas payer (same owner, likely)
// Public log: counts only. Addresses: investigate/out.json (encrypted).
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { decodeFunctionResult, encodeFunctionData, parseAbi, toEventSelector } from 'viem';
import { MAINNET } from '../src/abi.mjs';
import { mapLimit } from '../src/thor.mjs';

const say = (...a) => console.log('[whales]', ...a);
const NODE = 'https://mainnet.vechain.org';
const HOURS = Number(String(process.env.APP ?? '').split(':')[1] || 120);
const TOP_N = 30;
const NODE_CAP = 1400;
const STATEMENT = Date.parse('2026-12-10T15:51:00Z') / 1000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let calls = 0;
async function req(p, b) {
  for (let i = 0; ; i++) {
    calls++;
    const r = await fetch(NODE + p, b ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) } : undefined).catch(() => null);
    if (r?.ok) return r.json();
    if (r && r.status >= 400 && r.status < 429) throw new Error(`HTTP ${r.status} ${p}`);
    if (i >= 6) throw new Error(`HTTP ${r?.status} ${p}`);
    await sleep(1500 * (i + 1));
  }
}
const safe = async (label, fn, dflt) => { try { return await fn(); } catch (e) { say(`WARN ${label}: ${e.message}`); return dflt; } };
const lc = (a) => String(a).toLowerCase();
const addrOf = (t) => ('0x' + t.slice(26)).toLowerCase();
const pad = (a) => '0x' + '0'.repeat(24) + lc(a).slice(2);
const ZERO = '0x0000000000000000000000000000000000000000';
const units = (w) => Number(BigInt(w) / 10n ** 15n) / 1000;
const day = (ts) => new Date(ts * 1000).toISOString().slice(0, 10);
const iso = (ts) => new Date(ts * 1000).toISOString().slice(0, 16);
const T_TRANSFER = toEventSelector('Transfer(address,address,uint256)');
const T_BURN = toEventSelector('Burn(address,uint256,uint256,address)');
const B3TR = lc(MAINNET.b3tr), VOT3 = lc(MAINNET.vot3);
const STARGATE = '0x1856c533ac2d94340aaa8544d35a5c1d4a21dee7';
const RESOLVE_UTILS = '0xA11413086e163e41901bb81fdc5617c975Fa5a1A';
const KNOWN = new Map(Object.entries(MAINNET).map(([k, v]) => [lc(v), k]));
KNOWN.set(STARGATE, 'stargateNFT');
KNOWN.set('0xf89d7b9c864f589bbf53a82105107622b35eaa40', 'Bybit hot wallet (vechainstats label)');
KNOWN.set('0x44bc93a8d3cefa5a6721723a2f8d2e4f7d480ba0', 'Binance 1 (vechainstats label)');

const ABI = parseAbi([
  'function token0() view returns (address)',
  'function token1() view returns (address)',
  'function symbol() view returns (string)',
  'function balanceOf(address) view returns (uint256)',
  'function getNames(address[] addresses) view returns (string[] names)',
]);
async function call(to, fn, args = []) {
  const [r] = await req('/accounts/*', { clauses: [{ to, value: '0x0', data: encodeFunctionData({ abi: ABI, functionName: fn, args }) }] });
  if (!r || r.reverted || !r.data || r.data === '0x') return null;
  try { return decodeFunctionResult({ abi: ABI, functionName: fn, data: r.data }); } catch { return null; }
}
const best = await req('/blocks/best');
const BEST = best.number;
async function events(criteriaSet, cap = 10000, range = { from: 0, to: BEST }) {
  const out = [];
  for (let offset = 0; offset < cap; offset += 1000) {
    const page = await req('/logs/event', { range: { unit: 'block', ...range }, options: { offset, limit: 1000 }, criteriaSet, order: 'asc' });
    out.push(...page);
    if (page.length < 1000) return { logs: out, truncated: false };
  }
  return { logs: out, truncated: true };
}
async function vetTransfers(criteria, cap = 10000, range = { from: 0, to: BEST }) {
  const out = [];
  for (let offset = 0; offset < cap; offset += 1000) {
    const page = await req('/logs/transfer', { range: { unit: 'block', ...range }, options: { offset, limit: 1000 }, criteriaSet: [criteria], order: 'asc' });
    out.push(...page);
    if (page.length < 1000) return { logs: out, truncated: false };
  }
  return { logs: out, truncated: true };
}

// ---------- sellers + pools (reuse dumps) ----------
execFileSync('node', ['scripts/dumps.mjs'], { stdio: 'inherit', env: { ...process.env, APP: `dumps:${HOURS}` } });
const D = JSON.parse(await readFile('investigate/out.json', 'utf8'));
const POOLS = new Set((D.pools ?? []).map(lc));
const sellers = (D.allSellers ?? []).sort((a, b) => b.b3tr - a.b3tr);
const SELLER = new Map(sellers.map((s) => [s.wallet, s]));
const TOP = sellers.slice(0, TOP_N);
// The other side of every pool: VVET, BVET, VTHO… (proceeds arrive in these).
const TOKENS = new Map([[B3TR, 'B3TR'], [VOT3, 'VOT3']]);
for (const p of POOLS) for (const fn of ['token0', 'token1']) {
  const t = await safe('pool token', () => call(p, fn), null);
  if (t && !TOKENS.has(lc(t))) TOKENS.set(lc(t), (await safe('sym', () => call(t, 'symbol'), null)) ?? lc(t).slice(0, 8));
}
for (const p of POOLS) KNOWN.set(p, `B3TR pool`);
say(`${sellers.length} sellers in ${HOURS}h; profiling top ${TOP.length}; tokens tracked: ${[...TOKENS.values()].join(', ')}`);

// ---------- memoised facts / flows ----------
const factsMemo = new Map();
function factsOf(a) {
  a = lc(a);
  if (!factsMemo.has(a)) factsMemo.set(a, (async () => {
    const acc = await req(`/accounts/${a}`);
    const outN = await req('/logs/transfer', { range: { unit: 'block', from: 0, to: BEST }, options: { offset: 0, limit: 1000 }, criteriaSet: [{ sender: a }], order: 'desc' }).then((r) => r.length).catch(() => 0);
    const b3Out = await req('/logs/event', { range: { unit: 'block', from: 0, to: BEST }, options: { offset: 0, limit: 1000 }, criteriaSet: [{ address: MAINNET.b3tr, topic0: T_TRANSFER, topic1: pad(a) }], order: 'desc' }).then((r) => r.length).catch(() => 0);
    const first = await req('/logs/transfer', { range: { unit: 'block', from: 0, to: BEST }, options: { offset: 0, limit: 1 }, criteriaSet: [{ recipient: a }], order: 'asc' }).then((r) => r[0]).catch(() => null);
    return {
      vet: Math.round(units(acc.balance)), vtho: Math.round(units(acc.energy)), hasCode: !!acc.hasCode,
      vetOutTx: outN, b3trOutTx: b3Out, hub: !!acc.hasCode || outN >= 1000 || b3Out >= 1000 || KNOWN.has(a),
      firstSeen: first ? day(first.meta.blockTimestamp) : null,
      firstFunder: first ? { from: lc(first.sender), date: day(first.meta.blockTimestamp), vet: Math.round(units(first.amount)) } : null,
    };
  })());
  return factsMemo.get(a);
}
// Raw transfers in one direction across VET + every tracked token.
const flowMemo = new Map();
function flows(a, dir, cap = 5000) {
  a = lc(a);
  const key = `${a}|${dir}`;
  if (!flowMemo.has(key)) flowMemo.set(key, (async () => {
    const rows = [];
    const v = await vetTransfers(dir === 'in' ? { recipient: a } : { sender: a }, cap);
    for (const l of v.logs) rows.push({ token: 'VET', cp: lc(dir === 'in' ? l.sender : l.recipient), amt: units(l.amount), ts: l.meta.blockTimestamp, tx: l.meta.txID });
    for (const [t, sym] of TOKENS) {
      const e = await events([{ address: t, topic0: T_TRANSFER, [dir === 'in' ? 'topic2' : 'topic1']: pad(a) }], cap);
      for (const l of e.logs) rows.push({ token: sym, cp: addrOf(l.topics[dir === 'in' ? 1 : 2]), amt: units(l.data), ts: l.meta.blockTimestamp, tx: l.meta.txID, origin: lc(l.meta.txOrigin) });
    }
    return rows;
  })());
  return flowMemo.get(key);
}
const PRICE = { VET: 0.004, VVET: 0.004, BVET: 0.004, WVET: 0.004, B3TR: 0.002, VOT3: 0.002, VTHO: 0.0003 };
const usd = (g) => g.amt * (PRICE[g.token] ?? 0.002);
function aggregate(rows) {
  const by = new Map();
  for (const r of rows) {
    const k = `${r.token}|${r.cp}`;
    const g = by.get(k) ?? { token: r.token, cp: r.cp, amt: 0, n: 0, first: r.ts, last: r.ts };
    g.amt += r.amt; g.n++; g.first = Math.min(g.first, r.ts); g.last = Math.max(g.last, r.ts);
    by.set(k, g);
  }
  return [...by.values()].sort((a, b) => usd(b) - usd(a));
}
const fmt = (g) => ({ token: g.token, cp: g.cp, known: KNOWN.get(g.cp) ?? null, amt: Math.round(g.amt), n: g.n, first: day(g.first), last: day(g.last) });

// LP removals on every B3TR pool in the last 21 days (who pulled liquidity).
const BURNS = [];
for (const p of POOLS) {
  const e = await safe('burns', () => events([{ address: p, topic0: T_BURN }], 5000, { from: BEST - Math.ceil(21 * 86400 / 10), to: BEST }), { logs: [] });
  for (const l of e.logs) BURNS.push({ pool: p, who: lc(l.meta.txOrigin), at: iso(l.meta.blockTimestamp), ts: l.meta.blockTimestamp, a0: Math.round(units('0x' + l.data.slice(2, 66))), a1: Math.round(units('0x' + l.data.slice(66, 130))) });
}
say(`LP removals on B3TR pools, last 21 days: ${BURNS.length}`);

// ---------- 1. per-seller profile ----------
const profiles = [];
await mapLimit(TOP, 4, async (s, rank) => {
  const w = s.wallet;
  const f = await safe('facts', () => factsOf(w), {});
  const inRows = await safe('in', () => flows(w, 'in', 10000), []);
  const outRows = await safe('out', () => flows(w, 'out', 10000), []);
  // B3TR income by kind (B3TR in + VOT3 minted to it).
  const kind = (r) => {
    if (r.cp === ZERO) return r.token === 'VOT3' ? 'VOT3 staked (B3TR→VOT3)' : 'mint';
    if (r.cp === lc(MAINNET.x2EarnRewardsPool)) return 'app rewards (X2Earn)';
    if (r.cp === lc(MAINNET.voterRewards)) return 'voter rewards';
    if (r.cp === lc(MAINNET.vot3)) return 'VOT3 unstaked (VOT3→B3TR)';
    if (r.cp === lc(MAINNET.treasury)) return 'DAO treasury';
    if (r.cp === lc(MAINNET.grantsManager)) return 'grants';
    if (POOLS.has(r.cp)) return 'bought on DEX (from pool)';
    if (KNOWN.has(r.cp)) return `contract: ${KNOWN.get(r.cp)}`;
    return 'other wallet / router / exchange';
  };
  const income = {};
  for (const r of inRows.filter((x) => x.token === 'B3TR')) income[kind(r)] = Math.round((income[kind(r)] ?? 0) + r.amt);
  // Sales in the window: B3TR out of the wallet to a pool or a contract.
  const windowStart = s.first - 6 * 3600;
  const sells = outRows.filter((r) => r.token === 'B3TR' && r.ts >= windowStart);
  const hourly = {};
  for (const r of sells) { const h = iso(r.ts).slice(5, 13) + 'h'; hourly[h] = Math.round((hourly[h] ?? 0) + r.amt); }
  const before = sells.filter((r) => r.ts < STATEMENT).reduce((t, r) => t + r.amt, 0);
  // Pre-positioning: VOT3 → B3TR unstakes and LP removals in the 14 days before the first sale.
  const pre = s.first - 14 * 86400;
  const unstakes = inRows.filter((r) => r.token === 'B3TR' && r.cp === VOT3 && r.ts >= pre).map((r) => ({ at: iso(r.ts), b3tr: Math.round(r.amt) }));
  const lpOut = BURNS.filter((b) => b.who === w);
  // Proceeds: everything that left the wallet after the first sale (not B3TR into pools).
  const after = outRows.filter((r) => r.ts >= s.first && !(r.token === 'B3TR' && POOLS.has(r.cp)));
  const proceeds = aggregate(after).slice(0, 12).map(fmt);
  // Governance footprint on the B3TR governor (topic1 = voter on most events).
  const gov = await safe('gov', () => events([{ address: MAINNET.b3trGovernor, topic1: pad(w) }], 2000), { logs: [] });
  const govEvents = {};
  for (const l of gov.logs) govEvents[l.topics[0].slice(0, 10)] = (govEvents[l.topics[0].slice(0, 10)] ?? 0) + 1;
  const lastVotes = gov.logs.slice(-6).map((l) => ({ at: iso(l.meta.blockTimestamp), topic: l.topics[0].slice(0, 10), proposal: l.data.slice(0, 66), support: parseInt(l.data.slice(66, 130) || '0', 16) }));
  const nodes = await safe('nodes', () => call(STARGATE, 'balanceOf', [w]), null);
  const b3 = await safe('b3', () => call(MAINNET.b3tr, 'balanceOf', [w]), null);
  const v3 = await safe('v3', () => call(MAINNET.vot3, 'balanceOf', [w]), null);
  profiles.push({
    rank: rank + 1, wallet: w, firstSaleTs: s.first, sold: s.b3tr, swaps: s.swaps, firstSale: iso(s.first), lastSale: iso(s.last), saleTx: s.tx,
    soldBeforeStatement: Math.round(before), hourly, ...f,
    b3trNow: b3 != null ? Math.round(units(b3)) : null, vot3Now: v3 != null ? Math.round(units(v3)) : null, stargateNodes: nodes != null ? Number(nodes) : null,
    b3trIncome: income, unstakesBefore: unstakes, lpRemovals: lpOut,
    topSources: aggregate(inRows).slice(0, 15).map(fmt), topDestinations: aggregate(outRows).slice(0, 12).map(fmt), proceeds,
    governance: { events: govEvents, total: gov.logs.length, last: lastVotes },
    txCounts: { in: inRows.length, out: outRows.length },
  });
  say(`profiled #${rank + 1}: ${inRows.length} in / ${outRows.length} out transfers, ${unstakes.length} unstakes and ${lpOut.length} LP removals in the 14 days before, ${gov.logs.length} governor events`);
});
profiles.sort((a, b) => a.rank - b.rank);

// ---------- 2. follow the proceeds forward (to an exchange or hub) ----------
const proceedsTrails = [];
await mapLimit(profiles, 4, async (p) => {
  const trail = [];
  let frontier = p.proceeds.filter((g) => g.cp !== p.wallet && !POOLS.has(g.cp) && g.cp !== ZERO).slice(0, 4).map((g) => ({ at: g.cp, path: [{ to: g.cp, token: g.token, amt: g.amt, last: g.last, known: g.known }] }));
  for (let hop = 1; hop <= 4 && frontier.length; hop++) {
    const next = [];
    for (const n of frontier) {
      const f = await safe('facts', () => factsOf(n.at), null);
      if (!f || f.hub) { trail.push({ end: n.at, hub: true, known: KNOWN.get(n.at) ?? null, endVet: f?.vet ?? null, path: n.path }); continue; }
      const outs = aggregate((await safe('out', () => flows(n.at, 'out', 3000), [])).filter((r) => r.ts >= p.firstSaleTs - 86400 || r.ts >= STATEMENT - 3 * 86400)).slice(0, 2);
      if (!outs.length) { trail.push({ end: n.at, hub: false, holding: true, endVet: f.vet, path: n.path }); continue; }
      for (const g of outs) next.push({ at: g.cp, path: [...n.path, { to: g.cp, token: g.token, amt: Math.round(g.amt), last: day(g.last), known: KNOWN.get(g.cp) ?? null }] });
    }
    frontier = next.slice(0, 6);
  }
  for (const n of frontier) trail.push({ end: n.at, hub: null, path: n.path });
  proceedsTrails.push({ seller: p.wallet, rank: p.rank, trail });
});

// ---------- 3. five hops back ----------
const BWD = new Map(); // addr -> { seller roots: Set, path }
const roots = new Map();
for (const p of profiles) { BWD.set(p.wallet, { path: [] }); roots.set(p.wallet, new Set([p.wallet])); }
let frontier = profiles.map((p) => p.wallet);
const BRANCH = [0, 8, 5, 3, 2, 2];
for (let hop = 1; hop <= 5 && BWD.size < NODE_CAP; hop++) {
  const next = [];
  await mapLimit(frontier, 6, async (a) => {
    if (BWD.size >= NODE_CAP) return;
    const f = await safe('facts', () => factsOf(a), null);
    if (!f || (f.hub && hop > 1)) return;
    const rows = await safe('in', () => flows(a, 'in', 5000), []);
    const picks = aggregate(rows.filter((r) => r.cp !== ZERO && !KNOWN.has(r.cp))).slice(0, BRANCH[hop]);
    if (f.firstFunder && !picks.some((g) => g.cp === f.firstFunder.from)) picks.push({ cp: f.firstFunder.from, token: 'VET', amt: f.firstFunder.vet, first: 0, last: 0, ff: true });
    for (const g of picks) {
      const r = roots.get(g.cp) ?? new Set();
      for (const x of roots.get(a)) r.add(x);
      roots.set(g.cp, r);
      if (BWD.has(g.cp)) continue;
      BWD.set(g.cp, { path: [{ from: g.cp, to: a, token: g.token, amt: Math.round(g.amt), first: g.first ? day(g.first) : null, last: g.last ? day(g.last) : null, firstFunder: !!g.ff }, ...BWD.get(a).path] });
      next.push(g.cp);
    }
  });
  frontier = next;
  say(`back hop ${hop}: +${next.length} (total ${BWD.size})`);
}

// ---------- 4. clusters: sellers that share a non-hub wallet ----------
const parent = new Map(profiles.map((p) => [p.wallet, p.wallet]));
const find = (x) => (parent.get(x) === x ? x : (parent.set(x, find(parent.get(x))), parent.get(x)));
const shared = [];
const link = async (node, set, why) => {
  const list = [...set];
  if (list.length < 2) return;
  const f = await safe('facts', () => factsOf(node), null);
  if (f?.hub) return; // an exchange or router links everyone; ignore
  shared.push({ via: node, why, sellers: list });
  for (const x of list.slice(1)) parent.set(find(x), find(list[0]));
};
for (const [node, set] of roots) if (set.size > 1) await link(node, set, 'common source (within 5 hops back)');
// Shared proceeds destinations and shared counterparties (either direction, one hop).
const touch = new Map();
for (const p of profiles) for (const g of [...p.topSources, ...p.topDestinations, ...p.proceeds]) {
  if (KNOWN.has(g.cp) || g.cp === ZERO) continue;
  const s = touch.get(g.cp) ?? new Set(); s.add(p.wallet); touch.set(g.cp, s);
}
for (const [node, set] of touch) if (set.size > 1) await link(node, set, 'direct counterparty of several sellers');
// Sellers that sent to each other.
for (const p of profiles) for (const g of [...p.topSources, ...p.topDestinations]) if (SELLER.has(g.cp) && g.cp !== p.wallet && parent.has(g.cp)) { shared.push({ via: 'direct', why: `${g.token} ${g.amt} between sellers`, sellers: [p.wallet, g.cp] }); parent.set(find(g.cp), find(p.wallet)); }
const clusters = new Map();
for (const p of profiles) { const r = find(p.wallet); if (!clusters.has(r)) clusters.set(r, []); clusters.get(r).push(p.wallet); }
const clusterList = [...clusters.values()].filter((c) => c.length > 1).map((c) => ({ wallets: c, sold: c.reduce((t, w) => t + (SELLER.get(w)?.b3tr ?? 0), 0) })).sort((a, b) => b.sold - a.sold);
say(`clusters of 2+ top sellers: ${clusterList.length}; largest: ${clusterList[0]?.wallets.length ?? 0} wallets, ${(clusterList[0]?.sold ?? 0).toLocaleString('en-US')} B3TR`);

// ---------- 5. hubs touched (exchanges / routers) with volume ----------
const hubs = new Map();
for (const p of profiles) for (const g of [...p.topSources, ...p.topDestinations, ...p.proceeds]) {
  const f = factsMemo.has(g.cp) ? await factsMemo.get(g.cp) : null;
  if (!f?.hub || POOLS.has(g.cp)) continue;
  const h = hubs.get(g.cp) ?? { hub: g.cp, known: KNOWN.get(g.cp) ?? null, vet: f.vet, sellers: new Set(), usd: 0 };
  h.sellers.add(p.wallet); h.usd += usd(g); hubs.set(g.cp, h);
}
const hubList = [...hubs.values()].map((h) => ({ ...h, sellers: [...h.sellers], usd: Math.round(h.usd) })).sort((a, b) => b.sellers.length - a.sellers.length || b.usd - a.usd).slice(0, 40);

// ---------- names ----------
const everyone = [...new Set([...profiles.map((p) => p.wallet), ...BWD.keys(), ...shared.map((s) => s.via).filter((x) => x.startsWith('0x')), ...hubList.map((h) => h.hub)])];
const names = {};
for (let i = 0; i < everyone.length; i += 100) {
  const chunk = everyone.slice(i, i + 100);
  const r = (await safe('names', () => call(RESOLVE_UTILS, 'getNames', [chunk]), [])) ?? [];
  chunk.forEach((a, j) => { if (r[j]) names[a] = r[j]; });
}
const backward = [...BWD].filter(([a]) => !SELLER.has(a) || roots.get(a)?.size > 1).map(([a, v]) => ({ wallet: a, name: names[a] ?? null, reaches: [...(roots.get(a) ?? [])], alsoSeller: SELLER.get(a)?.b3tr ?? 0, path: v.path })).sort((a, b) => b.reaches.length - a.reaches.length).slice(0, 400);

await mkdir('investigate', { recursive: true });
await writeFile('investigate/out.json', JSON.stringify({ generated: new Date().toISOString(), hours: HOURS, statement: iso(STATEMENT), totals: { sold: sellers.reduce((t, s) => t + s.b3tr, 0), sellers: sellers.length }, profiles, proceedsTrails, clusters: clusterList, shared: shared.slice(0, 300), hubs: hubList, backward, names, allSellers: sellers, burns: BURNS }));
say(`done: ${profiles.length} profiles, ${BWD.size} wallets back, ${shared.length} shared links, ${calls} node calls`);
