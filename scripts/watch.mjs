// Pre-snapshot watch (Morb, 2026-11-28: veDelegate votes are cast at the
// round start, so a farm's voting wallets must be signalled before the
// snapshot; the Mugshot farmer spins them up hours before).
//
//   workflow input investigate=watch:<App>:<hours>
//
// Every B3TR / VOT3 transfer in the last <hours>; those that land in a
// contract wallet (veDelegate) whose owner() is one of the app's new wallets
// (last 30 days) = a farm voting wallet being loaded. Also reports, for each,
// its .vet name (veDelegate names are a ms creation timestamp).
// Public log: counts only. List encrypted.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { decodeFunctionResult, encodeFunctionData, parseAbi } from 'viem';
import { MAINNET, TOPIC } from '../src/abi.mjs';
import { createThor } from '../src/thor.mjs';

const say = (...a) => console.log('[watch]', ...a);
const NODE = 'https://mainnet.vechain.org';
const DAY = 86_400;
const [, appName, hoursArg] = String(process.env.APP ?? '').split(':');
const HOURS = Number(hoursArg ?? 12);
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
const VNS = parseAbi(['function getNames(address[] addresses) view returns (string[] names)']);
const RESOLVE_UTILS = '0xA11413086e163e41901bb81fdc5617c975Fa5a1A';

const summary = JSON.parse(await readFile('site/data/summary.json', 'utf8'));
const app = summary.apps.find((a) => a.name.trim().toLowerCase() === String(appName).trim().toLowerCase());
const pc = JSON.parse(await readFile('cache/payouts.json', 'utf8'));
const first = new Map();
for (const [at, a, r] of pc.rows) {
  const f = first.get(r);
  if (!f || at < f[0]) first.set(r, [at, a]);
}
const aIdx = pc.apps.indexOf(app.id.toLowerCase());
const farm = new Set();
for (const [r, [at, a]] of first) if (a === aIdx && at >= now - 30 * DAY) farm.add(pc.receivers[r]);

const from = Math.max(0, best.number - Math.ceil((HOURS * 3600) / 10));
const logs = await thor.logs([{ address: MAINNET.b3tr, topic0: TOPIC.transfer }, { address: MAINNET.vot3, topic0: TOPIC.transfer }], from, best.number);
const moves = logs.map((l) => ({ from: '0x' + l.topics[1].slice(26).toLowerCase(), to: '0x' + l.topics[2].slice(26).toLowerCase(), token: l.address.toLowerCase() === MAINNET.vot3.toLowerCase() ? 'VOT3' : 'B3TR', value: Number(BigInt(l.data) / 10n ** 15n) / 1000, at: l.meta.blockTimestamp }));
const dests = [...new Set(moves.map((m) => m.to))];
// owner() of every destination, 40 per call; EOAs return nothing.
const owner = new Map();
for (let i = 0; i < dests.length; i += 40) {
  const part = dests.slice(i, i + 40);
  const r = await post('/accounts/*', { clauses: part.map((a) => ({ to: a, value: '0x0', data: '0x8da5cb5b' })) }).catch(() => null);
  part.forEach((a, k) => {
    const o = r?.[k];
    if (o && !o.reverted && o.data?.length >= 66 && !/^0x0+$/.test('0x' + o.data.slice(26, 66))) owner.set(a, '0x' + o.data.slice(26, 66).toLowerCase());
  });
}
const farmVd = new Map(); // vd wallet → { owner, loaded, firstAt }
for (const m of moves) {
  const o = owner.get(m.to);
  if (!o || !farm.has(o)) continue;
  const x = farmVd.get(m.to) ?? farmVd.set(m.to, { owner: o, loaded: 0, firstAt: m.at, from: new Set() }).get(m.to);
  x.loaded += m.value;
  x.firstAt = Math.min(x.firstAt, m.at);
  x.from.add(m.from);
}
const vds = [...farmVd.keys()];
const names = {};
for (let i = 0; i < vds.length; i += 50) {
  const part = vds.slice(i, i + 50);
  const r = await post('/accounts/*', { clauses: [{ to: RESOLVE_UTILS, value: '0x0', data: encodeFunctionData({ abi: VNS, functionName: 'getNames', args: [part] }) }] }).catch(() => null);
  const ns = r ? decodeFunctionResult({ abi: VNS, functionName: 'getNames', data: r[0].data }) : [];
  part.forEach((a, k) => ns[k] && (names[a] = ns[k]));
}
const created = vds.map((a) => Number(/^(\d{13})\.wallet\.vedelegate\.vet$/.exec(names[a] ?? '')?.[1] ?? 0)).filter(Boolean);
const newlyCreated = created.filter((ms) => ms >= (now - HOURS * 3600) * 1000).length;
const funders = new Map();
for (const x of farmVd.values()) for (const f of x.from) funders.set(f, (funders.get(f) ?? 0) + 1);
const nonFarmFunders = [...funders.keys()].filter((f) => !farm.has(f)).length;
say(`last ${HOURS} h: ${moves.length} B3TR/VOT3 transfers checked; farm voting wallets loaded: ${farmVd.size} (${newlyCreated} created in the window), ${Math.round([...farmVd.values()].reduce((a, x) => a + x.loaded, 0))} B3TR/VOT3 in; ${nonFarmFunders} funders outside the farm list`);
await mkdir('investigate', { recursive: true });
await writeFile(
  'investigate/out.json',
  JSON.stringify({
    kind: 'watch',
    app: app.name.trim(),
    at: new Date(now * 1000).toISOString(),
    hours: HOURS,
    farmVd: [...farmVd.entries()].map(([vd, x]) => ({ vd, owner: x.owner, loaded: x.loaded, firstAt: new Date(x.firstAt * 1000).toISOString(), name: names[vd] ?? null, from: [...x.from] })),
    funders: [...funders.entries()].sort((a, b) => b[1] - a[1]),
  }),
);
say('details written (encrypted below)');
