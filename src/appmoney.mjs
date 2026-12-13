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
//   - B3TR forwarded by a wallet that got a grant counts as app money;
//   - B3TR paid in by contracts (lottery, subscriptions, payments) is app
//     INCOME, kept as its own third kind and shown apart.
//
// The app part of the sales and of the transfers to outside wallets is what
// the tracker shows as team money. B3TR is interchangeable, so the mix is an
// estimate; it's the fair one: nothing personal is counted as the app's, and
// app money can't disappear by being moved around first.

const W = (v) => Number(BigInt(v) / 10n ** 12n) / 1e6;
const APP_IN = new Set(['allocation', 'pool_withdrawal', 'grants_dao']);
const RETURNED = new Set(['rewards_pool', 'to_dao', 'vbd_contract']);
const PARTS = ['app', 'rev', 'own'];
// Staking / vault tokens: B3TR that comes back from them is the wallet's own
// deposit (or its yield), not income. veB3TR = veDelegate's token; jB3TR =
// Juicy Finance's vault (vechainstats labels, 2026-12-12).
export const VAULTS = new Set([
  '0x420dfe6b7bc605ce61e9839c8c0e745870a6cde0', // veB3TR (veDelegate)
  '0xb787c2c32f72ece0948930db49211147dfeb81f3', // Juicy Vechain B3TR (jVechainB3TR)
]);
// veDelegate wallet clones are one person's vault: B3TR from them is that
// person's own. Prefixes as labelled on vechainstats (2026-12-12).
const VAULT_PREFIXES = ['0xc5c79bd2', '0xa415b724'];
const isVault = (a) => VAULTS.has(a) || VAULT_PREFIXES.some((p) => a.startsWith(p));
const mix = () => ({ app: 0, rev: 0, own: 0 });
const addMix = (to, m) => { for (const k of PARTS) to[k] += m[k]; };

function take(bal, amount) {
  // Remove `amount` from an {app, rev, own} balance in proportion; a
  // shortfall (history we can't see) is the wallet's own.
  const total = bal.app + bal.rev + bal.own;
  const out = mix();
  if (amount <= 0) return out;
  if (total <= 0) { out.own = amount; return out; }
  const t = Math.min(amount, total);
  for (const k of PARTS) { out[k] = (bal[k] * t) / total; bal[k] -= out[k]; }
  out.own += amount - t;
  return out;
}

/**
 * Three kinds of B3TR in a team's wallets (Vinny, 2026-12-12: app revenue
 * "has to be separated in a way it doesn't skew the numbers"):
 *   app — VeBetterDAO money: team share of allocations, the app's rewards
 *         pool, grants / DAO. This is what the tracker counts as team money.
 *   rev — app income: B3TR paid in by contracts that aren't DEX pools or
 *         routers (lottery tickets, subscriptions, payment contracts).
 *         Shown apart, never mixed into team money.
 *   own — everything else: bought, voter rewards, sent in by other wallets.
 * Payments users send straight from their own wallets can't be told apart
 * from a team member's personal money, so they are 'own'.
 * @param {string[]} myWallets lower-case team wallets of the app (group)
 * @param {Record<string, {inflows?: any[], outflows: any[]}>} wallets flows by wallet (value: bigint wei, at: seconds, kind, from/to)
 * @param {Record<string, any>} grantsTo addresses that got a grant
 * @param {Set<string>} notIncome contracts whose B3TR is never app income (shared by several apps)
 */
export function appMoneyFlow(myWallets, wallets, grantsTo = {}, notIncome = new Set(), opts = {}) {
  // The rewards pool pays both team withdrawals and user rewards. With
  // `withdrawalKeys` (wallet|time|wei of each TeamWithdrawal) a pool transfer
  // that isn't a withdrawal is a reward the wallet earned as a user: app
  // money only in the share paid by this app itself (`ownRewardShare`), the
  // rest is the wallet's own (B3TR BEACH: 8.9k B3TR earned using other apps).
  const wk = opts.withdrawalKeys ?? null;
  const ownShare = opts.ownRewardShare ?? {};
  const group = new Set(myWallets.map((w) => w.toLowerCase()));
  const events = [];
  for (const w of group) {
    const f = wallets[w];
    if (!f) continue;
    for (const x of f.inflows ?? []) {
      if (x.kind === 'internal') continue;
      let kind = x.kind;
      if (kind === 'pool_withdrawal' && wk && !wk.has(`${w}|${x.at}|${x.value}`)) kind = 'pool_reward';
      events.push({ at: x.at ?? 0, o: 0, w, dir: 'in', kind, cp: String(x.from ?? '').toLowerCase(), v: W(x.value) });
    }
    for (const x of f.outflows ?? []) events.push({ at: x.at ?? 0, o: 1, w, dir: 'out', kind: x.kind, cp: String(x.to ?? '').toLowerCase(), v: W(x.value) });
  }
  events.sort((a, b) => a.at - b.at || a.o - b.o);
  const bal = new Map([...group].map((w) => [w, { ...mix(), bought: 0 }]));
  const vot3 = mix();
  // VOT3 granted straight to a team wallet is app money once unstaked.
  let vot3Granted = 0;
  for (const w of group) if (grantsTo[w]?.vot3) { vot3.app += W(grantsTo[w].vot3); vot3Granted += W(grantsTo[w].vot3); }
  const lp = mix();
  const outside = new Map(); // counterparty → mix it got from the team
  const sentTo = new Map(); // counterparty → {app, rev, all} sent to it (other_wallet), net of what came back
  let sold = 0;
  let resold = 0;
  const soldMix = mix();
  let appInTotal = 0;
  let grantForwarded = 0;
  let returnedTotal = 0;
  for (const e of events) {
    const b = bal.get(e.w);
    if (e.dir === 'in') {
      if (APP_IN.has(e.kind)) { b.app += e.v; appInTotal += e.v; }
      else if (e.kind === 'pool_reward') { const k = Math.min(1, ownShare[e.w] ?? 0); b.app += e.v * k; appInTotal += e.v * k; b.own += e.v * (1 - k); }
      else if (e.kind === 'bought') b.bought += e.v;
      else if (e.kind === 'from_vot3') addMix(b, take(vot3, e.v));
      else if (e.kind === 'lp_removed') addMix(b, take(lp, e.v));
      else if ((e.kind === 'other_wallet' || e.kind === 'other_contract') && outside.has(e.cp)) {
        // Coming back from a wallet the team sent B3TR to: same mix.
        const o = outside.get(e.cp);
        const had = o.app + o.rev + o.own;
        const t = take(o, Math.min(e.v, had));
        addMix(b, t);
        // More back than the team put in: income if it's the app's own
        // contract (VeLottery's ticket contract paying the team cut), the
        // wallet's own if it's a vault or a contract many teams use (yield).
        // A grant receiver the team had sent B3TR to (B3TR BEACH sent 200k
        // back to the wallet its grant was paid to): what it sends beyond
        // that is still grant money.
        if (e.v > had) {
          const x = e.v - had;
          if (grantsTo[e.cp]) { b.app += x; grantForwarded += x; }
          else if (e.kind === 'other_contract' && !isVault(e.cp) && !notIncome.has(e.cp)) b.rev += x;
          else b.own += x;
        }
        const s = sentTo.get(e.cp);
        if (s) { s.app = Math.max(0, s.app - t.app); s.rev = Math.max(0, s.rev - t.rev); s.all = Math.max(0, s.all - Math.min(e.v, had)); }
      } else if ((e.kind === 'other_wallet' || e.kind === 'other_contract') && grantsTo[e.cp]) { b.app += e.v; grantForwarded += e.v; }
      else if (e.kind === 'other_contract' && !isVault(e.cp) && !notIncome.has(e.cp)) b.rev += e.v;
      else b.own += e.v;
      continue;
    }
    // Out. A sale uses what the wallet bought itself first.
    if (e.kind === 'sold') {
      const fromBought = Math.min(b.bought, e.v);
      b.bought -= fromBought;
      addMix(soldMix, take(b, e.v - fromBought));
      sold += e.v;
      resold += fromBought;
      continue;
    }
    // Everything else: bought B3TR leaving another way becomes plain own.
    if (b.bought > 0) { b.own += b.bought; b.bought = 0; }
    // Money sent back to VeBetterDAO (rewards pool, DAO) is the app's money
    // going home: it comes out of the app part first (#BEASTMODE put 10.7k
    // of its 16k back into its rewards pool).
    if (RETURNED.has(e.kind)) {
      returnedTotal += e.v;
      const a = Math.min(b.app, e.v);
      b.app -= a;
      if (e.v > a) take(b, e.v - a);
      continue;
    }
    const t = take(b, e.v);
    if (e.kind === 'vot3') addMix(vot3, t);
    else if (e.kind === 'liquidity') addMix(lp, t);
    else if (e.kind === 'internal' && bal.has(e.cp)) addMix(bal.get(e.cp), t);
    else {
      const o = outside.get(e.cp) ?? outside.set(e.cp, mix()).get(e.cp);
      addMix(o, t);
      if (e.kind === 'other_wallet') {
        const s = sentTo.get(e.cp) ?? sentTo.set(e.cp, { app: 0, rev: 0, all: 0 }).get(e.cp);
        s.app += t.app;
        s.rev += t.rev;
        s.all += e.v;
      }
    }
  }
  let otherAll = 0;
  let otherApp = 0;
  let otherRev = 0;
  for (const s of sentTo.values()) { otherAll += s.all; otherApp += s.app; otherRev += s.rev; }
  const appNow = [...bal.values()].reduce((x, b) => x + b.app, 0) + vot3.app + lp.app;
  // Net cap (#BEASTMODE, 2026-12-12: "made whole again by our own wallet"):
  // a team can't have sold or sent away more VeBetterDAO money than it got
  // minus what it gave back to the rewards pool / DAO, whenever it gave it
  // back. Grants count as received.
  let soldApp = soldMix.app;
  let otherAppNet = otherApp;
  const cap = Math.max(0, appInTotal + grantForwarded + vot3Granted - returnedTotal);
  if (soldApp + otherAppNet > cap) {
    const k = soldApp + otherAppNet > 0 ? cap / (soldApp + otherAppNet) : 0;
    soldApp *= k;
    otherAppNet *= k;
  }
  const net = sold - resold;
  const r6 = (x) => Math.round(x * 1e6) / 1e6;
  return {
    sold, resold, soldApp, soldRev: soldMix.rev, otherAll, otherApp: otherAppNet, otherRev, appNow, cap,
    share: {
      sold: net > 0 ? r6(Math.min(1, soldApp / net)) : 1,
      soldRev: net > 0 ? r6(Math.min(1, soldMix.rev / net)) : 0,
      other: otherAll > 0 ? r6(Math.min(1, otherAppNet / otherAll)) : 1,
      otherRev: otherAll > 0 ? r6(Math.min(1, otherRev / otherAll)) : 0,
    },
  };
}
