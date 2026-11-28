// Team money sent to exchanges (Vinny, 2026-11-27/28: follow it to the
// exchanges; Morb named the hot wallets 2026-11-28, as labelled on
// VeChainStats).
//
// A team transfer counts as sent to an exchange when it goes
//   - straight to a known exchange hot wallet, or
//   - to a deposit address: a plain wallet that passed at least
//     DEPOSIT_SHARE of what it ever sent (same token) to ONE known exchange
//     hot wallet. Exchanges give each customer their own deposit address,
//     so this is the team's own exchange account.
// What happens inside the exchange can't be seen on chain.

export const EXCHANGE_WALLETS = new Map([
  ['0x9a107a75cff525b033a3e53cadafe3d193b570ec', 'MEXC'],
  ['0x44bc93a8d3cefa5a6721723a2f8d2e4f7d480ba0', 'Binance'],
  ['0x15bccf377f1a9bbd0cd8e24d031c9451326f29a0', 'OceanEX'],
  ['0xf89d7b9c864f589bbf53a82105107622b35eaa40', 'Bybit'],
  ['0xdb4962f5718947fcbec44845c3c40240344a050a', 'Kraken'],
  // VeChainStats labels, looked up 2026-11-28: "Crypto.com (Hot Wallet)",
  // "Coinbase (Hot Wallet 4)".
  ['0x809e880c96a911965d8e3e00e207a97071678f7d', 'Crypto.com'],
  ['0xff5ba88a17b2e16d23ff6647e9052e937acb1406', 'Coinbase'],
  // VeChainStats labels, looked up 2026-11-28 (VeBetterDAO Transparency
  // session): "Coinbase (Hot Wallet 1/2/5/7)". A Coinbase deposit address fed
  // by B3DTIME/Dappies/EcoMeal sale money spreads its VET over all of them.
  ['0xb0c224a96655ba8d51f35f98068f5fc12f930946', 'Coinbase'],
  ['0xda894a5dc94d64efd5b518a7bd567740c4617fcc', 'Coinbase'],
  ['0xbf6ba25d7d3e28153549196cd6361fca5e40d635', 'Coinbase'],
  ['0xd1815e7a26609a0c07233582e7309c5ae8b25b6f', 'Coinbase'],
]);
export const EXCHANGE_SOURCE = 'exchange hot-wallet labels on VeChainStats (the first five confirmed by morbidejs), 2026-11-28';
// Bump when the deposit rule changes, so cached "not a deposit" answers are rechecked.
export const DEPOSIT_RULE_VERSION = 2;
export const DEPOSIT_SHARE = 0.8;

/**
 * Which exchange a wallet deposits to, from everything it sent: name or null.
 * The share is counted per exchange, not per hot wallet: an exchange such as
 * Coinbase sweeps one deposit address into several hot wallets.
 */
export function depositExchange(outs, exchanges = EXCHANGE_WALLETS, share = DEPOSIT_SHARE) {
  let total = 0;
  const byEx = new Map();
  for (const o of outs) {
    if (!(o.value > 0)) continue;
    total += o.value;
    const ex = exchanges.get(o.to);
    if (ex) byEx.set(ex, (byEx.get(ex) ?? 0) + o.value);
  }
  if (!total) return null;
  const top = [...byEx.entries()].sort((a, b) => b[1] - a[1])[0];
  return top && top[1] >= share * total ? top[0] : null;
}

/**
 * The one wallet a wallet passes (nearly) everything on to, or null: the next
 * hop to check when it is not a deposit address itself (team → forwarder →
 * deposit address → exchange; ST3PR's B3TR to OceanEX and VET to Binance go
 * this way).
 */
export function forwardTarget(outs, share = DEPOSIT_SHARE) {
  let total = 0;
  const by = new Map();
  for (const o of outs) {
    if (!(o.value > 0)) continue;
    total += o.value;
    by.set(o.to, (by.get(o.to) ?? 0) + o.value);
  }
  if (!total) return null;
  const [top, v] = [...by.entries()].sort((a, b) => b[1] - a[1])[0];
  return v >= share * total ? top : null;
}

/**
 * @param flows  [{ app, token: 'B3TR'|'VET', to, value (whole units), at }]
 * @param classify async (token, to) => exchange name | null
 * @param usdAt  (token, ts) => USD per unit | null
 * @returns { [app]: { B3TR: {total, usd, byExchange: {name: {amount, usd, direct, viaDeposit}}}, VET: {...} } }
 */
export async function exchangeTotals(flows, classify, usdAt) {
  const out = {};
  for (const f of flows) {
    const direct = EXCHANGE_WALLETS.get(f.to);
    const ex = direct ?? (await classify(f.token, f.to));
    if (!ex) continue;
    const t = ((out[f.app] ??= {})[f.token] ??= { total: 0, usd: 0, byExchange: {} });
    const e = (t.byExchange[ex] ??= { amount: 0, usd: 0, direct: 0, viaDeposit: 0 });
    const usd = (usdAt(f.token, f.at) ?? 0) * f.value;
    t.total += f.value;
    t.usd += usd;
    e.amount += f.value;
    e.usd += usd;
    if (direct) e.direct += f.value;
    else e.viaDeposit += f.value;
  }
  return out;
}
