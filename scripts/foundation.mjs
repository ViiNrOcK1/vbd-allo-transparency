// Who is the VeChain Foundation on-chain, and did any of it sell B3TR?
// (Vinny, 2026-12-11: "we don't know their wallets… go back to the VEN→VET
// days… liquidity was injected into B3TR, there had to be a trail. Find it.")
//
//   workflow input investigate=foundation[:hours]   (sell window, default 96)
//
// 1. Anchors that are Foundation by construction or by public record:
//    - genesis (vechain/thor genesis/mainnet.go): the 4 allocation wallets,
//      the 7 named steering-committee approvers, the 101 authority endorsors
//    - the 2019 buyback wallet (sender of the VET stolen to the known thief)
//    - every role holder / deployer on the VeBetterDAO + Stargate contracts,
//      the B3TR multisig's owners and signers, the timelock's callers
//    - every treasury outflow, every B3TR mint recipient
//    - every liquidity add / removal on the B3TR pools (Discourse #255: the
//      Foundation matched treasury B3TR with VET in the DEX pairs)
//    - .vet names that would plausibly be the Foundation's
// 2. Forward: where those anchors sent VET / B3TR / VOT3 (2 hops).
// 3. Backward: where every big seller's VET / B3TR / VOT3 came from (3 hops)
//    plus each one's first-funder chain back toward genesis.
// 4. Report every place the two meet, with both paths.
// Hubs (exchanges, routers: ≥1,000 outgoing transfers, or contracts) are
// recorded but never walked through, so an exchange can't fake a link.
// Public log: counts only. Addresses: investigate/out.json (encrypted).
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { decodeFunctionResult, encodeFunctionData, keccak256, parseAbi, toBytes, toEventSelector } from 'viem';
import { MAINNET } from '../src/abi.mjs';
import { mapLimit } from '../src/thor.mjs';

const say = (...a) => console.log('[foundation]', ...a);
const NODE = 'https://mainnet.vechain.org';
const HOURS = Number(String(process.env.APP ?? '').split(':')[1] || 96);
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
const T_TRANSFER = toEventSelector('Transfer(address,address,uint256)');
const T_ROLE_GRANTED = toEventSelector('RoleGranted(bytes32,address,address)');
const T_ROLE_REVOKED = toEventSelector('RoleRevoked(bytes32,address,address)');
const T_MINT = toEventSelector('Mint(address,uint256,uint256)');
const T_BURN = toEventSelector('Burn(address,uint256,uint256,address)');
const B3TR = lc(MAINNET.b3tr), VOT3 = lc(MAINNET.vot3), TREASURY = lc(MAINNET.treasury);
const STARGATE = '0x1856c533ac2d94340aaa8544d35a5c1d4a21dee7';
const NODE_MGMT = '0xb0ef9d89c6b49cba6bbf86bf2fdf0eee4968c6ab';
const AUTHORITY = '0x0000000000000000000000417574686f72697479';
const RESOLVE_UTILS = '0xA11413086e163e41901bb81fdc5617c975Fa5a1A';
const THIEF_2019 = '0xd802a148f38aba4759879c33e8d04deb00cfb92b';

const ABI = parseAbi([
  'function token0() view returns (address)',
  'function token1() view returns (address)',
  'function factory() view returns (address)',
  'function symbol() view returns (string)',
  'function balanceOf(address) view returns (uint256)',
  'function getOwners() view returns (address[])',
  'function getNames(address[] addresses) view returns (string[] names)',
  'function getAddresses(string[] names) view returns (address[] addresses)',
  'function first() view returns (address)',
  'function next(address) view returns (address)',
  'function get(address) view returns (bool listed, address endorsor, bytes32 identity, bool active)',
]);
async function call(to, fn, args = []) {
  const [r] = await req('/accounts/*', { clauses: [{ to, value: '0x0', data: encodeFunctionData({ abi: ABI, functionName: fn, args }) }] });
  if (!r || r.reverted || !r.data || r.data === '0x') return null;
  try { return decodeFunctionResult({ abi: ABI, functionName: fn, data: r.data }); } catch { return null; }
}

const best = await req('/blocks/best');
const BEST = best.number;

// ---------- paged readers (offset paging, capped) ----------
async function events(criteriaSet, cap = 20000, order = 'asc') {
  const out = [];
  for (let offset = 0; offset < cap; offset += 1000) {
    const page = await req('/logs/event', { range: { unit: 'block', from: 0, to: BEST }, options: { offset, limit: 1000 }, criteriaSet, order });
    out.push(...page);
    if (page.length < 1000) return { logs: out, truncated: false };
  }
  return { logs: out, truncated: true };
}
async function vetTransfers(criteria, cap = 10000, order = 'asc') {
  const out = [];
  for (let offset = 0; offset < cap; offset += 1000) {
    const page = await req('/logs/transfer', { range: { unit: 'block', from: 0, to: BEST }, options: { offset, limit: 1000 }, criteriaSet: [criteria], order });
    out.push(...page);
    if (page.length < 1000) return { logs: out, truncated: false };
  }
  return { logs: out, truncated: true };
}

// ---------- labels ----------
const LABELS = new Map(); // addr -> Set(label)
const tag = (a, l) => { a = lc(a); if (a === ZERO) return; if (!LABELS.has(a)) LABELS.set(a, new Set()); LABELS.get(a).add(l); };
const KNOWN_CONTRACT = new Map(Object.entries(MAINNET).map(([k, v]) => [lc(v), k]));
KNOWN_CONTRACT.set(STARGATE, 'stargateNFT'); KNOWN_CONTRACT.set(NODE_MGMT, 'nodeManagement');

// ---------- account facts (memoised) ----------
const facts = new Map();
async function factsOf(a) {
  a = lc(a);
  if (facts.has(a)) return facts.get(a);
  const p = (async () => {
    const acc = await req(`/accounts/${a}`);
    const outN = await req('/logs/transfer', { range: { unit: 'block', from: 0, to: BEST }, options: { offset: 0, limit: 1000 }, criteriaSet: [{ sender: a }], order: 'desc' }).then((r) => r.length).catch(() => 0);
    const b3Out = await req('/logs/event', { range: { unit: 'block', from: 0, to: BEST }, options: { offset: 0, limit: 1000 }, criteriaSet: [{ address: MAINNET.b3tr, topic0: T_TRANSFER, topic1: pad(a) }], order: 'desc' }).then((r) => r.length).catch(() => 0);
    const first = await req('/logs/transfer', { range: { unit: 'block', from: 0, to: BEST }, options: { offset: 0, limit: 1 }, criteriaSet: [{ recipient: a }], order: 'asc' }).then((r) => r[0]).catch(() => null);
    const hasCode = !!acc.hasCode;
    return {
      vet: Math.round(units(acc.balance)), vtho: Math.round(units(acc.energy)), hasCode,
      vetOutTx: outN, b3trOutTx: b3Out,
      hub: hasCode || outN >= 1000 || b3Out >= 1000,
      firstFunder: first ? { from: lc(first.sender), date: day(first.meta.blockTimestamp), vet: Math.round(units(first.amount)) } : null,
    };
  })();
  facts.set(a, p);
  return p;
}

// ---------- counterparties (aggregated) ----------
// dir 'in' = who sent to `a`; 'out' = whom `a` sent to. VET + B3TR + VOT3.
const cpMemo = new Map();
async function counterparties(a, dir, cap = 5000) {
  a = lc(a);
  const key = `${a}|${dir}`;
  if (cpMemo.has(key)) return cpMemo.get(key);
  const p = (async () => {
    const by = new Map();
    const add = (who, token, amt, ts) => {
      const k = `${token}|${who}`;
      const g = by.get(k) ?? { token, who, amt: 0, n: 0, first: ts, last: ts };
      g.amt += amt; g.n++; g.first = Math.min(g.first, ts); g.last = Math.max(g.last, ts);
      by.set(k, g);
    };
    let truncated = false;
    const v = await vetTransfers(dir === 'in' ? { recipient: a } : { sender: a }, cap);
    truncated ||= v.truncated;
    for (const l of v.logs) add(lc(dir === 'in' ? l.sender : l.recipient), 'VET', units(l.amount), l.meta.blockTimestamp);
    for (const token of [MAINNET.b3tr, MAINNET.vot3]) {
      const e = await events([{ address: token, topic0: T_TRANSFER, [dir === 'in' ? 'topic2' : 'topic1']: pad(a) }], cap);
      truncated ||= e.truncated;
      for (const l of e.logs) add(addrOf(l.topics[dir === 'in' ? 1 : 2]), lc(token) === B3TR ? 'B3TR' : 'VOT3', units(l.data), l.meta.blockTimestamp);
    }
    const list = [...by.values()].map((g) => ({ ...g, amt: Math.round(g.amt), first: day(g.first), last: day(g.last) }));
    return { list, truncated };
  })();
  cpMemo.set(key, p);
  return p;
}
// VET is ~0.004 USD and B3TR fell to ~0.001-0.004: rank by rough USD so a
// 1M-VET transfer and a 1M-B3TR transfer compare sensibly.
const usd = (g) => g.amt * (g.token === 'VET' ? 0.02 : 0.03);
const topCp = (list, n, exclude = new Set()) => list.filter((g) => g.who !== ZERO && !exclude.has(g.who)).sort((x, y) => usd(y) - usd(x)).slice(0, n);

const out = { generated: new Date().toISOString(), block: BEST, anchors: {}, pools: [], sellers: [], forward: [], backward: [], firstFunderChains: [], matches: [], vns: [], gasPayers: [] };

// =============== 1. ANCHORS ===============
const G = JSON.parse(await readFile(new URL('./data/genesis-mainnet.json', import.meta.url), 'utf8'));
G.allocations.forEach((a, i) => tag(a, `genesis allocation wallet #${i + 1} (21.05B VET at launch)`));
G.approvers.forEach((x) => tag(x.address, `genesis steering-committee approver: ${x.name}`));
G.authority.forEach((x, i) => { tag(x.endorsor, `genesis authority endorsor #${i + 1} (25M VET at launch)`); tag(x.master, `genesis authority master #${i + 1}`); });
say(`genesis anchors: ${G.allocations.length} allocation, ${G.approvers.length} approvers, ${G.authority.length} authority pairs`);

// 2019 buyback wallet: whoever sent VET to the known thief address.
out.anchors.buyback = await safe('buyback', async () => {
  const v = await vetTransfers({ recipient: THIEF_2019 }, 2000);
  const by = new Map();
  for (const l of v.logs) { const s = lc(l.sender); const g = by.get(s) ?? { from: s, vet: 0, n: 0, first: l.meta.blockTimestamp }; g.vet += units(l.amount); g.n++; by.set(s, g); }
  const list = [...by.values()].sort((a, b) => b.vet - a.vet).map((g) => ({ ...g, vet: Math.round(g.vet), first: day(g.first) }));
  if (list[0]) tag(list[0].from, 'Foundation buyback wallet (2019 hack victim, public record)');
  return list.slice(0, 5);
}, []);
say(`buyback wallet found: ${out.anchors.buyback.length ? 'yes' : 'no'}`);

// Role holders, granters and deployers on every VeBetterDAO / Stargate contract.
const ROLE_NAMES = ['DEFAULT_ADMIN_ROLE', 'UPGRADER_ROLE', 'MINTER_ROLE', 'PAUSER_ROLE', 'GOVERNANCE_ROLE', 'CONTRACTS_ADDRESS_MANAGER_ROLE', 'SETTINGS_MANAGER_ROLE', 'ACTION_SCORE_MANAGER_ROLE', 'ACTION_REGISTRAR_ROLE', 'WHITELISTER_ROLE', 'ROLE_GRANTER', 'DECAY_SETTINGS_MANAGER_ROLE', 'POOL_ADMIN_ROLE', 'NODE_WEIGHT_MANAGER_ROLE', 'TOKEN_MANAGER_ROLE', 'LEVEL_OPERATOR_ROLE', 'MANAGER_ROLE', 'OPERATOR_ROLE', 'EXECUTOR_ROLE', 'PROPOSER_ROLE', 'CANCELLER_ROLE', 'TIMELOCK_ADMIN_ROLE', 'GOVERNOR_FUNCTIONS_SETTINGS_ROLE', 'PROPOSAL_EXECUTOR_ROLE', 'PROPOSAL_STATE_MANAGER_ROLE', 'VOTE_REGISTRAR_ROLE', 'DISTRIBUTOR_ROLE', 'REWARD_ALLOCATOR_ROLE', 'GRANTS_APPROVER_ROLE', 'GRANTS_REJECTOR_ROLE', 'RESET_SIGNALER_ROLE', 'SIGNALER_ROLE', 'APP_ENDORSER_ROLE', 'UPGRADER', 'ADMIN_ROLE', 'STARGATE_NFT_ROLE', 'LEVEL_UPDATER_ROLE', 'MANAGER'];
const ROLE_OF = new Map([[`0x${'0'.repeat(64)}`, 'DEFAULT_ADMIN_ROLE'], ...ROLE_NAMES.map((n) => [keccak256(toBytes(n)), n])]);
const roleContracts = [...Object.entries(MAINNET).map(([k, v]) => [k, lc(v)]), ['stargateNFT', STARGATE], ['nodeManagement', NODE_MGMT]];
out.anchors.roles = [];
out.anchors.deployers = [];
await mapLimit(roleContracts, 4, async ([name, c]) => {
  await safe(`roles ${name}`, async () => {
    const g = await events([{ address: c, topic0: T_ROLE_GRANTED }, { address: c, topic0: T_ROLE_REVOKED }], 5000);
    const state = new Map();
    for (const l of g.logs) {
      const role = ROLE_OF.get(l.topics[1]) ?? l.topics[1].slice(0, 10);
      const acct = addrOf(l.topics[2]), by = addrOf(l.topics[3]);
      const k = `${role}|${acct}`;
      const granted = l.topics[0] === T_ROLE_GRANTED;
      state.set(k, { contract: name, role, account: acct, by, origin: lc(l.meta.txOrigin), current: granted, date: day(l.meta.blockTimestamp) });
    }
    for (const r of state.values()) {
      out.anchors.roles.push(r);
      if (!KNOWN_CONTRACT.has(r.account)) tag(r.account, `${r.current ? '' : 'former '}${r.role} on ${r.contract}`);
      if (!KNOWN_CONTRACT.has(r.by)) tag(r.by, `granted roles on ${r.contract}`);
      if (!KNOWN_CONTRACT.has(r.origin)) tag(r.origin, `sent role txs on ${r.contract}`);
    }
  });
  await safe(`deployer ${name}`, async () => {
    const [l] = await req('/logs/event', { range: { unit: 'block', from: 0, to: BEST }, options: { offset: 0, limit: 1 }, criteriaSet: [{ address: c }], order: 'asc' });
    if (l) { out.anchors.deployers.push({ contract: name, origin: lc(l.meta.txOrigin), date: day(l.meta.blockTimestamp) }); if (!KNOWN_CONTRACT.has(lc(l.meta.txOrigin))) tag(l.meta.txOrigin, `first tx on ${name} (deployer/initialiser)`); }
  });
});
say(`role grants read: ${out.anchors.roles.length} (current: ${out.anchors.roles.filter((r) => r.current).length}); deployers: ${out.anchors.deployers.length}`);

// B3TR multisig owners + everyone who sent a tx that made it emit; timelock callers.
out.anchors.multisig = await safe('multisig', async () => {
  const owners = ((await call(MAINNET.b3trMultiSig, 'getOwners')) ?? []).map(lc);
  owners.forEach((o) => tag(o, 'B3TR multisig owner'));
  const e = await events([{ address: MAINNET.b3trMultiSig }], 5000);
  const origins = new Map();
  for (const l of e.logs) origins.set(lc(l.meta.txOrigin), (origins.get(lc(l.meta.txOrigin)) ?? 0) + 1);
  for (const o of origins.keys()) tag(o, 'signed B3TR multisig txs');
  return { owners, signers: [...origins].map(([a, n]) => ({ address: a, txs: n })) };
}, null);
out.anchors.timelock = await safe('timelock', async () => {
  const e = await events([{ address: MAINNET.timelock }], 5000);
  const origins = new Map();
  for (const l of e.logs) origins.set(lc(l.meta.txOrigin), (origins.get(lc(l.meta.txOrigin)) ?? 0) + 1);
  for (const o of origins.keys()) tag(o, 'sent timelock txs (queue/execute)');
  return [...origins].map(([a, n]) => ({ address: a, txs: n })).sort((a, b) => b.txs - a.txs).slice(0, 30);
}, []);

// Treasury: everything it ever sent (VET, B3TR, VOT3).
out.anchors.treasuryOut = await safe('treasury', async () => {
  const { list } = await counterparties(TREASURY, 'out', 20000);
  const rows = list.sort((a, b) => usd(b) - usd(a)).slice(0, 80);
  for (const r of rows) if (!KNOWN_CONTRACT.has(r.who)) tag(r.who, `received ${r.token} from the DAO treasury`);
  return rows.map((r) => ({ ...r, known: KNOWN_CONTRACT.get(r.who) ?? null }));
}, []);
// Every B3TR mint recipient.
out.anchors.mints = await safe('mints', async () => {
  const e = await events([{ address: MAINNET.b3tr, topic0: T_TRANSFER, topic1: pad(ZERO) }], 20000);
  const by = new Map();
  for (const l of e.logs) { const to = addrOf(l.topics[2]); const g = by.get(to) ?? { to, b3tr: 0, n: 0, first: l.meta.blockTimestamp, origin: lc(l.meta.txOrigin) }; g.b3tr += units(l.data); g.n++; by.set(to, g); }
  const rows = [...by.values()].sort((a, b) => b.b3tr - a.b3tr).map((g) => ({ ...g, b3tr: Math.round(g.b3tr), first: day(g.first), known: KNOWN_CONTRACT.get(g.to) ?? null }));
  for (const r of rows) { if (!r.known) tag(r.to, 'received freshly minted B3TR'); if (!KNOWN_CONTRACT.has(r.origin)) tag(r.origin, 'sent a B3TR mint tx'); }
  return rows;
}, []);
say(`treasury counterparties: ${out.anchors.treasuryOut.length}; B3TR mint recipients: ${out.anchors.mints.length}`);

// Current authority node list (builtin Authority contract).
out.anchors.authorityNow = await safe('authority', async () => {
  const rows = [];
  let m = await call(AUTHORITY, 'first');
  for (let i = 0; m && lc(m) !== ZERO && i < 300; i++) {
    const g = await call(AUTHORITY, 'get', [m]);
    if (g) { rows.push({ master: lc(m), endorsor: lc(g[1]), active: g[3] }); tag(g[1], 'current authority-node endorsor'); }
    m = await call(AUTHORITY, 'next', [m]);
  }
  return rows;
}, []);
say(`current authority nodes listed: ${out.anchors.authorityNow.length}`);

// .vet names the Foundation / VeBetter team would plausibly own.
const GUESS = ['vechain', 'vechainfoundation', 'foundation', 'vechainorg', 'vechainofficial', 'vebetter', 'vebetterdao', 'vbd', 'b3tr', 'b3trtreasury', 'treasury', 'sunny', 'sunnylu', 'sunny-lu', 'stargate', 'veworld', 'vechainthor', 'thor', 'vechainstats', 'vet', 'vtho', 'vechainenergy', 'mugshot', 'ecosystem', 'vechainecosystem', 'marketing', 'liquidity', 'betterswap', 'veswap', 'vexchange', 'hayabusa', 'staking'];
out.vns = await safe('vns', async () => {
  const names = GUESS.map((n) => `${n}.vet`);
  const r = (await call(RESOLVE_UTILS, 'getAddresses', [names])) ?? [];
  const rows = names.map((n, i) => ({ name: n, address: r[i] ? lc(r[i]) : null })).filter((x) => x.address && x.address !== ZERO);
  for (const x of rows) tag(x.address, `.vet ${x.name}`);
  return rows;
}, []);
say(`.vet guesses that resolve: ${out.vns.length}/${GUESS.length}`);

// =============== 2. SELL WINDOW (reuse dumps) ===============
execFileSync('node', ['scripts/dumps.mjs'], { stdio: 'inherit', env: { ...process.env, APP: `dumps:${HOURS}` } });
const D = JSON.parse(await readFile('investigate/out.json', 'utf8'));
const sellers = (D.allSellers ?? []).sort((a, b) => b.b3tr - a.b3tr);
const SELLER = new Map(sellers.map((s) => [s.wallet, s]));
say(`sellers in window: ${sellers.length}`);

// =============== 3. POOLS: who put liquidity in, who pulled it ===============
for (const pool of D.pools ?? []) {
  const row = await safe(`pool`, async () => {
    const [t0, t1, factory] = [await call(pool, 'token0'), await call(pool, 'token1'), await call(pool, 'factory')];
    const s0 = await call(t0, 'symbol'), s1 = await call(t1, 'symbol');
    const e = await events([{ address: pool, topic0: T_MINT }, { address: pool, topic0: T_BURN }], 20000);
    const lp = await events([{ address: pool, topic0: T_TRANSFER, topic1: pad(ZERO) }], 20000);
    const lpTo = new Map(lp.logs.map((l) => [l.meta.txID, addrOf(l.topics[2])]));
    const prov = new Map();
    const recentBurns = [];
    for (const l of e.logs) {
      const isMint = l.topics[0] === T_MINT;
      const a0 = units('0x' + l.data.slice(2, 66)), a1 = units('0x' + l.data.slice(66, 130));
      const who = lc(l.meta.txOrigin);
      const g = prov.get(who) ?? { who, lpTo: new Set(), adds: 0, removes: 0, add0: 0, add1: 0, rem0: 0, rem1: 0, first: l.meta.blockTimestamp, last: 0 };
      if (isMint) { g.adds++; g.add0 += a0; g.add1 += a1; if (lpTo.get(l.meta.txID)) g.lpTo.add(lpTo.get(l.meta.txID)); } else { g.removes++; g.rem0 += a0; g.rem1 += a1; }
      g.last = l.meta.blockTimestamp;
      prov.set(who, g);
      if (!isMint && l.meta.blockTimestamp > best.timestamp - 14 * 86400) recentBurns.push({ who, at: new Date(l.meta.blockTimestamp * 1000).toISOString().slice(0, 16), [s0]: Math.round(a0), [s1]: Math.round(a1) });
    }
    if (!e.logs.length) for (const l of lp.logs) {
      const who = lc(l.meta.txOrigin);
      const g = prov.get(who) ?? { who, lpTo: new Set(), adds: 0, removes: 0, add0: 0, add1: 0, rem0: 0, rem1: 0, first: l.meta.blockTimestamp, last: 0 };
      g.adds++; g.lpTo.add(addrOf(l.topics[2])); g.add0 += units(l.data); g.last = l.meta.blockTimestamp; prov.set(who, g);
    }
    const providers = [...prov.values()].map((g) => ({ ...g, lpTo: [...g.lpTo], first: day(g.first), last: day(g.last), add0: Math.round(g.add0), add1: Math.round(g.add1), rem0: Math.round(g.rem0), rem1: Math.round(g.rem1) }))
      .sort((a, b) => (b.add0 + b.add1) - (a.add0 + a.add1));
    providers.slice(0, 15).forEach((p, i) => tag(p.who, `liquidity provider #${i + 1} in ${s0}/${s1} pool (first add ${p.first})`));
    if (providers[0]) tag(providers[0].who, `FIRST/LARGEST liquidity seeder of ${s0}/${s1}`);
    const firstAdd = e.logs.find((l) => l.topics[0] === T_MINT);
    if (firstAdd) tag(firstAdd.meta.txOrigin, `created liquidity in ${s0}/${s1} (very first add, ${day(firstAdd.meta.blockTimestamp)})`);
    return { pool, pair: `${s0}/${s1}`, factory: factory ? lc(factory) : null, events: e.logs.length, truncated: e.truncated, firstAdd: firstAdd ? { who: lc(firstAdd.meta.txOrigin), date: day(firstAdd.meta.blockTimestamp) } : null, providers: providers.slice(0, 40), providerCount: providers.length, recentBurns };
  }, null);
  if (row) { out.pools.push(row); say(`pool ${row.pair}: ${row.providerCount} liquidity wallets, ${row.events} add/remove events, ${row.recentBurns.length} removals in the last 14 days`); }
}

// =============== 4. FORWARD from the strongest anchors ===============
// Weak anchors (endorsors/masters, role txs by contracts) are labels only;
// walk from the ones that are Foundation by public record.
const STRONG = new Set([
  ...G.allocations.map(lc), ...G.approvers.map((x) => x.address),
  ...out.anchors.buyback.slice(0, 1).map((x) => x.from),
  ...(out.anchors.multisig?.owners ?? []), ...(out.anchors.multisig?.signers ?? []).map((x) => x.address),
  ...out.anchors.roles.filter((r) => r.role === 'DEFAULT_ADMIN_ROLE' || r.role === 'UPGRADER_ROLE').map((r) => r.account),
  ...out.anchors.deployers.map((d) => d.origin),
  ...out.anchors.treasuryOut.filter((r) => !r.known).slice(0, 25).map((r) => r.who),
  ...out.pools.flatMap((p) => [p.firstAdd?.who, ...p.providers.slice(0, 5).map((x) => x.who)]).filter(Boolean),
  ...out.vns.map((x) => x.address),
].map(lc).filter((a) => a !== ZERO && !KNOWN_CONTRACT.has(a)));
say(`strong anchors to walk forward: ${STRONG.size}`);
const FWD = new Map(); // addr -> path (array of {from,to,token,amt})
for (const a of STRONG) FWD.set(a, []);
let frontier = [...STRONG];
for (let hop = 1; hop <= 2; hop++) {
  const next = [];
  await mapLimit(frontier, 6, async (a) => {
    const f = await safe('facts', () => factsOf(a), null);
    if (!f || (f.hub && !STRONG.has(a))) return; // don't walk through exchanges / contracts
    const { list } = await safe('cp out', () => counterparties(a, 'out', 10000), { list: [] });
    for (const g of topCp(list, hop === 1 ? 12 : 6)) {
      if (KNOWN_CONTRACT.has(g.who) || FWD.has(g.who)) continue;
      FWD.set(g.who, [...FWD.get(a), { from: a, to: g.who, token: g.token, amt: g.amt, first: g.first, last: g.last }]);
      next.push(g.who);
    }
  });
  frontier = next;
  say(`forward hop ${hop}: +${next.length} wallets (total ${FWD.size})`);
}

// =============== 5. BACKWARD from the sellers ===============
const BIG = sellers.filter((s) => s.b3tr >= 100000).slice(0, 40);
say(`sellers ≥100k B3TR to trace back: ${BIG.length}`);
const BWD = new Map(); // addr -> path back to a seller
for (const s of BIG) BWD.set(s.wallet, []);
frontier = BIG.map((s) => s.wallet);
for (let hop = 1; hop <= 3; hop++) {
  const next = [];
  await mapLimit(frontier, 6, async (a) => {
    const f = await safe('facts', () => factsOf(a), null);
    if (!f || (f.hub && hop > 1)) return;
    const { list } = await safe('cp in', () => counterparties(a, 'in', 5000), { list: [] });
    const picks = topCp(list, hop === 1 ? 8 : hop === 2 ? 5 : 3);
    if (f.firstFunder && !picks.some((p) => p.who === f.firstFunder.from)) picks.push({ who: f.firstFunder.from, token: 'VET', amt: f.firstFunder.vet, first: f.firstFunder.date, last: f.firstFunder.date, firstFunder: true });
    for (const g of picks) {
      if (KNOWN_CONTRACT.has(g.who) || BWD.has(g.who) || g.who === ZERO) continue;
      BWD.set(g.who, [{ from: g.who, to: a, token: g.token, amt: g.amt, first: g.first, last: g.last, firstFunder: !!g.firstFunder }, ...BWD.get(a)]);
      next.push(g.who);
    }
  });
  frontier = next;
  say(`backward hop ${hop}: +${next.length} wallets (total ${BWD.size})`);
}
// First-funder chains: follow "who first sent this wallet VET" up to 15 hops.
await mapLimit(BIG.slice(0, 25), 4, async (s) => {
  const chain = [];
  let a = s.wallet;
  for (let i = 0; i < 15; i++) {
    const f = await safe('facts', () => factsOf(a), null);
    if (!f?.firstFunder) break;
    const n = f.firstFunder.from;
    const nf = await safe('facts', () => factsOf(n), null);
    chain.push({ from: n, date: f.firstFunder.date, vet: f.firstFunder.vet, hub: !!nf?.hub, labels: [...(LABELS.get(n) ?? [])] });
    if (nf?.hub || LABELS.has(n) || chain.filter((c) => c.from === n).length > 1) break;
    a = n;
  }
  out.firstFunderChains.push({ seller: s.wallet, sold: s.b3tr, chain });
});

// =============== 6. WHERE THEY MEET ===============
const nodes = new Set([...BWD.keys()]);
for (const a of nodes) {
  const back = BWD.get(a);
  const direct = LABELS.get(a);
  const fwd = FWD.get(a);
  if (!direct && !fwd) continue;
  out.matches.push({ wallet: a, isSeller: SELLER.has(a), sold: SELLER.get(a)?.b3tr ?? 0, labels: [...(direct ?? [])], anchorPath: fwd ?? null, sellerPath: back, hops: back.length + (fwd?.length ?? 0) });
}
// Also: any anchor-labelled wallet that sold at all in the window (not just ≥100k).
for (const s of sellers) {
  if (LABELS.has(s.wallet) && !out.matches.some((m) => m.wallet === s.wallet)) out.matches.push({ wallet: s.wallet, isSeller: true, sold: s.b3tr, labels: [...LABELS.get(s.wallet)], anchorPath: null, sellerPath: [], hops: 0 });
  else if (FWD.has(s.wallet) && !out.matches.some((m) => m.wallet === s.wallet)) out.matches.push({ wallet: s.wallet, isSeller: true, sold: s.b3tr, labels: [], anchorPath: FWD.get(s.wallet), sellerPath: [], hops: FWD.get(s.wallet).length });
}
out.matches.sort((a, b) => a.hops - b.hops || b.sold - a.sold);
say(`meeting points between anchors and sellers: ${out.matches.length} (direct seller hits: ${out.matches.filter((m) => m.isSeller).length})`);

// Who paid the gas on the top sellers' sell transactions (fee delegation).
await mapLimit(BIG.slice(0, 25), 4, async (s) => {
  if (!s.tx) return;
  const r = await safe('receipt', () => req(`/transactions/${s.tx}/receipt`), null);
  if (r) out.gasPayers.push({ seller: s.wallet, gasPayer: lc(r.gasPayer), self: lc(r.gasPayer) === s.wallet });
});

// Names + facts for everything we report.
const report = new Set([
  ...out.matches.flatMap((m) => [m.wallet, ...(m.anchorPath ?? []).flatMap((p) => [p.from, p.to]), ...m.sellerPath.flatMap((p) => [p.from, p.to])]),
  ...STRONG, ...out.firstFunderChains.flatMap((c) => c.chain.map((x) => x.from)), ...out.gasPayers.map((g) => g.gasPayer),
  ...out.pools.flatMap((p) => p.providers.slice(0, 15).map((x) => x.who)),
]);
const list = [...report];
const names = new Map();
for (let i = 0; i < list.length; i += 100) {
  const r = (await safe('names', () => call(RESOLVE_UTILS, 'getNames', [list.slice(i, i + 100)]), [])) ?? [];
  list.slice(i, i + 100).forEach((a, j) => { if (r[j]) names.set(a, r[j]); });
}
out.wallets = {};
await mapLimit(list, 6, async (a) => {
  const f = await safe('facts', () => factsOf(a), null);
  const b3 = await safe('b3', () => call(MAINNET.b3tr, 'balanceOf', [a]), null);
  out.wallets[a] = { name: names.get(a) ?? null, labels: [...(LABELS.get(a) ?? [])], ...(f ?? {}), b3tr: b3 != null ? Math.round(units(b3)) : null, soldInWindow: SELLER.get(a)?.b3tr ?? 0 };
});
out.anchors.labelled = LABELS.size;
out.sellWindowHours = HOURS;
out.dumps = { pools: D.pools, top: D.top };
await mkdir('investigate', { recursive: true });
await writeFile('investigate/out.json', JSON.stringify(out));
say(`done: ${LABELS.size} labelled anchor wallets, ${FWD.size} forward, ${BWD.size} backward, ${out.matches.length} meeting points, ${calls} node calls`);
