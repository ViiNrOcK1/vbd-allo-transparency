// How much of what a team's wallets sold or sent away was VeBetterDAO money
// (Vinny, 2026-12-12: "my BaTOG is personal; if nothing touches it from B3TR
// Beach it shouldn't show"; #BEASTMODE: "it's mixing in private wallet
// transactions").
//
// Every B3TR in a team wallet is either APP money (the team share of an
// allocation, anything from the app's rewards pool, grants / DAO) or the
// wallet's OWN (bought, voter rewards, sent in by other wallets). The
// wallets' history is replayed in time order and each balance keeps its mix:
//
//   - a sale uses B3TR the wallet bought itself first (its own trading),
//     then the rest of its balance in proportion;
//   - B3TR sent back to the rewards pool / DAO comes out of the app part
//     first (that's the app's money going home);
//   - anything else that leaves takes its mix with it: to VOT3 or into a
//     pool's liquidity (and comes back the same way), to another team wallet,
//     back to the rewards pool / DAO, or to an outside wallet (and if that
//     wallet sends B3TR back, it comes back with the same mix);
//   - B3TR forwarded by a wallet that got a grant counts as app money.
//
// The app part of the sales and of the transfers to outside wallets is what
// the tracker shows as team money. B3TR is interchangeable, so the mix is an
// estimate; it's the fair one: nothing personal is counted as the app's, and
// app money can't disappear by being moved around first.

const W = (v) => Number(BigInt(v) / 10n ** 12n) / 1e6;
const APP_IN = new Set(['allocation', 'pool_withdrawal', 'grants_dao']);
const RETURNED = new Set(['rewards_pool', 'to_dao', 'vbd_contract']);

function take(bal, amount) {
  // Remove `amount` from a {app, own} balance in proportion; a shortfall
  // (history we can't see) is the wallet's own.
  const total = bal.app + bal.own;
  if (total <= 0 || amount <= 0) return { app: 0, own: Math.max(0, amount) };
  const t = Math.min(amount, total);
  const app = (bal.app * t) / total;
  const own = t - app;
  bal.app -= app;
  bal.own -= own;
  return { app, own: own + (amount - t) };
}

/**
 * @param {string[]} myWallets lower-case team wallets of the app (group)
 * @param {Record<string, {inflows?: any[], outflows: any[]}>} wallets flows by wallet (value: bigint wei, at: seconds, kind, from/to)
 * @param {Record<string, any>} grantsTo addresses that got a grant
 */
export function appMoneyFlow(myWallets, wallets, grantsTo = {}) {
  const group = new Set(myWallets.map((w) => w.toLowerCase()));
  const events = [];
  for (const w of group) {
    const f = wallets[w];
    if (!f) continue;
    for (const x of f.inflows ?? []) if (x.kind !== 'internal') events.push({ at: x.at ?? 0, o: 0, w, dir: 'in', kind: x.kind, cp: String(x.from ?? '').toLowerCase(), v: W(x.value) });
    for (const x of f.outflows ?? []) events.push({ at: x.at ?? 0, o: 1, w, dir: 'out', kind: x.kind, cp: String(x.to ?? '').toLowerCase(), v: W(x.value) });
  }
  events.sort((a, b) => a.at - b.at || a.o - b.o);
  const bal = new Map([...group].map((w) => [w, { app: 0, own: 0, bought: 0 }]));
  const vot3 = { app: 0, own: 0 };
  // VOT3 granted straight to a team wallet is app money once unstaked.
  for (const w of group) if (grantsTo[w]?.vot3) vot3.app += W(grantsTo[w].vot3);
  const lp = { app: 0, own: 0 };
  const outside = new Map(); // counterparty → {app, own} it got from the team
  const sentTo = new Map(); // counterparty → {app, all} sent (other_wallet), net of what came back
  let sold = 0;
  let resold = 0;
  let soldApp = 0;
  for (const e of events) {
    const b = bal.get(e.w);
    if (e.dir === 'in') {
      if (APP_IN.has(e.kind)) b.app += e.v;
      else if (e.kind === 'bought') b.bought += e.v;
      else if (e.kind === 'from_vot3') { const t = take(vot3, e.v); b.app += t.app; b.own += t.own; }
      else if (e.kind === 'lp_removed') { const t = take(lp, e.v); b.app += t.app; b.own += t.own; }
      else if ((e.kind === 'other_wallet' || e.kind === 'other_contract') && outside.has(e.cp)) {
        const t = take(outside.get(e.cp), e.v);
        b.app += t.app;
        b.own += t.own;
        const s = sentTo.get(e.cp);
        if (s) { s.app = Math.max(0, s.app - t.app); s.all = Math.max(0, s.all - e.v); }
      } else if ((e.kind === 'other_wallet' || e.kind === 'other_contract') && grantsTo[e.cp]) b.app += e.v;
      else b.own += e.v;
      continue;
    }
    // Out. A sale uses what the wallet bought itself first.
    if (e.kind === 'sold') {
      const fromBought = Math.min(b.bought, e.v);
      b.bought -= fromBought;
      const t = take(b, e.v - fromBought);
      sold += e.v;
      resold += fromBought;
      soldApp += t.app;
      continue;
    }
    // Everything else: bought B3TR leaving another way becomes plain own.
    if (b.bought > 0) { b.own += b.bought; b.bought = 0; }
    // Money sent back to VeBetterDAO (rewards pool, DAO) is the app's money
    // going home: it comes out of the app part first (#BEASTMODE put 10.7k
    // of its 16k back into its rewards pool).
    if (RETURNED.has(e.kind)) {
      const a = Math.min(b.app, e.v);
      b.app -= a;
      if (e.v > a) take(b, e.v - a);
      continue;
    }
    const t = take(b, e.v);
    if (e.kind === 'vot3') { vot3.app += t.app; vot3.own += t.own; }
    else if (e.kind === 'liquidity') { lp.app += t.app; lp.own += t.own; }
    else if (e.kind === 'internal' && bal.has(e.cp)) { const r = bal.get(e.cp); r.app += t.app; r.own += t.own; }
    else if (RETURNED.has(e.kind)) { /* back to VeBetterDAO: gone */ }
    else {
      const o = outside.get(e.cp) ?? outside.set(e.cp, { app: 0, own: 0 }).get(e.cp);
      o.app += t.app;
      o.own += t.own;
      if (e.kind === 'other_wallet') {
        const s = sentTo.get(e.cp) ?? sentTo.set(e.cp, { app: 0, all: 0 }).get(e.cp);
        s.app += t.app;
        s.all += e.v;
      }
    }
  }
  let otherAll = 0;
  let otherApp = 0;
  for (const s of sentTo.values()) { otherAll += s.all; otherApp += s.app; }
  const appNow = [...bal.values()].reduce((x, b) => x + b.app, 0) + vot3.app + lp.app;
  return {
    sold, resold, soldApp, otherAll, otherApp, appNow,
    share: { sold: sold - resold > 0 ? Math.min(1, soldApp / (sold - resold)) : 1, other: otherAll > 0 ? Math.min(1, otherApp / otherAll) : 1 },
  };
}
