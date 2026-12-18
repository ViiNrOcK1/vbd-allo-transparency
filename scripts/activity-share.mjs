// Activity share check (workflow activity-share.yml): samples evenly spaced
// blocks between two dates and counts how many transactions touch VeBetterDAO,
// two ways: (a) any clause to, or event from, X2EarnRewardsPool / B3TR / VOT3
// (GreenAmbassador's method), (b) reward payouts only (an event from
// X2EarnRewardsPool). Reverted transactions are reported separately.
//
//   node scripts/activity-share.mjs <fromISO> <toISO> <samples>
const NODE = 'https://mainnet.vechain.org';
const POOL = '0x6bee7ddab6c99d5b2af0554eaea484ce18f52631';
const SET = new Set([POOL, '0x5ef79995fe8a89e0812330e4378eb2660cede699', '0x76ca782b59c74d088c7d2cce2f211bc00836c602']);
const [from = '2026-12-01T00:00:00Z', to = '2026-12-17T00:00:00Z', samples = '2000'] = process.argv.slice(2);
const get = (p) => fetch(NODE + p).then((r) => r.json());
const best = await get('/blocks/best');
const tsToBlock = (ts) => Math.round(best.number - (best.timestamp - ts) / 10);
const b0 = tsToBlock(Date.parse(from) / 1000);
const b1 = tsToBlock(Date.parse(to) / 1000);
const n = Number(samples);
const c = { blocks: 0, empty: 0, tx: 0, reverted: 0, vbd: 0, vbdOk: 0, pay: 0, payOk: 0, clauses: 0, vbdClauses: 0 };
const nums = Array.from({ length: n }, (_, i) => Math.round(b0 + ((b1 - b0) * i) / (n - 1)));
for (let i = 0; i < nums.length; i += 20) {
  const blocks = await Promise.all(nums.slice(i, i + 20).map((b) => get(`/blocks/${b}?expanded=true`)));
  for (const b of blocks) {
    if (!b) continue;
    c.blocks++;
    if (!b.transactions.length) c.empty++;
    for (const tx of b.transactions) {
      c.tx++;
      if (tx.reverted) c.reverted++;
      const tos = tx.clauses.map((x) => (x.to || '').toLowerCase());
      const evs = (tx.outputs || []).flatMap((o) => o.events.map((e) => e.address.toLowerCase()));
      c.clauses += tx.clauses.length;
      const vbd = tos.some((a) => SET.has(a)) || evs.some((a) => SET.has(a));
      const pay = evs.includes(POOL) || tos.includes(POOL);
      if (vbd) { c.vbd++; if (!tx.reverted) c.vbdOk++; c.vbdClauses += tx.clauses.length; }
      if (pay) { c.pay++; if (!tx.reverted) c.payOk++; }
    }
  }
}
const pct = (a, b) => ((100 * a) / b).toFixed(1) + '%';
console.log(`SHARE ${from} → ${to} blocks ${b0}-${b1}, sampled ${c.blocks} (${c.empty} empty)`);
console.log(`SHARE tx ${c.tx} (${c.reverted} reverted) | VBD activity ${c.vbd} = ${pct(c.vbd, c.tx)} | reward payouts ${c.pay} = ${pct(c.pay, c.tx)}`);
console.log(`SHARE excluding reverted: VBD ${pct(c.vbdOk, c.tx - c.reverted)} | payouts ${pct(c.payOk, c.tx - c.reverted)}`);
console.log(`SHARE by clauses: VBD ${pct(c.vbdClauses, c.clauses)} of ${c.clauses} clauses; tx/day ≈ ${Math.round((c.tx / c.blocks) * 8640)}`);
