import { describe, expect, it } from 'vitest';
import { emptyMarket, foldMarket, marketSummary, MARKET_START, trimMarket } from '../src/market.mjs';

const P1 = '0x' + '9'.repeat(40);
const P2 = '0x' + '8'.repeat(40);
const ROUTER = '0x' + '7'.repeat(40);
const A = '0x' + 'a'.repeat(40);
const B = '0x' + 'b'.repeat(40);
const topic = (a) => '0x' + '0'.repeat(24) + a.slice(2);
const wei = (n) => '0x' + (BigInt(n) * 10n ** 18n).toString(16);
const T0 = MARKET_START + 3600;
const log = (tx, origin, from, to, n, ts = T0) => ({ topics: ['0xddf2', topic(from), topic(to)], data: wei(n), meta: { txID: tx, txOrigin: origin, blockTimestamp: ts } });
const pools = new Set([P1, P2]);

describe('B3TR market record', () => {
  it('B3TR into a pool is a sell by the signer, out of a pool is a buy', () => {
    const s = emptyMarket();
    foldMarket(s, [log('t1', A, ROUTER, P1, 1000), log('t2', B, P1, ROUTER, 400)], { pools, liquidityTxs: new Set() });
    expect(Math.round(s.wallets[A].s)).toBe(1000);
    expect(Math.round(s.wallets[B].b)).toBe(400);
    const b = Object.values(s.buckets)[0];
    expect(Math.round(b.sold)).toBe(1000);
    expect(Math.round(b.bought)).toBe(400);
    expect(b.trades).toBe(2);
  });

  it('pool-to-pool hops cancel and a round-trip arbitrage is ignored', () => {
    const s = emptyMarket();
    // A route: B3TR in to P1, P1 → P2 hop, nothing back out = one sell of 500
    foldMarket(s, [log('t1', A, A, P1, 500), log('t1', A, P1, P2, 500)], { pools, liquidityTxs: new Set() });
    // Arbitrage: 300 in to P1, 300 out of P2 in the same tx
    foldMarket(s, [log('t2', B, B, P1, 300), log('t2', B, P2, B, 300)], { pools, liquidityTxs: new Set() });
    expect(Math.round(s.wallets[A].s)).toBe(500);
    expect(s.wallets[B]).toBeUndefined();
  });

  it('liquidity transactions are not trades', () => {
    const s = emptyMarket();
    foldMarket(s, [log('t1', A, A, P1, 2000), log('t2', A, P1, A, 500)], { pools, liquidityTxs: new Set(['t1', 't2']) });
    expect(s.wallets[A]).toBeUndefined();
    expect(Math.round(s.liquidity.added)).toBe(2000);
    expect(Math.round(s.liquidity.removed)).toBe(500);
  });

  it('ignores anything before the start of the record', () => {
    const s = emptyMarket();
    foldMarket(s, [log('t1', A, A, P1, 2000, MARKET_START - 10)], { pools, liquidityTxs: new Set() });
    expect(Object.keys(s.wallets)).toHaveLength(0);
  });

  it('summary lists top sellers and buyers with labels, 24 h and all time', () => {
    const s = emptyMarket();
    foldMarket(s, [log('t1', A, A, P1, 1000), log('t2', B, P1, B, 250)], { pools, liquidityTxs: new Set() });
    const sum = marketSummary(s, { nowTs: T0 + 60, priceAt: () => 0.002, labelOf: (w) => (w === A ? { team: 'Some App' } : null) });
    expect(sum.windows.h24.sellers[0]).toMatchObject({ wallet: A, sold: 1000, team: 'Some App' });
    expect(sum.windows.all.buyers[0]).toMatchObject({ wallet: B, bought: 250 });
    expect(sum.buckets[0]).toMatchObject({ sold: 1000, bought: 250, sellers: 1, buyers: 1, usdSold: 2 });
    expect(sum.daily[0].net).toBe(-750);
  });

  it('trimming keeps the counts after dropping the per-wallet detail', () => {
    const s = emptyMarket();
    foldMarket(s, [log('t1', A, A, P1, 1000), log('t2', B, P1, B, 250)], { pools, liquidityTxs: new Set() });
    trimMarket(s, T0 + 40 * 86_400);
    const b = Object.values(s.buckets)[0];
    expect(b.w).toBeUndefined();
    expect(b).toMatchObject({ sellers: 1, buyers: 1 });
  });
});

import { classifyInflow, receiptPoolEvents } from '../src/classify.mjs';
import { TOPIC, VBD_CONTRACTS } from '../src/abi.mjs';

describe('inflows from swaps vs liquidity removals', () => {
  const own = new Set();
  const ROUTER = '0x' + '6'.repeat(40);
  const pools = new Set([P1]);
  const ev = (t0, addr) => ({ outputs: [{ events: [{ address: addr, topics: [t0] }] }] });
  const c = (poolEvents, extra = {}) => classifyInflow({ from: ROUTER, ownWallets: own, vbdContracts: VBD_CONTRACTS, isContract: true, isB3trPool: false, poolEvents, b3trPools: pools, ...extra });
  it('a swap through a router is a purchase', () => {
    expect(c(receiptPoolEvents(ev(TOPIC.swapV2, P1)))).toBe('bought');
  });
  it('a V2 burn or V3 burn/collect is liquidity coming back, not a purchase', () => {
    expect(c(receiptPoolEvents(ev(TOPIC.burnV2, P1)), { from: P1, isB3trPool: true })).toBe('lp_removed');
    expect(c(receiptPoolEvents(ev(TOPIC.collectV3, P1)))).toBe('lp_removed');
  });
  it('a swap in a pool without B3TR is not a purchase of B3TR', () => {
    expect(c(receiptPoolEvents(ev(TOPIC.swapV2, P2)))).toBe('other_contract');
  });
  it('V3 mints count as liquidity added', () => {
    expect([...receiptPoolEvents(ev(TOPIC.mintV3, P1)).mints]).toEqual([P1]);
  });
});
