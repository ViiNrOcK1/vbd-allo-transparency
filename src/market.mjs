// B3TR market record: every buy and sell in the B3TR DEX pools, from the
// Dec 2026 crash onward (Vinny, 2026-12-12: "keep a record of B3TR sales from
// this point… the sellers/buyers… updates every 6 hours").
//
// One transaction = one trade by the wallet that signed it (txOrigin). Its
// B3TR into the pools minus B3TR out of the pools is its net: positive is a
// sell, negative a buy. Pool-to-pool hops inside a route cancel out, and a
// round-trip arbitrage nets to ~0 and is ignored. Transactions that add or
// remove liquidity (a pool emitted Mint / Burn / Collect) are counted as
// liquidity, not trades. The signer can be a bot or the owner of a smart
// account whose B3TR sits in a contract; the site says so.

import { toEventSelector } from 'viem';

/** Start of the record: the week of the crash. */
export const MARKET_START = Date.parse('2026-12-07T00:00:00Z') / 1000;
export const BUCKET = 6 * 3600;
/** Per-wallet detail kept per 6-hour bucket for this long (for the 24 h / 7 d lists). */
export const DETAIL_DAYS = 30;
/** Ignore dust nets (rounding, arbitrage leftovers), in B3TR. */
export const MIN_TRADE = 1;

// Pools seen holding B3TR (token0/token1 = B3TR) in the Dec 2026 dump scan.
// The index adds any pool it discovers itself.
export const KNOWN_B3TR_POOLS = [
  '0xe4a763c9e9dc998d410ab998f994aa3a0c293e58',
  '0xf58988bddd1b0b9070aead5f41dcc6bb6ebdb1ce',
  '0xc6de3b8e4a9bf4a6756e60f5cb6705cb7d3c1649',
  '0x3fb3cacb2194ceb1c1a13f460e01be0b22c49c05',
  '0x4d8afaa91a870fec32e70aaa7be1c1b264994086',
  '0x02bd3b2af4947feff5511ae343ec709e409803ad',
  '0x7e8cc3b6cff4ac94e35e68c602a9f166ed1e9b33',
];

/** Pool events that mean a transaction added or removed liquidity (Uniswap V2 and V3 style). */
export const LIQUIDITY_TOPICS = [
  'Mint(address,uint256,uint256)',
  'Burn(address,uint256,uint256,address)',
  'Mint(address,address,int24,int24,uint128,uint256,uint256)',
  'Burn(address,int24,int24,uint128,uint256,uint256)',
  'Collect(address,address,int24,int24,uint128,uint128)',
].map((s) => toEventSelector(s));

const units = (wei) => Number(BigInt(wei) / 10n ** 12n) / 1e6;
const addr = (topic) => ('0x' + topic.slice(26)).toLowerCase();

export function emptyMarket() {
  return { version: 1, lastBlock: null, buckets: {}, wallets: {}, liquidity: { added: 0, removed: 0, by: {} } };
}

/**
 * Fold B3TR Transfer logs that touch a pool into the market state.
 * @param {object} state emptyMarket() or a cached one
 * @param {object[]} logs B3TR Transfer logs (from or to a pool), any order
 * @param {{ pools: Set<string>, liquidityTxs: Set<string>, startTs?: number }} opts
 */
export function foldMarket(state, logs, { pools, liquidityTxs, startTs = MARKET_START }) {
  const byTx = new Map();
  for (const l of logs) {
    const ts = l.meta?.blockTimestamp;
    if (ts == null || ts < startTs) continue;
    const from = addr(l.topics[1]);
    const to = addr(l.topics[2]);
    const fromPool = pools.has(from);
    const toPool = pools.has(to);
    if (fromPool === toPool) continue; // pool → pool hop, or not a pool transfer
    const t = byTx.get(l.meta.txID) ?? { origin: String(l.meta.txOrigin).toLowerCase(), ts, net: 0 };
    t.net += (toPool ? 1 : -1) * units(l.data);
    byTx.set(l.meta.txID, t);
  }
  let trades = 0;
  for (const [txId, t] of byTx) {
    if (Math.abs(t.net) < MIN_TRADE) continue;
    if (liquidityTxs.has(txId)) {
      const by = (state.liquidity.by[t.origin] ??= [0, 0]);
      if (t.net > 0) { state.liquidity.added += t.net; by[0] += t.net; } else { state.liquidity.removed -= t.net; by[1] -= t.net; }
      continue;
    }
    trades++;
    const sold = t.net > 0 ? t.net : 0;
    const bought = t.net < 0 ? -t.net : 0;
    const key = String(Math.floor(t.ts / BUCKET) * BUCKET);
    const b = (state.buckets[key] ??= { sold: 0, bought: 0, trades: 0, w: {} });
    b.sold += sold;
    b.bought += bought;
    b.trades++;
    if (b.w) {
      const bw = (b.w[t.origin] ??= [0, 0]);
      bw[0] += sold;
      bw[1] += bought;
    }
    const w = (state.wallets[t.origin] ??= { s: 0, b: 0, ns: 0, nb: 0, f: t.ts, l: t.ts });
    w.s += sold;
    w.b += bought;
    if (sold) w.ns++;
    else w.nb++;
    w.f = Math.min(w.f, t.ts);
    w.l = Math.max(w.l, t.ts);
  }
  return trades;
}

/** Drop per-wallet bucket detail older than DETAIL_DAYS, keeping the counts. */
export function trimMarket(state, nowTs) {
  const cut = nowTs - DETAIL_DAYS * 86_400;
  for (const [k, b] of Object.entries(state.buckets)) {
    if (Number(k) >= cut || !b.w) continue;
    const ws = Object.values(b.w);
    b.sellers = ws.filter((x) => x[0] > 0).length;
    b.buyers = ws.filter((x) => x[1] > 0).length;
    delete b.w;
  }
}

const r0 = (n) => Math.round(n);
const counts = (b) => (b.w ? { sellers: Object.values(b.w).filter((x) => x[0] > 0).length, buyers: Object.values(b.w).filter((x) => x[1] > 0).length } : { sellers: b.sellers ?? 0, buyers: b.buyers ?? 0 });

/**
 * What the site shows.
 * @param {object} state
 * @param {{ nowTs: number, priceAt: (ts:number)=>number|null, labelOf: (a:string)=>({team?:string, exchange?:string}|null), top?: number }} opts
 */
export function marketSummary(state, { nowTs, priceAt, labelOf, top = 25 }) {
  const keys = Object.keys(state.buckets).map(Number).sort((a, b) => a - b);
  const usd = (n, ts) => { const p = priceAt(ts); return p == null ? null : r0(n * p); };
  const buckets = keys.map((k) => {
    const b = state.buckets[k];
    return { t: k, sold: r0(b.sold), bought: r0(b.bought), net: r0(b.bought - b.sold), trades: b.trades, ...counts(b), usdSold: usd(b.sold, k), usdBought: usd(b.bought, k), price: priceAt(k) };
  });
  const days = {};
  for (const b of buckets) {
    const d = new Date(b.t * 1000).toISOString().slice(0, 10);
    const x = (days[d] ??= { day: d, sold: 0, bought: 0, trades: 0, usdSold: 0, usdBought: 0, price: b.price });
    x.sold += b.sold; x.bought += b.bought; x.trades += b.trades;
    x.usdSold += b.usdSold ?? 0; x.usdBought += b.usdBought ?? 0;
  }
  const daily = Object.values(days).map((d) => ({ ...d, net: d.bought - d.sold }));
  // Per-wallet totals over a window, from the bucket detail.
  const windowTotals = (fromTs) => {
    const m = new Map();
    for (const k of keys) {
      if (k < fromTs) continue;
      for (const [a, [s, b]] of Object.entries(state.buckets[k].w ?? {})) {
        const x = m.get(a) ?? [0, 0];
        x[0] += s; x[1] += b;
        m.set(a, x);
      }
    }
    return m;
  };
  const rows = (m) => [...m].map(([wallet, [s, b]]) => ({ wallet, sold: r0(s), bought: r0(b), net: r0(b - s), ...(labelOf(wallet) ?? {}) }));
  const topOf = (m) => {
    const list = rows(m);
    return {
      sellers: list.filter((x) => x.sold > 0).sort((a, b) => b.sold - a.sold).slice(0, top),
      buyers: list.filter((x) => x.bought > 0).sort((a, b) => b.bought - a.bought).slice(0, top),
      wallets: list.length,
      sold: r0(list.reduce((t, x) => t + x.sold, 0)),
      bought: r0(list.reduce((t, x) => t + x.bought, 0)),
    };
  };
  const bucketNow = Math.floor(nowTs / BUCKET) * BUCKET;
  const all = new Map(Object.entries(state.wallets).map(([a, w]) => [a, [w.s, w.b]]));
  const liq = Object.entries(state.liquidity.by).map(([wallet, [a, r]]) => ({ wallet, added: r0(a), removed: r0(r), ...(labelOf(wallet) ?? {}) }));
  return {
    since: new Date(MARKET_START * 1000).toISOString(),
    method: 'Every transaction that swaps B3TR in a VeChain DEX pool, credited to the wallet that signed it: B3TR into the pools minus B3TR out = sold (or bought, if negative). Liquidity adds and removals are counted separately. The signer can be a bot, or the owner of a smart-account wallet whose B3TR sits in a contract. Trades on centralized exchanges are not on chain and are not included.',
    priceNow: priceAt(nowTs),
    buckets: buckets.slice(-28 * 4),
    daily,
    windows: { h24: topOf(windowTotals(bucketNow - 3 * BUCKET)), d7: topOf(windowTotals(bucketNow - 27 * BUCKET)), all: topOf(all) },
    liquidity: {
      added: r0(state.liquidity.added),
      removed: r0(state.liquidity.removed),
      top: liq.sort((a, b) => b.added + b.removed - (a.added + a.removed)).slice(0, 10),
    },
  };
}
