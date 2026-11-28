// Do an app's new (farm) wallets vote in allocation rounds? (Morb,
// 2026-11-28: the Mugshot farm's wallets are already voting, through
// veDelegate navigator delegation; "he usually creates voting wallets (VD)
// shortly before snapshot").
//
//   workflow input investigate=votes:<App>
//
// Allocation voting is quadratic: an app's score grows with the SUM of
// sqrt(each voter's weight), so many small wallets count far more than one
// wallet holding the same total. That makes a wallet farm a governance problem,
// not only a rewards one.
//
// For the last ROUNDS rounds:
//   - every AllocationVoteCast; the farm = the app's new wallets of the last 30
//     days (no reward from any app in the 60 days before), plus contract
//     wallets (veDelegate) whose owner() is a farm wallet;
//   - farm votes: count, weight, apps voted for, their share of each app's
//     quadratic score (sum of sqrt(weight)), who sent the vote transactions
//     (navigators / relayers), and for veDelegate wallets how long before the
//     round's snapshot they were created (their .vet name is a ms timestamp).
// Public log: counts and shares only. Apps and addresses encrypted.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { decodeEventLog, decodeFunctionResult, encodeFunctionData, parseAbi } from 'viem';
import { MAINNET, TOPIC } from '../src/abi.mjs';
import { createThor } from '../src/thor.mjs';

const say = (...a) => console.log('[votes]', ...a);
const NODE = 'https://mainnet.vechain.org';
const ROUNDS = 4;
const DAY = 86_400;
const appName = String(process.env.APP ?? '').split(':')[1];
const thor = createThor({ log: () => {} });
const best = await thor.bestBlock();
const now = best.timestamp;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function post(p, b) {
  for (let i = 0; ; i++) {
    const r = await fetch(NODE + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
    if (r.ok) return r.json();
    if (i >= 4 || r.status === 403) throw new Error(`HTTP ${r.status} ${p}`);
    await sleep(10_000 * (i + 1));
  }
}
const XAV = parseAbi(['function currentRoundId() view returns (uint256)', 'function roundSnapshot(uint256) view returns (uint256)', 'function roundDeadline(uint256) view returns (uint256)']);
const VNS = parseAbi(['function getNames(address[] addresses) view returns (string[] names)']);
const RESOLVE_UTILS = '0xA11413086e163e41901bb81fdc5617c975Fa5a1A';
const EV = [
  parseAbi(['event AllocationVoteCast(address indexed voter, uint256 indexed roundId, bytes32[] appsIds, uint256[] voteWeights)']),
  parseAbi(['event AllocationVoteCast(address indexed voter, uint256 roundId, bytes32[] appsIds, uint256[] voteWeights)']),
];
const read = async (to, abi, fn, args = []) => {
  const r = await post('/accounts/*', { clauses: [{ to, value: '0x0', data: encodeFunctionData({ abi, functionName: fn, args }) }] });
  return decodeFunctionResult({ abi, functionName: fn, data: r[0].data });
};
const decodeVote = (l) => {
  for (const abi of EV) {
    try {
      return decodeEventLog({ abi, data: l.data, topics: l.topics }).args;
    } catch {}
  }
  return null;
};

// Farm: the app's new wallets of the last 30 days.
const summary = JSON.parse(await readFile('site/data/summary.json', 'utf8'));
const app = summary.apps.find((a) => a.name.trim().toLowerCase() === String(appName).trim().toLowerCase());
const nameOfApp = new Map(summary.apps.map((a) => [a.id.toLowerCase(), a.name.trim()]));
const pc = JSON.parse(await readFile('cache/payouts.json', 'utf8'));
const first = new Map();
for (const [at, a, r] of pc.rows) {
  const f = first.get(r);
  if (!f || at < f[0]) first.set(r, [at, a]);
}
const aIdx = pc.apps.indexOf(app.id.toLowerCase());
const farm = new Set();
for (const [r, [at, a]] of first) if (a === aIdx && at >= now - 30 * DAY) farm.add(pc.receivers[r]);
say(`${app.name.trim()}: ${farm.size} new wallets in the last 30 days (the farm side)`);

// Rounds.
const cur = Number(await read(MAINNET.xAllocationVoting, XAV, 'currentRoundId'));
const rounds = [];
for (let id = cur; id > cur - ROUNDS && id > 0; id--) {
  const snap = Number(await read(MAINNET.xAllocationVoting, XAV, 'roundSnapshot', [BigInt(id)]));
  const dead = Number(await read(MAINNET.xAllocationVoting, XAV, 'roundDeadline', [BigInt(id)]));
  const sb = await fetch(`${NODE}/blocks/${snap}`).then((r) => r.json());
  rounds.push({ id, snap, dead: Math.min(dead, best.number), snapAt: sb.timestamp });
}

const ownerCache = new Map();
async function owners(addrs) {
  // owner() on many addresses at once (multi-clause call); EOAs return empty.
  const todo = addrs.filter((a) => !ownerCache.has(a));
  for (let i = 0; i < todo.length; i += 40) {
    const part = todo.slice(i, i + 40);
    const r = await post('/accounts/*', { clauses: part.map((a) => ({ to: a, value: '0x0', data: '0x8da5cb5b' })) }).catch(() => null);
    part.forEach((a, k) => {
      const o = r?.[k];
      ownerCache.set(a, o && !o.reverted && o.data?.length >= 66 && !/^0x0+$/.test('0x' + o.data.slice(26, 66)) ? '0x' + o.data.slice(26, 66).toLowerCase() : null);
    });
  }
  return addrs.map((a) => ownerCache.get(a));
}
const out = { app: app.name.trim(), farmSize: farm.size, rounds: [] };
for (const rd of rounds) {
  const logs = await thor.logs([{ address: MAINNET.xAllocationVoting, topic0: TOPIC.allocationVoteCast }], rd.snap, rd.dead);
  const votes = [];
  for (const l of logs) {
    const v = decodeVote(l);
    if (!v || Number(v.roundId) !== rd.id) continue;
    votes.push({ voter: v.voter.toLowerCase(), apps: v.appsIds.map((x) => x.toLowerCase()), w: v.voteWeights.map((x) => Number(x / 10n ** 15n) / 1000), origin: l.meta.txOrigin?.toLowerCase(), at: l.meta.blockTimestamp });
  }
  // Which voters are farm wallets, or contract wallets owned by one?
  const voters = [...new Set(votes.map((v) => v.voter))];
  const notFarm = voters.filter((v) => !farm.has(v));
  const own = await owners(notFarm);
  const farmVd = new Map();
  notFarm.forEach((v, i) => own[i] && farm.has(own[i]) && farmVd.set(v, own[i]));
  const isFarmVote = (v) => farm.has(v.voter) || farmVd.has(v.voter);
  // Quadratic score per app: sum of sqrt(weight) over voters.
  const q = new Map();
  const qFarm = new Map();
  const wFarm = new Map();
  for (const v of votes)
    v.apps.forEach((a, i) => {
      const s = Math.sqrt(Math.max(0, v.w[i]));
      q.set(a, (q.get(a) ?? 0) + s);
      if (isFarmVote(v)) {
        qFarm.set(a, (qFarm.get(a) ?? 0) + s);
        wFarm.set(a, (wFarm.get(a) ?? 0) + v.w[i]);
      }
    });
  const fv = votes.filter(isFarmVote);
  const origins = new Map();
  for (const v of fv) origins.set(v.origin, (origins.get(v.origin) ?? 0) + 1);
  // veDelegate wallet age at snapshot, from its .vet name (<ms>.wallet.vedelegate.vet).
  const vds = [...farmVd.keys()];
  const names = {};
  for (let i = 0; i < vds.length; i += 50) {
    const part = vds.slice(i, i + 50);
    const ns = await read(RESOLVE_UTILS, VNS, 'getNames', [part]).catch(() => []);
    part.forEach((a, k) => ns[k] && (names[a] = ns[k]));
  }
  const ageH = vds
    .map((a) => /^(\d{13})\.wallet\.vedelegate\.vet$/.exec(names[a] ?? '')?.[1])
    .filter(Boolean)
    .map((ms) => (rd.snapAt * 1000 - Number(ms)) / 3_600_000);
  const created24h = ageH.filter((h) => h >= 0 && h <= 24).length;
  const createdAfter = ageH.filter((h) => h < 0).length;
  const perApp = [...qFarm.entries()].map(([a, s]) => ({ app: nameOfApp.get(a) ?? a.slice(0, 10), farmQ: s, appQ: q.get(a), farmSharePct: Math.round((s / q.get(a)) * 1000) / 10, farmWeight: Math.round(wFarm.get(a)) })).sort((a, b) => b.farmQ - a.farmQ);
  const totalQ = [...q.values()].reduce((a, b) => a + b, 0);
  const farmQ = [...qFarm.values()].reduce((a, b) => a + b, 0);
  say(`round ${rd.id}: ${votes.length} votes by ${voters.length} voters · farm votes ${fv.length} (${new Set(fv.filter((v) => farm.has(v.voter)).map((v) => v.voter)).size} farm wallets directly, ${new Set(fv.filter((v) => farmVd.has(v.voter)).map((v) => v.voter)).size} via veDelegate wallets they own) · farm share of all quadratic score ${Math.round((farmQ / totalQ) * 1000) / 10}% · largest share of one app's score ${perApp[0]?.farmSharePct ?? 0}% · ${origins.size} distinct senders of farm vote txs · veDelegate wallets created within 24 h before snapshot: ${created24h} of ${ageH.length}${createdAfter ? ` (${createdAfter} after)` : ''}`);
  out.rounds.push({ id: rd.id, snapshot: new Date(rd.snapAt * 1000).toISOString(), votes: votes.length, voters: voters.length, farmVotes: fv.length, farmVoterWallets: [...new Set(fv.map((v) => v.voter))], farmVd: [...farmVd.entries()], farmShareOfAllQPct: Math.round((farmQ / totalQ) * 1000) / 10, perApp, origins: [...origins.entries()].sort((a, b) => b[1] - a[1]).slice(0, 20), vdAgeHoursAtSnapshot: ageH.sort((a, b) => a - b), vdNames: names });
}
await mkdir('investigate', { recursive: true });
await writeFile('investigate/out.json', JSON.stringify({ kind: 'votes', ...out }));
say('details written (encrypted below)');
