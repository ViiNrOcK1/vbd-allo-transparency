// Handover check (workflow handover-check.yml): re-reads from mainnet the
// figures behind the Foundation-handover discussion — DAO treasury and its
// income, who holds the admin / upgrade / pause roles on the core VeBetterDAO
// contracts, the B3TR DEX pools and who owns the main pool's liquidity.
// Public data only; prints CHECK lines to the Actions log.
//
//   node scripts/handover-check.mjs

const NODE = 'https://mainnet.vechain.org';
const B3TR = '0x5ef79995fe8a89e0812330e4378eb2660cede699';
const TREASURY = '0xd5903bcc66e439c753e525f8af2fec7be2429593';
const REWARDS_POOL = '0x6bee7ddab6c99d5b2af0554eaea484ce18f52631';
const EMISSIONS = '0xdf94739bd169c84fe6478d8420bb807f1f47b135';
const SAFE = '0xcc35ec4d631f6acf9a54dd4f2d1d0e247cee6290';
const TIMELOCK = '0x7b7eaf620d88e38782c6491d7ce0b8d8cf3227e4';
const UPGRADER_EOA = '0x79babd6d2e4296a4b16c9e942b2969a578c8945d';
const MAIN_POOL = '0xe4a763c9e9dc998d410ab998f994aa3a0c293e58';
const POOLS = [
  MAIN_POOL,
  '0xf58988bddd1b0b9070aead5f41dcc6bb6ebdb1ce',
  '0xc6de3b8e4a9bf4a6756e60f5cb6705cb7d3c1649',
  '0x3fb3cacb2194ceb1c1a13f460e01be0b22c49c05',
  '0x4d8afaa91a870fec32e70aaa7be1c1b264994086',
  '0x02bd3b2af4947feff5511ae343ec709e409803ad',
  '0x7e8cc3b6cff4ac94e35e68c602a9f166ed1e9b33',
  '0xb2e4fc26e1ce8bd223559b4e82c4c136c4051277',
];
const CONTRACTS = {
  B3TR: B3TR,
  VOT3: '0x76ca782b59c74d088c7d2cce2f211bc00836c602',
  XAllocationPool: '0x4191776f05f4be4848d3f4d587345078b439c7d3',
  X2EarnApps: '0x8392b7ccc763db03b47afcd8e8f5e24f9cf0554d',
  X2EarnRewardsPool: REWARDS_POOL,
  Treasury: TREASURY,
  DBAPool: '0x98c1d097c39969bb5de754266f60d22bd105b368',
  VoterRewards: '0x838a33af756a6366f93e201423e1425f67ec0fa7',
  Emissions: EMISSIONS,
  B3TRGovernor: '0x1c65c25fabe2fc1bcb82f253fa0c916a322f777c',
  GrantsManager: '0x055d20914657834c914d7c44bf65b566ab4b45a2',
  Timelock: TIMELOCK,
  VeBetterPassport: '0x35a267671d8edd607b2056a9a13e7ba7cf53c8b3',
  XAllocationVoting: '0x89a00bb0947a30ff95beef77a66aede3842fe5b7',
  GalaxyMember: '0x93b8cd34a7fc4f53271b9011161f7a2b5fea9d1f',
};
const ROLES = {
  ADMIN: '0x' + '0'.repeat(64),
  UPGRADER: '0x189ab7a9244df0848122154315af71fe140f3db0fe014031783b0946b8c9d2e3',
  PAUSER: '0x65d7a28e3265b37a6474929f336521b332c1681b933f6cb9f3376673440d862a',
};
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

const pad = (a) => a.toLowerCase().replace(/^0x/, '').padStart(64, '0');
const units = (wei) => Number(BigInt(wei) / 10n ** 15n) / 1000;
const fmt = (n) => Math.round(n).toLocaleString('en-US');

async function post(path, body) {
  const r = await fetch(`${NODE}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}
async function call(to, data) {
  const [r] = await post('/accounts/*', { clauses: [{ to, value: '0x0', data }] });
  if (r.reverted) return null;
  return r.data;
}
const word = (hex, i) => BigInt('0x' + hex.slice(2 + i * 64, 2 + (i + 1) * 64));
const balanceOf = async (token, who) => units(word(await call(token, '0x70a08231' + pad(who)), 0));
const hasRole = async (c, role, who) => {
  const d = await call(c, '0x91d14854' + pad(role) + pad(who));
  return d ? word(d, 0) === 1n : null;
};

async function main() {
  const best = await fetch(`${NODE}/blocks/best`).then((r) => r.json());
  console.log(`CHECK block ${best.number} ${new Date(best.timestamp * 1000).toISOString()}`);

  let summary = null;
  try {
    summary = await fetch('https://allocations.b3trbeach.org/data/summary.json').then((r) => r.json());
  } catch {}
  const b3trUsd = summary?.market?.priceNow ?? null;
  const vetDays = summary?.prices?.vetUsd ?? {};
  const vetUsd = Number(vetDays[Object.keys(vetDays).sort().pop()] ?? NaN);
  console.log(`CHECK price B3TR $${b3trUsd} VET $${vetUsd} (tracker ${summary?.generatedAt})`);

  // Treasury and its income.
  const tB3tr = await balanceOf(B3TR, TREASURY);
  const tAcc = await fetch(`${NODE}/accounts/${TREASURY}`).then((r) => r.json());
  console.log(`CHECK treasury ${fmt(tB3tr)} B3TR ($${fmt(tB3tr * b3trUsd)}) + ${fmt(units(tAcc.balance))} VET`);
  const cycle = word(await call(EMISSIONS, '0xbe26ed7f'), 0);
  const c = '0x' + cycle.toString(16);
  const xa = units(word(await call(EMISSIONS, '0x273364ef' + pad(c)), 0));
  const v2e = units(word(await call(EMISSIONS, '0x3542e903' + pad(c)), 0));
  const tr = units(word(await call(EMISSIONS, '0xeb358534' + pad(c)), 0));
  const total = xa + v2e + tr;
  console.log(`CHECK emissions cycle ${cycle}: xAlloc ${fmt(xa)} vote2earn ${fmt(v2e)} treasury ${fmt(tr)} (${((100 * tr) / total).toFixed(2)}% of ${fmt(total)}) per cycle`);
  for (const k of [cycle + 12n, cycle + 26n, cycle + 52n]) {
    const d = await call(EMISSIONS, '0xeb358534' + pad('0x' + k.toString(16)));
    console.log(`CHECK treasury emission cycle ${k}: ${d ? fmt(units(word(d, 0))) : 'not readable ahead of time'}`);
  }
  console.log(`CHECK rewards pool ${fmt(await balanceOf(B3TR, REWARDS_POOL))} B3TR`);

  // Roles, read with hasRole() on each contract.
  for (const [who, label] of [[SAFE, 'Safe'], [TIMELOCK, 'Timelock'], [UPGRADER_EOA, 'EOA 0x79babd']]) {
    const held = { ADMIN: [], UPGRADER: [], PAUSER: [] };
    for (const [name, addr] of Object.entries(CONTRACTS)) {
      for (const [r, h] of Object.entries(ROLES)) if (await hasRole(addr, h, who)) held[r].push(name);
    }
    console.log(`CHECK roles ${label}: ADMIN ${held.ADMIN.length} [${held.ADMIN.join(',')}] | UPGRADER ${held.UPGRADER.length} [${held.UPGRADER.join(',')}] | PAUSER ${held.PAUSER.length} [${held.PAUSER.join(',')}]`);
  }
  const owners = await call(SAFE, '0xa0e67e2b');
  const threshold = await call(SAFE, '0xe75235b8');
  if (owners) {
    const n = Number(word(owners, 1));
    const list = Array.from({ length: n }, (_, i) => '0x' + owners.slice(2 + (2 + i) * 64 + 24, 2 + (3 + i) * 64));
    console.log(`CHECK safe threshold ${threshold ? word(threshold, 0) : '?'} of ${n}: ${list.join(', ')}`);
  }

  // DEX pools: B3TR and the other side.
  let poolB3tr = 0;
  for (const p of POOLS) {
    const t0 = await call(p, '0x0dfe1681');
    const t1 = await call(p, '0xd21220a7');
    const a0 = t0 ? '0x' + t0.slice(26) : null;
    const a1 = t1 ? '0x' + t1.slice(26) : null;
    const other = [a0, a1].find((x) => x && x !== B3TR);
    const b = await balanceOf(B3TR, p);
    const o = other ? await balanceOf(other, p) : 0;
    poolB3tr += b;
    console.log(`CHECK pool ${p} B3TR ${fmt(b)} other ${other} ${fmt(o)}`);
  }
  const mainB3tr = await balanceOf(B3TR, MAIN_POOL);
  console.log(`CHECK pools total B3TR ${fmt(poolB3tr)}; main pool share ${((100 * mainB3tr) / poolB3tr).toFixed(1)}%`);

  // Main pool LP holders.
  const bal = {};
  for (let offset = 0; ; offset += 1000) {
    const page = await post('/logs/event', { range: { unit: 'block', from: 0, to: 2 ** 32 - 1 }, options: { offset, limit: 1000 }, criteriaSet: [{ address: MAIN_POOL, topic0: TRANSFER }], order: 'asc' });
    for (const e of page) {
      const f = '0x' + e.topics[1].slice(26);
      const t = '0x' + e.topics[2].slice(26);
      const v = BigInt(e.data);
      bal[f] = (bal[f] ?? 0n) - v;
      bal[t] = (bal[t] ?? 0n) + v;
    }
    if (page.length < 1000) break;
  }
  const supply = word(await call(MAIN_POOL, '0x18160ddd'), 0);
  const top = Object.entries(bal).filter(([, v]) => v > 0n).sort((a, b) => (b[1] > a[1] ? 1 : -1)).slice(0, 5);
  console.log(`CHECK main pool LP top 5: ${top.map(([a, v]) => `${a} ${(Number((v * 10000n) / supply) / 100).toFixed(2)}%`).join(' | ')}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
