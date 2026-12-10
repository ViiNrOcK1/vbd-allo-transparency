// Every app, the VeLottery check (Vinny, 2026-12-10: "do the same for every
// app"): which of the wallets an app paid as "rewards" in the last 90 days
// are really its own team, or its endorsers, rather than users?
//
//   workflow input investigate=auditpayouts
//
// Runs after the index, on its caches (cache/payouts.json: 100 days of
// RewardDistributed rows; site/data/summary.json). For each app, the
// receivers that got a large share are checked against:
//   role      the receiver is the app's admin, a reward distributor, a
//             moderator or a creator (X2EarnApps), or paid itself
//   owner     the receiver is a contract whose owner() is one of the app's
//             wallets (team) or one of its endorsers (endorser vault)
//   tag       the reward's proof description is one users almost never get
//             (or none), compared with a sample of the app's own rewards
//   equal     paid the same amount every time, inside multi-reward txs
//   money     B3TR, VOT3 or VTHO moved between it and the app's wallets
// Public log: counts only. Evidence with addresses: investigate/out.json.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { decodeAbiParameters, decodeFunctionResult, encodeFunctionData, parseAbi, toEventSelector } from 'viem';
import { MAINNET } from '../src/abi.mjs';

const say = (...a) => console.log('[audit]', ...a);
const NODE = 'https://mainnet.vechain.org';
const DAY = 86400;
const WINDOW = 90;
const MIN_SHARE = 1.5; // % of the app's 90-day user payouts
const MIN_B3TR = 2000;
const MAX_PER_APP = 15;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function req(p, b) {
  for (let i = 0; ; i++) {
    const r = await fetch(NODE + p, b ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) } : undefined).catch(() => null);
    if (r?.ok) return r.json();
    if (i >= 6) throw new Error(`HTTP ${r?.status} ${p}`);
    await sleep(1500 * (i + 1));
  }
}
async function mapLimit(list, n, fn) {
  const out = new Array(list.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, list.length) }, async () => {
    while (next < list.length) { const i = next++; out[i] = await fn(list[i], i); }
  }));
  return out;
}
const ABI = parseAbi([
  'function appAdmin(bytes32) view returns (address)',
  'function rewardDistributors(bytes32) view returns (address[])',
  'function appModerators(bytes32) view returns (address[])',
  'function appCreators(bytes32) view returns (address[])',
  'function owner() view returns (address)',
  'function ownerOf(uint256) view returns (address)',
  'function getNames(address[] addresses) view returns (string[] names)',
]);
async function call(to, fn, args = []) {
  const [r] = await req('/accounts/*', { clauses: [{ to, value: '0x0', data: encodeFunctionData({ abi: ABI, functionName: fn, args }) }] });
  if (r.reverted || !r.data || r.data === '0x') return null;
  try { return decodeFunctionResult({ abi: ABI, functionName: fn, data: r.data }); } catch { return null; }
}
async function logs(criteriaSet, from, to, { max = Infinity, order = 'asc' } = {}) {
  const out = [];
  for (let offset = 0; out.length < max; offset += 1000) {
    const page = await req('/logs/event', { range: { unit: 'block', from, to }, options: { offset, limit: 1000, includeIndexes: true }, criteriaSet, order });
    out.push(...page);
    if (page.length < 1000) break;
  }
  return out;
}
const T_REWARD = toEventSelector('RewardDistributed(uint256,bytes32,address,string,address)');
const T_END_OLD = toEventSelector('AppEndorsed(bytes32,uint256,bool)');
const T_END_NEW = toEventSelector('AppEndorsed(bytes32,uint256,address,uint256)');
const T_TRANSFER = toEventSelector('Transfer(address,address,uint256)');
const VTHO = '0x0000000000000000000000000000456e65726779';
const RESOLVE_UTILS = '0xA11413086e163e41901bb81fdc5617c975Fa5a1A';
const STARGATE_NFT = '0x1856c533ac2d94340aaa8544d35a5c1d4a21dee7';
const pad = (a) => '0x' + '0'.repeat(24) + a.slice(2).toLowerCase();
const addrOf = (t) => ('0x' + t.slice(26)).toLowerCase();
// Tags carry round numbers, session ids, amounts and dates; compare their shape.
const norm = (t) => t.replace(/[0-9a-f]{8}-[0-9a-f-]{20,}/gi, '#').replace(/0x[0-9a-f]+/gi, '#').replace(/\d+([.,:\/-]\d+)*/g, '#').replace(/\s+/g, ' ').trim();
const tagOf = (data) => {
  try {
    const [, proof] = decodeAbiParameters([{ type: 'uint256' }, { type: 'string' }], data);
    try { return norm(String(JSON.parse(proof)?.description ?? '')).slice(0, 60) || '(none)'; } catch { return proof ? '(not JSON)' : '(none)'; }
  } catch { return '(undecodable)'; }
};

const best = await req('/blocks/best');
const summary = JSON.parse(await readFile('site/data/summary.json', 'utf8'));
const cache = JSON.parse(await readFile('cache/payouts.json', 'utf8'));
const now = best.timestamp;
const since = now - WINDOW * DAY;
const fromBlock = Math.max(0, best.number - Math.ceil((WINDOW * DAY) / 10) - 1000);

// Endorsers of every app (wallets that endorsed, and current owners of the endorsing nodes).
const endLogs = await logs([{ address: MAINNET.x2EarnApps, topic0: T_END_OLD }, { address: MAINNET.x2EarnApps, topic0: T_END_NEW }], 0, best.number);
const endorsersOf = new Map();
const nodesOf = new Map();
for (const l of endLogs) {
  const app = l.topics[1].toLowerCase();
  const node = BigInt('0x' + l.data.slice(2, 66));
  (nodesOf.get(app) ?? nodesOf.set(app, new Set()).get(app)).add(node);
  const set = endorsersOf.get(app) ?? endorsersOf.set(app, new Set()).get(app);
  if (l.topics[0] === T_END_NEW) set.add(('0x' + l.data.slice(2 + 64 + 24, 2 + 128)).toLowerCase());
  else if (BigInt('0x' + l.data.slice(66, 130)) === 1n) set.add(l.meta.txOrigin.toLowerCase());
}
say(`${endLogs.length} endorsement events, ${endorsersOf.size} apps`);

const results = [];
const publicRows = [];
for (const a of summary.apps) {
  const appId = String(a.id).toLowerCase();
  const ai = cache.apps.indexOf(appId);
  if (ai < 0) continue;
  const known = new Set((a.teamWallets ?? []).map((w) => w.toLowerCase()));
  const endorsers = endorsersOf.get(appId) ?? new Set();
  const per = new Map();
  let total = 0;
  for (const [at, x, r, b] of cache.rows) {
    if (x !== ai || at < since) continue;
    const w = cache.receivers[r];
    total += b;
    const p = per.get(w) ?? per.set(w, { b3tr: 0, n: 0, amounts: [] }).get(w);
    p.b3tr += b; p.n++; if (p.amounts.length < 400) p.amounts.push(b);
  }
  if (!total) continue;
  const cands = [...per].filter(([w, p]) => !known.has(w) && !endorsers.has(w) && p.b3tr >= MIN_B3TR && (p.b3tr / total) * 100 >= MIN_SHARE)
    .sort((x, y) => y[1].b3tr - x[1].b3tr).slice(0, MAX_PER_APP);
  if (!cands.length) { publicRows.push({ app: a.name.trim(), candidates: 0 }); continue; }

  // App roles.
  const roles = new Map();
  const addRole = (w, r) => { if (w && !/^0x0+$/.test(w)) (roles.get(w.toLowerCase()) ?? roles.set(w.toLowerCase(), []).get(w.toLowerCase())).push(r); };
  addRole(await call(MAINNET.x2EarnApps, 'appAdmin', [appId]), 'admin');
  for (const [fn, r] of [['rewardDistributors', 'reward distributor'], ['appModerators', 'moderator'], ['appCreators', 'creator']]) for (const w of (await call(MAINNET.x2EarnApps, fn, [appId])) ?? []) addRole(w, r);
  const appWallets = new Set([...known, ...roles.keys()]);
  // Node owners of the endorsing nodes, today.
  const nodeOwners = new Set();
  for (const id of [...(nodesOf.get(appId) ?? [])].slice(0, 400)) { const o = await call(STARGATE_NFT, 'ownerOf', [id]).catch(() => null); if (o) nodeOwners.add(String(o).toLowerCase()); }
  // The app's tag mix, from its latest 3,000 rewards.
  const sample = await logs([{ address: MAINNET.x2EarnRewardsPool, topic0: T_REWARD, topic1: appId }], fromBlock, best.number, { max: 3000, order: 'desc' });
  const mix = new Map();
  for (const l of sample) { const t = tagOf(l.data); mix.set(t, (mix.get(t) ?? 0) + 1); }
  const share = (t) => (sample.length ? (100 * (mix.get(t) ?? 0)) / sample.length : 0);

  for (const [w, p] of cands) {
    const ev = { wallet: w, b3tr90: Math.round(p.b3tr), sharePct: +((100 * p.b3tr) / total).toFixed(2), payouts: p.n, flags: [] };
    if (roles.has(w)) ev.flags.push(`role: ${roles.get(w).join(', ')}`);
    const own = await call(w, 'owner');
    if (own) {
      const o = String(own).toLowerCase();
      if (appWallets.has(o)) ev.flags.push('owner: contract owned by an app wallet');
      else if (endorsers.has(o) || nodeOwners.has(o)) ev.flags.push('endorser vault: contract owned by an endorser');
      ev.contractOwner = o;
    }
    const mine = await logs([{ address: MAINNET.x2EarnRewardsPool, topic0: T_REWARD, topic1: appId, topic2: pad(w) }], fromBlock, best.number, { max: 2000 });
    const tags = new Map();
    const distributors = new Set();
    for (const l of mine) { const t = tagOf(l.data); tags.set(t, (tags.get(t) ?? 0) + 1); distributors.add(addrOf(l.topics[3])); }
    ev.tags = [...tags].sort((x, y) => y[1] - x[1]).slice(0, 4);
    const rare = [...tags].filter(([t]) => share(t) < 5).reduce((s, [, n]) => s + n, 0);
    if (mine.length && rare / mine.length >= 0.8) ev.flags.push(`tag: ${Math.round((100 * rare) / mine.length)}% of its rewards carry a tag under 5% of the app's rewards`);
    if (distributors.has(w)) ev.flags.push('self-paid: it distributed its own rewards');
    // Equal amounts, inside multi-reward transactions.
    const amts = p.amounts;
    const mean = amts.reduce((s, x) => s + x, 0) / amts.length;
    const sd = Math.sqrt(amts.reduce((s, x) => s + (x - mean) ** 2, 0) / amts.length);
    if (amts.length >= 4 && mean > 0 && sd / mean < 0.02) {
      const txs = [...new Set(mine.map((l) => l.meta.txID))].slice(0, 3);
      const sizes = await mapLimit(txs, 3, async (id) => { const rc = await req(`/transactions/${id}/receipt`); return (rc?.outputs ?? []).flatMap((o) => o.events ?? []).filter((e) => e.topics?.[0] === T_REWARD).length; });
      if (sizes.length && Math.min(...sizes) >= 5) ev.flags.push(`equal: ${amts.length} payouts of ~${mean.toFixed(2)} B3TR, inside txs paying ${Math.min(...sizes)}+ rewards`);
    }
    // Money with the app's wallets (B3TR, VOT3, VTHO), all time.
    if (appWallets.size) {
      const aw = [...appWallets].slice(0, 9).map(pad);
      let moved = 0;
      for (const token of [MAINNET.b3tr, MAINNET.vot3, VTHO]) {
        const to = token === VTHO ? [] : await logs(aw.map((t) => ({ address: token, topic0: T_TRANSFER, topic1: pad(w), topic2: t })), 0, best.number, { max: 1000 });
        const fr = await logs(aw.map((t) => ({ address: token, topic0: T_TRANSFER, topic1: t, topic2: pad(w) })), 0, best.number, { max: 1000 });
        moved += to.length + fr.length;
        if (to.length) ev.flags.push(`money: sent ${token === VTHO ? 'VTHO' : token === MAINNET.b3tr ? 'B3TR' : 'VOT3'} to an app wallet (${to.length}x)`);
        if (fr.length) ev.flags.push(`money: funded with ${token === VTHO ? 'VTHO' : token === MAINNET.b3tr ? 'B3TR' : 'VOT3'} by an app wallet (${fr.length}x)`);
      }
      ev.moneyLinks = moved;
    }
    // Automatic only on proof from the contracts themselves; the rest is for a person to review.
    const strong = ev.flags.some((f) => /^(role|self-paid)/.test(f));
    ev.tier = ev.flags.some((f) => f.startsWith('endorser vault')) ? 'endorser' : strong ? 'team' : ev.flags.length ? 'review' : 'none';
    if (ev.tier !== 'none') {
      // Where its B3TR went, all time: to the app's wallets, back into the rewards pool, or elsewhere.
      const out = await logs([{ address: MAINNET.b3tr, topic0: T_TRANSFER, topic1: pad(w) }], 0, best.number, { max: 5000 });
      const dests = new Map();
      let sum = 0n, toApp = 0n, toPool = 0n;
      for (const l of out) {
        const v = BigInt(l.data);
        const d = addrOf(l.topics[2]);
        sum += v;
        if (appWallets.has(d)) toApp += v;
        if (d === MAINNET.x2EarnRewardsPool.toLowerCase()) toPool += v;
        dests.set(d, (dests.get(d) ?? 0n) + v);
      }
      const top = [...dests].sort((x, y) => (y[1] > x[1] ? 1 : -1)).slice(0, 3);
      const b = (x) => Math.round(Number(x / 10n ** 15n) / 1000);
      ev.b3trOut = { transfers: out.length, b3tr: b(sum), toAppWallets: b(toApp), backToRewardsPool: b(toPool), recipients: dests.size, top: top.map(([d, v]) => ({ to: d, b3tr: b(v) })) };
    }
    results.push({ app: a.name.trim(), appId, ...ev });
  }
  const mine = results.filter((r) => r.appId === appId);
  const t = (k) => mine.filter((r) => r.tier === k);
  const pctOf = (rs) => +rs.reduce((s, r) => s + r.sharePct, 0).toFixed(1);
  publicRows.push({ app: a.name.trim(), candidates: mine.length, team: t('team').length, teamPct: pctOf(t('team')), endorserVaults: t('endorser').length, endorserPct: pctOf(t('endorser')), review: t('review').length, reviewPct: pctOf(t('review')), topTags: [...mix].sort((x, y) => y[1] - x[1]).slice(0, 2).map(([k, n]) => [k.replace(/0x[0-9a-f]{40}/gi, '0x…'), Math.round((100 * n) / sample.length)]) });
  const last = publicRows.at(-1);
  say(`${last.app}: ${last.candidates} big receivers checked → team ${last.team} (${last.teamPct}% of 90-day payouts), endorser vaults ${last.endorserVaults} (${last.endorserPct}%), needs review ${last.review} (${last.reviewPct}%)`);
}
say(`SUMMARY ${JSON.stringify(publicRows.filter((r) => r.candidates))}`);
// Flag text without addresses, for the public log.
for (const r of results.filter((x) => x.tier !== 'none')) say(`  ${r.app} | ${r.tier} | ${r.sharePct}% | ${r.flags.join(' ; ')} | B3TR out: ${r.b3trOut ? `${r.b3trOut.b3tr} in ${r.b3trOut.transfers} transfers to ${r.b3trOut.recipients} wallets, ${r.b3trOut.toAppWallets} to app wallets, ${r.b3trOut.backToRewardsPool} back to the pool` : '-'}`);
await mkdir('investigate', { recursive: true });
await writeFile('investigate/out.json', JSON.stringify({ at: now, results, publicRows }));
say('done');
