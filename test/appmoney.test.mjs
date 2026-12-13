import { describe, expect, it } from 'vitest';
import { appMoneyFlow } from '../src/appmoney.mjs';

const E = 10n ** 18n;
const A = '0xaaa';
const B = '0xbbb';
const X = '0xccc';
const i = (at, kind, v, from = '0x0') => ({ at, kind, value: BigInt(v) * E, from });
const o = (at, kind, v, to = '0x1') => ({ at, kind, value: BigInt(v) * E, to });

describe('app money vs the wallets’ own B3TR', () => {
  it('a personal wallet that never got app money shows nothing (BaTOG)', () => {
    const r = appMoneyFlow([A], { [A]: { inflows: [i(1, 'other_wallet', 1000), i(2, 'bought', 500)], outflows: [o(3, 'sold', 1200), o(4, 'other_wallet', 200, X)] } });
    expect(r.soldApp).toBe(0);
    expect(r.otherApp).toBe(0);
    expect(r.resold).toBe(500);
  });

  it('sales use what the wallet bought first, then the mix (#BEASTMODE)', () => {
    const r = appMoneyFlow([A], { [A]: { inflows: [i(1, 'pool_withdrawal', 100), i(2, 'bought', 900)], outflows: [o(3, 'sold', 950)] } });
    expect(r.resold).toBe(900);
    expect(r.soldApp).toBeCloseTo(50);
  });

  it('money sent back to the rewards pool cannot also be sold', () => {
    const r = appMoneyFlow([A], { [A]: { inflows: [i(1, 'pool_withdrawal', 100), i(2, 'other_wallet', 100)], outflows: [o(3, 'rewards_pool', 100), o(4, 'sold', 100)] } });
    expect(r.soldApp).toBeCloseTo(0); // the 100 sent back was the app's; what's left is own
  });

  it('app money moved to another team wallet, staked and unstaked, still counts when sold', () => {
    const r = appMoneyFlow([A, B], {
      [A]: { inflows: [i(1, 'pool_withdrawal', 1000)], outflows: [o(2, 'internal', 1000, B)] },
      [B]: { inflows: [i(2, 'internal', 1000, A), i(4, 'from_vot3', 1000)], outflows: [o(3, 'vot3', 1000), o(5, 'sold', 1000)] },
    });
    expect(r.soldApp).toBeCloseTo(1000);
  });

  it('a round trip through an outside wallet keeps its mix (GreenCart)', () => {
    const r = appMoneyFlow([A, B], {
      [A]: { inflows: [i(1, 'pool_withdrawal', 1000)], outflows: [o(2, 'other_wallet', 1000, X)] },
      [B]: { inflows: [i(3, 'other_wallet', 1000, X)], outflows: [o(4, 'sold', 1000)] },
    });
    expect(r.soldApp).toBeCloseTo(1000);
    expect(r.otherApp).toBeCloseTo(0); // it came back
  });

  it('grant money forwarded by the grant receiver counts as app money', () => {
    const r = appMoneyFlow([A], { [A]: { inflows: [i(1, 'other_wallet', 500, X)], outflows: [o(2, 'sold', 500)] } }, { [X]: { b3tr: 1n } });
    expect(r.soldApp).toBeCloseTo(500);
  });
});

describe('app income is kept apart', () => {
  it('B3TR paid in by a contract (tickets, subscriptions) is income, not app money or own', () => {
    const r = appMoneyFlow([A], { [A]: { inflows: [i(1, 'pool_withdrawal', 100), i(2, 'other_contract', 300, X)], outflows: [o(3, 'sold', 400)] } });
    expect(r.soldApp).toBeCloseTo(100);
    expect(r.soldRev).toBeCloseTo(300);
    expect(r.share.sold).toBeCloseTo(0.25);
    expect(r.share.soldRev).toBeCloseTo(0.75);
  });
  it('B3TR from a vault token or a contract several apps use is the wallet’s own, not income', () => {
    const veB3tr = '0x420dfe6b7bc605ce61e9839c8c0e745870a6cde0';
    const shared = '0xddd';
    const r = appMoneyFlow([A], { [A]: { inflows: [i(1, 'other_contract', 300, veB3tr), i(2, 'other_contract', 200, shared)], outflows: [o(3, 'sold', 500)] } }, {}, new Set([shared]));
    expect(r.soldRev).toBeCloseTo(0);
    expect(r.soldApp).toBeCloseTo(0);
  });

  it('never more app money sold or sent away than came in minus what went back', () => {
    // 100 in, 100 back to the pool, then 100 more from the pool sold: only 100 net.
    const r = appMoneyFlow([A], { [A]: { inflows: [i(1, 'pool_withdrawal', 100), i(3, 'pool_withdrawal', 100), i(4, 'other_wallet', 500)], outflows: [o(2, 'other_wallet', 100, X), o(5, 'rewards_pool', 100), o(6, 'sold', 600)] } });
    expect(r.soldApp + r.otherApp).toBeLessThanOrEqual(100 + 1e-6);
  });
  it('grant money from the grant wallet still counts after the team sent it some back (B3TR BEACH)', () => {
    const G = '0xg';
    const r = appMoneyFlow([A], { [A]: { inflows: [i(1, 'other_wallet', 500, G), i(3, 'other_wallet', 400, G)], outflows: [o(2, 'other_wallet', 200, G), o(4, 'sold', 700)] } }, { [G]: { b3tr: 900n * E, vot3: 0n } });
    expect(r.soldApp).toBeCloseTo(700);
  });
  it('rewards the pool paid a team wallet for using other apps are its own money (B3TR BEACH)', () => {
    const r = appMoneyFlow([A], { [A]: { inflows: [{ at: 1, kind: 'pool_withdrawal', value: 100n * E, from: '0xpool' }, { at: 2, kind: 'pool_withdrawal', value: 50n * E, from: '0xpool' }], outflows: [o(3, 'sold', 150)] } }, {}, new Set(), { withdrawalKeys: new Set([`${A}|1|${100n * E}`]), ownRewardShare: { [A]: 0 } });
    expect(r.soldApp).toBeCloseTo(100);
  });
});
