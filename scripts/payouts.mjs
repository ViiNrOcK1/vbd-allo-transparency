// What an app's distributeReward payouts actually are, by the tag each one
// carries (Morb, 2026-12-10, on VeLottery: "User rewards are tagged with
// VeLottery winner ... everything else is endorser rewards", plus 3 team
// wallets and veDelegate's 10% fee, all in the same multi-clause tx).
//
//   workflow input investigate=payouts:<App>[:<example txid>]
//
// Every RewardDistributed for the app, all time: grouped by the proof's
// description tag; receivers sorted into the categories the tracker uses
// (team wallet, wallet that endorsed the app) plus owners of the nodes that
// endorsed it and .vet name patterns. Public log: counts and totals only.
// Addresses go to investigate/out.json (encrypted by the workflow).
import { mkdir, writeFile } from 'node:fs/promises';
import { decodeAbiParameters, decodeFunctionResult, encodeFunctionData, parseAbi, toEventSelector } from 'viem';
import { MAINNET } from '../src/abi.mjs';

const say = (...a) => console.log('[payouts]', ...a);
const NODE = 'https://mainnet.vechain.org';
const [, appName, exampleTx] = String(process.env.APP ?? '').split(':');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function req(p, b) {
  for (let i = 0; ; i++) {
    const r = await fetch(NODE + p, b ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) } : undefined);
    if (r.ok) return r.json();
    if (i >= 6) throw new Error(`HTTP ${r.status} ${p}`);
    await sleep(1500 * (i + 1));
  }
}
const ABI = parseAbi([
  'function apps() view returns ((bytes32 id, address teamWalletAddress, string name, string metadataURI, uint256 createdAtTimestamp, bool appAvailableForAllocationVoting)[])',
  'function ownerOf(uint256) view returns (address)',
  'function getNames(address[] addresses) view returns (string[] names)',
]);
const call = async (to, fn, args = []) => {
  const [r] = await req('/accounts/*', { clauses: [{ to, value: '0x0', data: encodeFunctionData({ abi: ABI, functionName: fn, args }) }] });
  if (r.reverted) return null;
  return decodeFunctionResult({ abi: ABI, functionName: fn, data: r.data });
};
const T_REWARD = toEventSelector('RewardDistributed(uint256,bytes32,address,string,address)');
const T_END_OLD = toEventSelector('AppEndorsed(bytes32,uint256,bool)');
const T_END_NEW = toEventSelector('AppEndorsed(bytes32,uint256,address,uint256)');
const STARGATE_NFT = '0x1856c533ac2d94340aaa8544d35a5c1d4a21dee7';
const RESOLVE_UTILS = '0xA11413086e163e41901bb81fdc5617c975Fa5a1A';
const addrOf = (t) => ('0x' + t.slice(26)).toLowerCase();
const b3 = (w) => Number(w / 10n ** 15n) / 1000;
const fmt = (w) => Math.round(b3(w)).toLocaleString('en-US');

async function logs(criteriaSet, from, to) {
  const out = [];
  const seen = new Set();
  let start = from;
  for (;;) {
    const page = await req('/logs/event', { range: { unit: 'block', from: start, to }, options: { offset: 0, limit: 1000, includeIndexes: true }, criteriaSet, order: 'asc' });
    let added = 0;
    for (const l of page) { const k = `${l.meta.txID}:${l.meta.logIndex}`; if (!seen.has(k)) { seen.add(k); out.push(l); added++; } }
    if (page.length < 1000) break;
    const last = page[page.length - 1].meta.blockNumber;
    if (added === 0 || last === start) {
      for (let offset = 1000; ; offset += 1000) {
        const more = await req('/logs/event', { range: { unit: 'block', from: last, to: last }, options: { offset, limit: 1000, includeIndexes: true }, criteriaSet, order: 'asc' });
        for (const l of more) { const k = `${l.meta.txID}:${l.meta.logIndex}`; if (!seen.has(k)) { seen.add(k); out.push(l); } }
        if (more.length < 1000) break;
      }
      start = last + 1;
      if (start > to) break;
      continue;
    }
    start = last;
  }
  return out;
}
const decodeReward = (l) => {
  const [amount, proof] = decodeAbiParameters([{ type: 'uint256' }, { type: 'string' }], l.data);
  let tag = '(no description)';
  try {
    const j = JSON.parse(proof);
    tag = String(j.description ?? j?.proof?.description ?? '(no description)');
  } catch {
    if (proof) tag = '(proof not JSON)';
  }
  return { amount, receiver: addrOf(l.topics[2]), distributor: addrOf(l.topics[3]), tag: tag.replace(/0x[0-9a-fA-F]{40}/g, '0x…').slice(0, 80), tx: l.meta.txID, block: l.meta.blockNumber, at: l.meta.blockTimestamp };
};

const best = await req('/blocks/best');
const apps = await call(MAINNET.x2EarnApps, 'apps');
const app = apps.find((a) => a.name.trim().toLowerCase() === String(appName).trim().toLowerCase());
if (!app) throw new Error(`app ${appName} not found`);
const appId = app.id.toLowerCase();
const team = new Set([app.teamWalletAddress.toLowerCase()]);
say(`${app.name.trim()}: scanning RewardDistributed to block ${best.number}`);

// Endorsers: wallets that endorsed, and owners (today) of the endorsing nodes.
const el = await logs([{ address: MAINNET.x2EarnApps, topic0: T_END_OLD, topic1: appId }, { address: MAINNET.x2EarnApps, topic0: T_END_NEW, topic1: appId }], 0, best.number);
const endorsers = new Set();
const nodeIds = new Set();
for (const l of el) {
  if (l.topics[0] === T_END_NEW) {
    nodeIds.add(BigInt('0x' + l.data.slice(2, 66)));
    endorsers.add(('0x' + l.data.slice(2 + 64 + 24, 2 + 128)).toLowerCase());
  } else {
    nodeIds.add(BigInt('0x' + l.data.slice(2, 66)));
    if (BigInt('0x' + l.data.slice(66, 130)) === 1n) endorsers.add(l.meta.txOrigin.toLowerCase());
  }
}
const nodeOwners = new Set();
for (const id of nodeIds) { const o = await call(STARGATE_NFT, 'ownerOf', [id]).catch(() => null); if (o) nodeOwners.add(o.toLowerCase()); }
say(`endorsement events ${el.length}: ${endorsers.size} endorser wallets, ${nodeIds.size} node ids, ${nodeOwners.size} current owners of those nodes`);

const rl = await logs([{ address: MAINNET.x2EarnRewardsPool, topic0: T_REWARD, topic1: appId }], 0, best.number);
const rows = rl.map(decodeReward);
const names = new Map();
const recv = [...new Set(rows.map((r) => r.receiver))];
for (let i = 0; i < recv.length; i += 40) {
  const part = recv.slice(i, i + 40);
  const n = await call(RESOLVE_UTILS, 'getNames', [part]).catch(() => null);
  part.forEach((a, k) => names.set(a, n?.[k] || ''));
}
const pattern = (a) => { const n = names.get(a) ?? ''; return n ? n.replace(/^[^.]*\./, '*.') : '(no name)'; };
const cat = (a) => (team.has(a) ? 'team wallet' : endorsers.has(a) ? 'endorsed the app' : nodeOwners.has(a) ? 'owns an endorsing node' : 'other');

const total = rows.reduce((t, r) => t + r.amount, 0n);
say(`${rows.length} rewards, ${fmt(total)} B3TR, ${recv.length} receivers, ${new Set(rows.map((r) => r.tx)).size} transactions`);
const group = (key) => {
  const m = new Map();
  for (const r of rows) { const k = key(r); const g = m.get(k) ?? { n: 0, sum: 0n, recv: new Set() }; g.n++; g.sum += r.amount; g.recv.add(r.receiver); m.set(k, g); }
  return [...m].sort((a, b) => (b[1].sum > a[1].sum ? 1 : -1)).map(([k, g]) => ({ key: k, rewards: g.n, b3tr: Math.round(b3(g.sum)), pct: +((Number((g.sum * 10000n) / (total || 1n)) / 100).toFixed(2)), receivers: g.recv.size }));
};
const byTag = group((r) => r.tag);
const byCat = group((r) => cat(r.receiver));
const byTagCat = group((r) => `${/winner/i.test(r.tag) ? 'tagged winner' : 'NOT tagged winner'} | ${cat(r.receiver)}`);
const otherNonWinnerByName = group((r) => (/winner/i.test(r.tag) ? null : cat(r.receiver) === 'other' ? pattern(r.receiver) : null)).filter((g) => g.key !== 'null' && g.key !== null);
say(`by tag: ${JSON.stringify(byTag.slice(0, 12))}`);
say(`by receiver category (tracker's view): ${JSON.stringify(byCat)}`);
say(`tag x category: ${JSON.stringify(byTagCat)}`);
say(`non-winner rewards to "other" receivers, by .vet name pattern: ${JSON.stringify(otherNonWinnerByName.slice(0, 12))}`);
// Same, last 90 days, since the tracker's bar is all-time but behaviour changes.
const since = best.timestamp - 90 * 86400;
const recent = rows.filter((r) => r.at >= since);
const rTot = recent.reduce((t, r) => t + r.amount, 0n);
const rg = new Map();
for (const r of recent) { const k = `${/winner/i.test(r.tag) ? 'winner' : 'not winner'} | ${cat(r.receiver)}`; rg.set(k, (rg.get(k) ?? 0n) + r.amount); }
say(`last 90 days: ${recent.length} rewards, ${fmt(rTot)} B3TR: ${JSON.stringify([...rg].map(([k, v]) => [k, Math.round(b3(v)), +((Number((v * 10000n) / (rTot || 1n)) / 100).toFixed(2))]))}`);

let example = null;
if (exampleTx) {
  const ex = rows.filter((r) => r.tx.toLowerCase() === exampleTx.toLowerCase());
  example = ex.map((r, i) => ({ i, b3tr: +b3(r.amount).toFixed(2), tag: r.tag, category: cat(r.receiver), name: pattern(r.receiver), receiver: r.receiver }));
  say(`example tx: ${ex.length} rewards for this app: ${JSON.stringify(example.map(({ receiver, ...x }) => x))}`);
}
await mkdir('investigate', { recursive: true });
const perReceiver = recv.map((a) => ({ a, name: names.get(a), cat: cat(a), b3tr: Math.round(b3(rows.filter((r) => r.receiver === a).reduce((t, r) => t + r.amount, 0n))), tags: [...new Set(rows.filter((r) => r.receiver === a).map((r) => r.tag))].slice(0, 5) })).sort((x, y) => y.b3tr - x.b3tr);
await writeFile('investigate/out.json', JSON.stringify({ app: app.name, byTag, byCat, byTagCat, example, perReceiver: perReceiver.slice(0, 500) }));
say('done');
