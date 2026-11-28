// Dossiers on wallets that come up in investigations, plus two checks across
// ALL apps (Vinny, 2026-11-28: "proactively do the necessary digging").
//
//   workflow input investigate=dossier:<hash>,<hash>,...   (sha256(address),
//   first 16 hex: the public run page names no one)
//
// 1. Roles: every app's admin, creators and moderators (X2EarnApps), plus its
//    team wallet. Public on chain; used to say who a wallet is.
// 2. Fixed-share recipients, every app: wallets paid by the same app in most
//    weeks of the cache window, each time the same slice of that week's
//    payouts. A lottery or game paying the same wallets the same share every
//    week is paying them a salary, not prizes.
// 3. Dossier per wallet (the hashed list + every fixed-share recipient): .vet
//    name, app roles, rewards from each app (all time), team money in (which
//    apps' team wallets sent it B3TR / VET), first VET / VTHO funder, where its
//    B3TR / VOT3 / VET went (named exchanges flagged), and whether it sends to
//    or is funded by any app's team wallet or role holder.
// Public log: counts only. Details encrypted.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { decodeEventLog, decodeFunctionResult, encodeFunctionData, pad, parseAbi } from 'viem';
import { ABI, MAINNET, TOPIC } from '../src/abi.mjs';
import { createThor } from '../src/thor.mjs';
import { EXCHANGE_WALLETS } from '../src/exchanges.mjs';

const say = (...a) => console.log('[dossier]', ...a);
const NODE = 'https://mainnet.vechain.org';
const VTHO = '0x0000000000000000000000000000456e65726779';
const B3TR = MAINNET.b3tr.toLowerCase();
const VOT3 = MAINNET.vot3.toLowerCase();
const RESOLVE_UTILS = '0xA11413086e163e41901bb81fdc5617c975Fa5a1A';
const DAY = 86_400;
const WEEK = 7 * DAY;
const hashes = new Set(String(process.env.APP ?? '').split(':')[1]?.split(',').filter(Boolean) ?? []);
const thor = createThor({ log: () => {} });
const best = await thor.bestBlock();
const now = best.timestamp;
const post = (p, b) => fetch(NODE + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then((r) => r.json());
const amt = (v) => Number(BigInt(v) / 10n ** 15n) / 1000;
const addr = (t) => '0x' + t.slice(26).toLowerCase();
const hashOf = (a) => createHash('sha256').update(a.toLowerCase()).digest('hex').slice(0, 16);
async function mapLimit(list, n, fn) {
  const out = new Array(list.length);
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < list.length) { const k = i++; out[k] = await fn(list[k]).catch(() => null); } }));
  return out;
}
async function vetTransfers(criteria, cap = 20_000) {
  const out = [];
  for (let offset = 0; offset < cap; offset += 1000) {
    const r = await post('/logs/transfer', { range: { unit: 'block', from: 0, to: best.number }, options: { offset, limit: 1000 }, criteriaSet: [criteria], order: 'asc' });
    if (!Array.isArray(r)) break;
    out.push(...r);
    if (r.length < 1000) break;
  }
  return out;
}
const APPS_ABI = parseAbi(['function appAdmin(bytes32) view returns (address)', 'function appCreators(bytes32) view returns (address[])', 'function appModerators(bytes32) view returns (address[])']);
const VNS = parseAbi(['function getNames(address[] addresses) view returns (string[] names)']);
async function read(to, abi, fn, args) {
  const r = await post('/accounts/*', { clauses: [{ to, value: '0x0', data: encodeFunctionData({ abi, functionName: fn, args }) }] });
  if (!r?.[0] || r[0].reverted) return null;
  return decodeFunctionResult({ abi, functionName: fn, data: r[0].data });
}

const summary = JSON.parse(await readFile('site/data/summary.json', 'utf8'));
const apps = summary.apps.map((a) => ({ id: a.id.toLowerCase(), name: a.name.trim(), team: [...(a.teamWallets ?? []), ...(a.confirmedWallets ?? []).map((c) => c.wallet)].map((w) => w.toLowerCase()) }));
const appName = new Map(apps.map((a) => [a.id, a.name]));

// 1. roles
const roles = new Map(); // address → [{app, role}]
const addRole = (a, app, role) => a && !/^0x0+$/.test(a) && (roles.get(a.toLowerCase()) ?? roles.set(a.toLowerCase(), []).get(a.toLowerCase())).push({ app, role });
await mapLimit(apps, 6, async (a) => {
  const [admin, creators, mods] = await Promise.all([read(MAINNET.x2EarnApps, APPS_ABI, 'appAdmin', [a.id]), read(MAINNET.x2EarnApps, APPS_ABI, 'appCreators', [a.id]), read(MAINNET.x2EarnApps, APPS_ABI, 'appModerators', [a.id])]);
  addRole(admin, a.name, 'admin');
  for (const c of creators ?? []) addRole(c, a.name, 'creator');
  for (const m of mods ?? []) addRole(m, a.name, 'moderator');
  for (const t of a.team) addRole(t, a.name, 'team wallet');
});
say(`roles: ${roles.size} addresses hold a role in ${apps.length} apps`);

// 2. fixed-share recipients, all apps (payout cache, whole weeks)
const pc = JSON.parse(await readFile('cache/payouts.json', 'utf8'));
const oldest = pc.rows.reduce((m, r) => Math.min(m, r[0]), Infinity);
const weeks = Math.floor((now - oldest) / WEEK);
const perAppWeek = new Map(); // app → week → { total, by: Map(receiver → b3tr) }
for (const [at, a, r, b] of pc.rows) {
  const w = Math.floor((now - at) / WEEK);
  if (w >= weeks) continue;
  const m = perAppWeek.get(a) ?? perAppWeek.set(a, new Map()).get(a);
  const x = m.get(w) ?? m.set(w, { total: 0, by: new Map() }).get(w);
  x.total += b;
  x.by.set(r, (x.by.get(r) ?? 0) + b);
}
const fixed = [];
for (const [a, m] of perAppWeek) {
  const wks = [...m.values()].filter((x) => x.total > 0);
  if (wks.length < 6) continue;
  const shares = new Map(); // receiver → [share per week]
  for (const x of wks) for (const [r, b] of x.by) (shares.get(r) ?? shares.set(r, []).get(r)).push(b / x.total);
  for (const [r, s] of shares) {
    if (s.length < Math.max(6, Math.ceil(wks.length * 0.75))) continue;
    const mean = s.reduce((p, q) => p + q, 0) / s.length;
    if (mean < 0.02) continue;
    const sd = Math.sqrt(s.reduce((p, q) => p + (q - mean) ** 2, 0) / s.length);
    if (sd / mean > 0.15) continue;
    fixed.push({ app: appName.get(pc.apps[a]) ?? pc.apps[a].slice(0, 10), w: pc.receivers[r], weeksPaid: s.length, weeks: wks.length, meanSharePct: Math.round(mean * 1000) / 10, spreadPct: Math.round((sd / mean) * 1000) / 10, b3tr: Math.round([...m.values()].reduce((p, x) => p + (x.by.get(r) ?? 0), 0)) });
  }
}
const fixedApps = new Set(fixed.map((f) => f.app));
say(`fixed-share recipients: ${fixed.length} wallets in ${fixedApps.size} apps (paid in 75%+ of ${weeks} weeks, same share ±15%, 2%+ each)`);
say(`  per app: ${[...fixedApps].map((n) => `${n} ${fixed.filter((f) => f.app === n).length} wallets, ${Math.round(fixed.filter((f) => f.app === n).reduce((p, f) => p + f.meanSharePct, 0))}% of payouts`).join(' · ')}`);

// 3. dossiers: hashed targets (found among payout receivers, role holders and
// team counterparties) + fixed-share recipients
const candidates = new Set([...pc.receivers, ...roles.keys()]);
const teamAll = new Set(apps.flatMap((a) => a.team));
const teamOut = []; // {app, token, to, value, at}
await mapLimit([...teamAll], 4, async (w) => {
  const app = apps.find((a) => a.team.includes(w))?.name;
  const [b3, vet] = await Promise.all([thor.logs([{ address: B3TR, topic0: TOPIC.transfer, topic1: pad(w, { size: 32 }) }], 0, best.number), vetTransfers({ sender: w }, 30_000)]);
  for (const l of b3) teamOut.push({ app, token: 'B3TR', to: addr(l.topics[2]), value: amt(l.data), at: l.meta.blockTimestamp });
  for (const x of vet) teamOut.push({ app, token: 'VET', to: String(x.recipient).toLowerCase(), value: amt(x.amount), at: x.meta.blockTimestamp });
});
for (const f of teamOut) candidates.add(f.to);
const targets = new Set([...candidates].filter((a) => hashes.has(hashOf(a))));
say(`hashed targets found: ${targets.size} of ${hashes.size}`);
for (const f of fixed) targets.add(f.w);

const nameOf = {};
const allNamed = [...new Set([...targets, ...roles.keys()])];
for (let i = 0; i < allNamed.length; i += 50) {
  const part = allNamed.slice(i, i + 50);
  const r = await read(RESOLVE_UTILS, VNS, 'getNames', [part]).catch(() => null);
  (r ?? []).forEach((n, k) => n && (nameOf[part[k]] = n));
}

async function dossier(w) {
  const t = pad(w, { size: 32 });
  const [rew, b3In, b3Out, vot3Out, vIn, vOut, vthoIn] = await Promise.all([
    thor.logs([{ address: MAINNET.x2EarnRewardsPool, topic0: TOPIC.rewardDistributed, topic2: t }], 0, best.number),
    thor.logs([{ address: B3TR, topic0: TOPIC.transfer, topic2: t }], 0, best.number),
    thor.logs([{ address: B3TR, topic0: TOPIC.transfer, topic1: t }], 0, best.number),
    thor.logs([{ address: VOT3, topic0: TOPIC.transfer, topic1: t }], 0, best.number),
    vetTransfers({ recipient: w }, 10_000),
    vetTransfers({ sender: w }, 10_000),
    thor.logs([{ address: VTHO, topic0: TOPIC.transfer, topic2: t }], 0, best.number),
  ]);
  const rewards = {};
  for (const l of rew) {
    try {
      const ev = decodeEventLog({ abi: ABI, data: l.data, topics: l.topics });
      const n = appName.get(ev.args.appId.toLowerCase()) ?? ev.args.appId.slice(0, 10);
      rewards[n] = Math.round(((rewards[n] ?? 0) + amt(ev.args.amount)) * 1000) / 1000;
    } catch {}
  }
  const label = (a) => EXCHANGE_WALLETS.get(a) ?? (roles.get(a) ? roles.get(a).map((r) => `${r.app} ${r.role}`).join('; ') : null) ?? nameOf[a] ?? null;
  const top = (list, n = 12) => {
    const m = new Map();
    for (const x of list) m.set(x.other, (m.get(x.other) ?? 0) + x.value);
    return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([a, v]) => ({ address: a, amount: Math.round(v), who: label(a) }));
  };
  const teamIn = {};
  for (const f of teamOut) if (f.to === w) teamIn[`${f.app} (${f.token})`] = Math.round((teamIn[`${f.app} (${f.token})`] ?? 0) + f.value);
  const firstVet = vIn[0];
  const firstVtho = vthoIn[0];
  const sentTo = (list) => list.filter((x) => roles.has(x.other) || EXCHANGE_WALLETS.has(x.other));
  const outs = [
    ...b3Out.map((l) => ({ token: 'B3TR', other: addr(l.topics[2]), value: amt(l.data) })),
    ...vot3Out.map((l) => ({ token: 'VOT3', other: addr(l.topics[2]), value: amt(l.data) })),
    ...vOut.map((x) => ({ token: 'VET', other: String(x.recipient).toLowerCase(), value: amt(x.amount) })),
  ];
  const ins = [
    ...b3In.map((l) => ({ token: 'B3TR', other: addr(l.topics[1]), value: amt(l.data) })),
    ...vIn.map((x) => ({ token: 'VET', other: String(x.sender).toLowerCase(), value: amt(x.amount) })),
  ];
  return {
    address: w,
    name: nameOf[w] ?? null,
    roles: roles.get(w) ?? [],
    fixedShare: fixed.filter((f) => f.w === w),
    rewardsAllTime: rewards,
    teamMoneyIn: teamIn,
    firstVetFrom: firstVet ? { from: String(firstVet.sender).toLowerCase(), who: label(String(firstVet.sender).toLowerCase()), at: new Date(firstVet.meta.blockTimestamp * 1000).toISOString().slice(0, 10) } : null,
    firstVthoFrom: firstVtho ? { from: addr(firstVtho.topics[1]), who: label(addr(firstVtho.topics[1])), at: new Date(firstVtho.meta.blockTimestamp * 1000).toISOString().slice(0, 10) } : null,
    totals: { b3trIn: Math.round(ins.filter((x) => x.token === 'B3TR').reduce((p, x) => p + x.value, 0)), b3trOut: Math.round(outs.filter((x) => x.token === 'B3TR').reduce((p, x) => p + x.value, 0)), vot3Out: Math.round(outs.filter((x) => x.token === 'VOT3').reduce((p, x) => p + x.value, 0)), vetIn: Math.round(ins.filter((x) => x.token === 'VET').reduce((p, x) => p + x.value, 0)), vetOut: Math.round(outs.filter((x) => x.token === 'VET').reduce((p, x) => p + x.value, 0)), transfers: ins.length + outs.length },
    topB3trFrom: top(ins.filter((x) => x.token === 'B3TR')),
    topB3trTo: top(outs.filter((x) => x.token === 'B3TR')),
    topVetFrom: top(ins.filter((x) => x.token === 'VET')),
    topVetTo: top(outs.filter((x) => x.token === 'VET')),
    toRoleHoldersOrExchanges: top(sentTo(outs), 20),
    fromRoleHolders: top(ins.filter((x) => roles.has(x.other)), 20),
    // Every counterparty, for the hashed targets: compared against farm lists
    // offline (never printed).
    ...(hashes.has(hashOf(w)) ? { counterparties: top([...ins, ...outs], 5000) } : {}),
  };
}
const list = [...targets];
const dossiers = (await mapLimit(list, 3, dossier)).filter(Boolean);
const withRole = dossiers.filter((d) => d.roles.length).length;
const paysTeam = dossiers.filter((d) => d.toRoleHoldersOrExchanges.some((x) => roles.has(x.address))).length;
say(`dossiers: ${dossiers.length} wallets; ${withRole} hold an app role; ${paysTeam} sent money to an app's team wallet or role holder; ${dossiers.filter((d) => d.name).length} have a .vet name`);

await mkdir('investigate', { recursive: true });
await writeFile('investigate/out.json', JSON.stringify({ kind: 'dossier', at: new Date(now * 1000).toISOString(), weeks, fixed, roles: Object.fromEntries([...roles].map(([a, r]) => [a, { name: nameOf[a] ?? null, roles: r }])), dossiers }));
say('details written (encrypted below)');
