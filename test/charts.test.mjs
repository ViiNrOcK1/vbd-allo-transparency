import { describe, expect, it } from 'vitest';
import { perRoundTotals, sellerRows, splitOf } from '../site/charts.js';

const E = 10n ** 18n;
describe('overview charts', () => {
  it('splits an allocation into four parts that fill the bar', () => {
    const { raw, widths } = splitOf({ ratios: { paidToUsersPctOfAllocation: 60, toEndorsersPct: 5, takenByTeamPct: 25, stillInPoolPct: 10 } });
    expect(raw).toEqual({ users: 60, endorsers: 5, team: 25, pool: 10 });
    expect(Object.values(widths).reduce((a, b) => a + b, 0)).toBeCloseTo(100);
  });
  it('draws a negative "taken" (team put back more) as zero, keeps the real number', () => {
    const { raw, widths } = splitOf({ ratios: { paidToUsersPctOfAllocation: 70, takenByTeamPct: -4, stillInPoolPct: 34 } });
    expect(raw.team).toBe(-4);
    expect(widths.team).toBe(0);
    expect(widths.users + widths.pool).toBeCloseTo(100);
  });
  it('adds every app up per round', () => {
    const r = (round, t, w) => ({ round, total: String(BigInt(t) * E), withdrawn: String(BigInt(w) * E) });
    const out = perRoundTotals([{ perRound: [r(2, 10, 1), r(1, 5, 0)] }, { perRound: [r(2, 20, 3)] }]);
    expect(out).toEqual([
      { round: 1, allocated: 5, withdrawn: 0 },
      { round: 2, allocated: 30, withdrawn: 4 },
    ]);
  });
  it('counts a shared team wallet once and ranks by sold + moved out', () => {
    const v = (sold, other, allocation) => ({ sold, toOtherWallets: other, allocation });
    const rows = sellerRows([
      { name: 'A', teamWallets: ['0xAA'], valueUsd: v(100, 50, 1000) },
      { name: 'B', teamWallets: ['0xbb'], valueUsd: v(500, 0, 2000) },
      { name: 'C', teamWallets: ['0xaa'], valueUsd: v(100, 50, 3000) },
      { name: 'D', teamWallets: ['0xdd'], valueUsd: v(0, 0, 10) },
    ]);
    expect(rows.filter((r) => r.sold + r.other > 0).map((r) => [r.names.join('+'), r.sold, r.other, r.allocated])).toEqual([
      ['B', 500, 0, 2000],
      ['A+C', 100, 50, 4000],
    ]);
  });
});

describe('grant money inside what teams sold or moved', () => {
  const E = 10n ** 18n;
  const app = (soldB, otherB, grantB, soldUsd, otherUsd, grantUsd) => ({
    name: 'Beach', teamWallets: ['0x1'],
    teamWallet: { sent: { sold: String(BigInt(soldB) * E) }, grants: { total: String(BigInt(grantB) * E) } },
    valueUsd: { sold: soldUsd, toOtherWallets: otherUsd, allocation: 100, grants: grantUsd, toOtherWalletsB3tr: { net: String(BigInt(otherB) * E) } },
  });
  it('a grant sold from the wallet it was paid to counts as team money (B3TR BEACH)', () => {
    const a = app(0, 0, 600, 0, 0, 100);
    a.teamWallet.grants.received = String(900n * E);
    a.teamWallet.grants.via = [{ address: '0xg', wholeGrant: true, soldElsewhere: String(300n * E), soldElsewhereUsd: 25 }];
    const [r] = sellerRows([a]);
    expect(r.rank).toBeCloseTo(25);
    expect(r.soldCountedB3tr).toBe(300);
    expect(r.grantInSold).toBeCloseTo(25);
    expect(r.grantOutB3tr).toBe(300);
  });

  it('colours at most the grant, counted against sales first', () => {
    // 1,000 left but the app only ever paid it the 800 grant: 800 is counted
    // (80% of $60 sold + $40 moved = $48 + $32), all of it grant money.
    const [r] = sellerRows([app(600, 400, 800, 60, 40, 200)]);
    expect(r.grantOutB3tr).toBe(800);
    expect(r.grantOutPct).toBe(100);
    expect(r.grantInSold).toBeCloseTo(48);
    expect(r.grantInOther).toBeCloseTo(32);
    expect(r.own).toBeCloseTo(20);
    expect(r.grantsUsd).toBe(200);
  });
  it('a team wallet counts only up to the app money it got (personal wallets, #BEASTMODE 2026-12-12)', () => {
    const E2 = 10n ** 18n;
    const [r] = sellerRows([{ name: 'P', teamWallets: ['0x9'], teamWallet: { sent: { sold: String(1000n * E2) }, received: { pool_withdrawal: String(100n * E2), bought: String(400n * E2) }, resoldOwn: String(400n * E2) }, valueUsd: { sold: 100, toOtherWallets: 0, allocation: 5 } }]);
    // 1,000 sold: 400 covered by its own earlier buys, 100 of the rest can be app money.
    expect(r.rank).toBeCloseTo(10);
    expect(r.own).toBeCloseTo(90);
  });
  it('never colours more than what left, and nothing without a grant', () => {
    const [r] = sellerRows([app(100, 0, 5000, 10, 0, 900)]);
    expect(r.grantOutB3tr).toBe(100);
    expect(r.grantInSold).toBeCloseTo(10);
    const [n] = sellerRows([app(100, 0, 0, 10, 0, 0)]);
    expect(n.grantInSold + n.grantInOther).toBe(0);
  });
});

import { networkRows } from '../site/charts.js';
describe('rewards to linked networks', () => {
  it('ranks apps by B3TR paid to networks and skips apps with none', () => {
    const apps = [{ id: '0xA', name: 'A' }, { id: '0xB', name: 'B' }, { id: '0xC', name: 'C' }];
    const users = { '0xa': { b3tr90: 100, toNetworks90: 10, networkWallets90: 2 }, '0xb': { b3tr90: 50, toNetworks90: 40, networkWallets90: 9 }, '0xc': { b3tr90: 5 } };
    expect(networkRows(apps, users).map((r) => [r.a.name, r.net])).toEqual([['B', 40], ['A', 10]]);
  });
});
