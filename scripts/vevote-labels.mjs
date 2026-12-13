// Labels for the VeVote page (site/vevote.js): every validator endorser,
// how many validators it runs, where its stake came from, and clusters of
// endorsers whose stake came from the same funding wallet.
//
//   node scripts/vevote-labels.mjs site/data/vevote.json
//
// Read-only, public data. Facts only:
//   validators  ValidationQueued(validator, endorser, period, stake) on the
//               built-in Staker 0x…5374616b6572 (topic0 0x24082cc0…)
//   stake trail for each endorser, up to 3 hops back: the wallet that sent it
//               the most VET (transfers of 1M+ VET) before it queued its
//               first validator; then the same for that wallet, and so on.
//               Stops at a known wallet (ANCHORS).
//   cluster     endorsers whose trails share a wallet that is not a known
//               public hub (genesis wallets, swap/bonus wallets, exchanges).
// Every VET started in a genesis wallet in 2018, so reaching one is not proof
// of ownership; a shared private funder is what links validators together.

import { writeFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { EXCHANGE_WALLETS } from '../src/exchanges.mjs';
import { VEVOTE, TOPIC_VOTE, decodeVote } from '../site/vevote.js';

const NODE = 'https://mainnet.vechain.org';
const STAKER = '0x00000000000000000000000000005374616b6572';
const TOPIC_QUEUED = '0x24082cc07dcc5c94fa94ab9cf2415cc4d8879a961b3d08f086d413fcde8d058c';
const MIN = 10n ** 24n; // 1M VET

// Known wallets a trail can stop at (tracker findings 2026-12-12, findings-log).
export const ANCHORS = {
  '0x137053dfbe6c0a43f915ad2efefefdcc2708e975': 'Foundation genesis wallet 1',
  '0xaf111431c1284a5e16d2eecd2daed133ce96820e': 'Foundation genesis wallet 2',
  '0x997522a4274336f4b86af4a6ed9e45aedcc6d360': 'Foundation genesis wallet 3',
  '0x0bd7b06debd1522e75e4b91ff598f107fd826c8a': 'Foundation genesis wallet 4',
  '0x3831fc6ecf6c88d171e6ef3e2f291fe100925617': 'Foundation bonus/swap wallet (old)',
  '0x6852b4161b8bc237db1810700a22bccae370778c': 'Foundation bonus/swap wallet (new)',
  '0x3aeac75529f89bb3a1841495604e67a32bb65f26': '0x3aea… (funded by genesis 2, trades with genesis 4 in 2025–26)',
  '0x1579b17f0e7e638af2a4c0e7ac6b8f2b9c0c5ca6': '0x1579… (VET operations wallet)',
  '0x641d86a9d8fc45d66b9f621b9286a5440c3afa0f': '0x641d… (funded by genesis 3 and 4)',
  '0xaf68b2051e8050ea5c140677acbf48614608c263': 'Vyvo 100-point endorser',
};
const HUBS = new Set([...Object.keys(ANCHORS).filter((a) => /genesis|bonus/.test(ANCHORS[a])), ...[...EXCHANGE_WALLETS.keys()].map((a) => a.toLowerCase())]);
const label = (a) => ANCHORS[a] ?? (EXCHANGE_WALLETS.get(a) ? `exchange: ${EXCHANGE_WALLETS.get(a)}` : null);

async function post(path, body, tries = 4) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(`${NODE}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return await r.json();
    } catch (e) {
      if (i >= tries) throw e;
      await new Promise((res) => setTimeout(res, 500 * 2 ** i));
    }
  }
}
async function allLogs(criteria) {
  const out = [];
  for (let offset = 0; offset < 50000; offset += 1000) {
    const page = await post('/logs/event', { range: { unit: 'block', from: 0, to: 2 ** 32 - 1 }, options: { offset, limit: 1000 }, criteriaSet: [criteria], order: 'asc' });
    out.push(...page);
    if (page.length < 1000) break;
  }
  return out;
}

const memo = new Map();
/** The wallet that sent `a` the most VET (1M+ transfers) up to time `before`. */
async function topFunder(a, before) {
  const key = `${a}|${before}`;
  if (memo.has(key)) return memo.get(key);
  const r = await post('/logs/transfer', { range: { unit: 'time', from: 0, to: before }, options: { offset: 0, limit: 1000 }, criteriaSet: [{ recipient: a }], order: 'desc' });
  const sum = new Map();
  let firstAt = new Map();
  for (const t of r) {
    if (BigInt(t.amount) < MIN) continue;
    const s = String(t.sender).toLowerCase();
    sum.set(s, (sum.get(s) ?? 0n) + BigInt(t.amount));
    firstAt.set(s, Math.min(firstAt.get(s) ?? Infinity, t.meta.blockTimestamp));
  }
  const best = [...sum].sort((x, y) => (y[1] > x[1] ? 1 : -1))[0];
  const res = best ? { from: best[0], vet: Number(best[1] / 10n ** 18n), at: firstAt.get(best[0]) } : null;
  memo.set(key, res);
  return res;
}

async function main() {
  const out = process.argv[2] ?? 'site/data/vevote.json';
  const queued = (await allLogs({ address: STAKER, topic0: TOPIC_QUEUED })).map((l) => ({
    validator: `0x${l.topics[1].slice(26)}`.toLowerCase(),
    endorser: `0x${l.topics[2].slice(26)}`.toLowerCase(),
    at: l.meta.blockTimestamp,
  }));
  const votes = (await allLogs({ address: VEVOTE, topic0: TOPIC_VOTE })).map(decodeVote);
  const endorsers = new Map();
  for (const q of queued) {
    const e = endorsers.get(q.endorser) ?? { validators: 0, firstAt: q.at };
    e.validators++;
    e.firstAt = Math.min(e.firstAt, q.at);
    endorsers.set(q.endorser, e);
  }
  // Validator votes from addresses with no queue record (older validators).
  for (const v of votes) if (v.validator && !endorsers.has(v.voter)) endorsers.set(v.voter, { validators: 1, firstAt: v.at });

  for (const [a, e] of endorsers) {
    const trail = [];
    let cur = a;
    let before = e.firstAt + 600;
    for (let hop = 0; hop < 3; hop++) {
      if (label(cur) && cur !== a) break;
      const f = await topFunder(cur, before);
      if (!f) break;
      trail.push(f.from);
      cur = f.from;
      before = f.at;
    }
    e.trail = trail;
    e.anchors = trail.map(label).filter(Boolean);
  }

  // Union-find on shared private funders.
  const parent = new Map([...endorsers.keys()].map((k) => [k, k]));
  const find = (x) => (parent.get(x) === x ? x : (parent.set(x, find(parent.get(x))), parent.get(x)));
  const owner = new Map();
  for (const [a, e] of endorsers) {
    for (const w of e.trail) {
      if (HUBS.has(w)) continue;
      if (owner.has(w)) parent.set(find(a), find(owner.get(w)));
      else owner.set(w, a);
    }
  }
  const groups = new Map();
  for (const a of endorsers.keys()) {
    const r = find(a);
    groups.set(r, [...(groups.get(r) ?? []), a]);
  }
  const clusters = [];
  let n = 0;
  for (const members of [...groups.values()].filter((g) => g.length > 1).sort((x, y) => y.length - x.length)) {
    const id = `C${++n}`;
    const shared = [...owner.entries()].filter(([w]) => members.filter((m) => endorsers.get(m).trail.includes(w)).length > 1).map(([w]) => w);
    const anchors = [...new Set(members.flatMap((m) => endorsers.get(m).anchors))];
    const validators = members.reduce((s, m) => s + endorsers.get(m).validators, 0);
    clusters.push({ id, name: `${id}: ${validators} validators via ${shared.slice(0, 2).map((w) => `${w.slice(0, 6)}…${w.slice(-4)}`).join(', ')}${anchors.length ? ` (trail: ${anchors.join('; ')})` : ''}`, endorsers: members, validators, shared, anchors });
    for (const m of members) endorsers.get(m).cluster = id;
  }
  // Single endorsers running several validators are a cluster of their own.
  for (const [a, e] of endorsers) {
    if (e.cluster || e.validators < 2) continue;
    const id = `C${++n}`;
    clusters.push({ id, name: `${id}: one endorser, ${e.validators} validators${e.anchors.length ? ` (trail: ${e.anchors.join('; ')})` : ''}`, endorsers: [a], validators: e.validators, shared: [], anchors: e.anchors });
    e.cluster = id;
  }

  const json = {
    generatedAt: new Date().toISOString(),
    method: 'Stake trail: largest 1M+ VET funder before the first ValidationQueued, up to 3 hops; clusters share a non-hub funder. Not proof of ownership.',
    validatorsQueued: queued.length,
    endorsers: Object.fromEntries([...endorsers].map(([a, e]) => [a, { validators: e.validators, trail: e.trail, anchors: e.anchors, cluster: e.cluster ?? null }])),
    clusters,
  };
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, JSON.stringify(json));
  console.log(`vevote labels: ${endorsers.size} endorsers, ${queued.length} validators queued, ${clusters.length} clusters`);
  for (const c of clusters.slice(0, 15)) console.log(`  ${c.name}`);
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(e); process.exit(1); });
