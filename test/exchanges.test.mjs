import { describe, expect, it } from 'vitest';
import { depositExchange, exchangeTotals, forwardTarget } from '../src/exchanges.mjs';

const BINANCE = '0x44bc93a8d3cefa5a6721723a2f8d2e4f7d480ba0';
const KRAKEN = '0xdb4962f5718947fcbec44845c3c40240344a050a';
const CB_HW1 = '0xb0c224a96655ba8d51f35f98068f5fc12f930946';
const CB_HW4 = '0xff5ba88a17b2e16d23ff6647e9052e937acb1406';
const CB_HW5 = '0xbf6ba25d7d3e28153549196cd6361fca5e40d635';

describe('exchange deposit addresses', () => {
  it('a wallet that passes 80%+ to one exchange hot wallet is that exchange', () => {
    expect(depositExchange([{ to: BINANCE, value: 900 }, { to: '0xme', value: 100 }])).toBe('Binance');
  });
  it('a split or an unknown destination is not', () => {
    expect(depositExchange([{ to: BINANCE, value: 500 }, { to: KRAKEN, value: 500 }])).toBeNull();
    expect(depositExchange([{ to: '0xsomeone', value: 1000 }])).toBeNull();
    expect(depositExchange([])).toBeNull();
  });
  it('counts the share per exchange: one deposit address swept into several Coinbase hot wallets', () => {
    // The real case: 39% / 27% / 28% to three Coinbase hot wallets, 6% elsewhere.
    expect(depositExchange([{ to: CB_HW5, value: 39 }, { to: CB_HW4, value: 27 }, { to: CB_HW1, value: 28 }, { to: '0xother', value: 6 }])).toBe('Coinbase');
    // Two different exchanges still don't add up to one.
    expect(depositExchange([{ to: CB_HW5, value: 45 }, { to: BINANCE, value: 45 }, { to: '0xother', value: 10 }])).toBeNull();
  });
});

describe('forwarders (one more hop to a deposit address)', () => {
  it('names the one wallet that gets 80%+ of everything sent', () => {
    expect(forwardTarget([{ to: '0xdep', value: 92 }, { to: '0xelse', value: 8 }])).toBe('0xdep');
    expect(forwardTarget([{ to: '0xdep', value: 100 }, { to: '0xdep', value: 50 }])).toBe('0xdep');
  });
  it('a split, or nothing sent, has no target', () => {
    expect(forwardTarget([{ to: '0xa', value: 60 }, { to: '0xb', value: 40 }])).toBeNull();
    expect(forwardTarget([])).toBeNull();
    expect(forwardTarget([{ to: '0xa', value: 0 }])).toBeNull();
  });
});

describe('team money to exchanges', () => {
  it('counts direct transfers and deposit addresses, per app, token and exchange', async () => {
    const flows = [
      { app: 'A', token: 'VET', to: KRAKEN, value: 100, at: 1 },
      { app: 'A', token: 'VET', to: '0xdep', value: 50, at: 2 },
      { app: 'A', token: 'B3TR', to: '0xfriend', value: 70, at: 3 },
    ];
    const r = await exchangeTotals(flows, async (t, to) => (to === '0xdep' ? 'Binance' : null), (t) => (t === 'VET' ? 0.02 : 0.01));
    expect(r.A.VET.total).toBe(150);
    expect(r.A.VET.byExchange.Kraken).toEqual({ amount: 100, usd: 2, direct: 100, viaDeposit: 0 });
    expect(r.A.VET.byExchange.Binance.viaDeposit).toBe(50);
    expect(r.A.B3TR).toBeUndefined();
  });
});
