import { describe, expect, it } from 'vitest';
import { decodeEventLog, encodeAbiParameters, encodeEventTopics, parseAbiParameters } from 'viem';
import { ABI, MAINNET, TOPIC, VBD_CONTRACTS } from '../src/abi.mjs';
import { classifyInflow, classifyOutflow, poolHoldsB3tr, receiptPoolEvents } from '../src/classify.mjs';
import { pct, pickCurrentRound, summarize } from '../src/aggregate.mjs';
import { createThor } from '../src/thor.mjs';

const E18 = 10n ** 18n;
const A = '0x' + 'a'.repeat(64);
const B = '0x' + 'b'.repeat(64);
const W1 = '0x' + '1'.repeat(40);
const W2 = '0x' + '2'.repeat(40);
const POOL = '0x' + '9'.repeat(40);
const XAP = MAINNET.xAllocationPool.toLowerCase();

describe('event signatures', () => {
  it('AllocationRewardsClaimed topic matches the ABI and decodes a real-shaped log', () => {
    const topics = encodeEventTopics({
      abi: ABI,
      eventName: 'AllocationRewardsClaimed',
      args: { appId: A, recipient: W1 },
    });
    expect(topics[0]).toBe(TOPIC.claimed);
    const data = encodeAbiParameters(parseAbiParameters('uint256,uint256,address,uint256,uint256,uint256'), [
      42n,
      1000n * E18,
      W2,
      0n,
      300n * E18,
      700n * E18,
    ]);
    const { args } = decodeEventLog({ abi: ABI, topics, data });
    expect(args.roundId).toBe(42n);
    expect(args.teamAllocationAmount).toBe(300n * E18);
    expect(args.rewardsAllocationAmount).toBe(700n * E18);
    expect(args.recipient.toLowerCase()).toBe(W1);
  });

  it('pool and transfer topics are the standard ones', () => {
    expect(TOPIC.transfer).toBe('0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef');
    expect(TOPIC.swapV2).toBe('0xd78ad95fa46c994b6551d0da85fc275fe613ce37657fb8d5e3d130840159d822');
    expect(TOPIC.deposit).toBe(encodeEventTopics({ abi: ABI, eventName: 'NewDeposit' })[0]);
    expect(TOPIC.withdrawal).toBe(encodeEventTopics({ abi: ABI, eventName: 'TeamWithdrawal' })[0]);
  });
});

describe('thor.logs pagination', () => {
  const mk = (block, i) => ({
    address: MAINNET.b3tr,
    topics: [TOPIC.transfer],
    data: '0x',
    meta: { blockNumber: block, txID: `0x${block}-${i}`, clauseIndex: 0, logIndex: i },
  });

  it('advances the block range past 1,000 and drops the boundary block it already has', async () => {
    const all = [];
    for (let i = 0; i < 1500; i++) all.push(mk(100 + Math.floor(i / 10), i));
    const calls = [];
    const fetchImpl = async (_url, init) => {
      const body = JSON.parse(init.body);
      calls.push(body.range.from);
      const page = all.filter((l) => l.meta.blockNumber >= body.range.from).slice(0, 1000);
      return new Response(JSON.stringify(page));
    };
    const thor = createThor({ fetchImpl, node: 'https://x' });
    const out = await thor.logs([{}], 0, 999);
    expect(out).toHaveLength(1500);
    expect(new Set(out.map((l) => l.meta.txID)).size).toBe(1500);
    expect(calls.length).toBeGreaterThan(1);
  });

  it('keeps two identical transfers in one clause (distinct logIndex)', async () => {
    const twin = (i) => ({ address: 'x', topics: ['t'], data: '0x1', meta: { blockNumber: 1, txID: '0xt', clauseIndex: 0, logIndex: i } });
    const fetchImpl = async () => new Response(JSON.stringify([twin(0), twin(1)]));
    const out = await createThor({ fetchImpl, node: 'https://x' }).logs([{}], 0, 10);
    expect(out).toHaveLength(2);
  });

  it('retries a 5xx and gives up on a 4xx', async () => {
    let n = 0;
    const flaky = async () => (++n < 2 ? new Response('busy', { status: 503 }) : new Response('[]'));
    expect(await createThor({ fetchImpl: flaky, node: 'https://x', retries: 2 }).logs([{}], 0, 1)).toEqual([]);
    let m = 0;
    const bad = async () => {
      m++;
      return new Response('no', { status: 400 });
    };
    await expect(createThor({ fetchImpl: bad, node: 'https://x', retries: 3 }).logs([{}], 0, 1)).rejects.toThrow(/400/);
    expect(m).toBe(1);
  });
});

describe('classifyOutflow — nobody is labelled a seller without a swap', () => {
  const base = { ownWallets: new Set([W1, W2]), vbdContracts: VBD_CONTRACTS, b3trPools: new Set([POOL]) };

  it('a swap in a B3TR pool in the same tx is a sale', () => {
    const poolEvents = { swaps: new Set([POOL]), mints: new Set() };
    expect(classifyOutflow({ ...base, to: '0x' + '7'.repeat(40), isContract: true, poolEvents })).toBe('sold');
  });

  it('adding liquidity is not a sale', () => {
    const poolEvents = { swaps: new Set(), mints: new Set([POOL]) };
    expect(classifyOutflow({ ...base, to: POOL, isContract: true, poolEvents })).toBe('liquidity');
  });

  it('a swap in a pool WITHOUT B3TR is not a B3TR sale', () => {
    const poolEvents = { swaps: new Set(['0x' + '8'.repeat(40)]), mints: new Set() };
    expect(classifyOutflow({ ...base, to: '0x' + '7'.repeat(40), isContract: true, poolEvents })).toBe('other_contract');
  });

  it('VeBetterDAO destinations and own wallets are named', () => {
    expect(classifyOutflow({ ...base, to: MAINNET.x2EarnRewardsPool, isContract: true, poolEvents: null })).toBe('rewards_pool');
    expect(classifyOutflow({ ...base, to: MAINNET.vot3, isContract: true, poolEvents: null })).toBe('vot3');
    expect(classifyOutflow({ ...base, to: W2.toUpperCase().replace('0X', '0x'), isContract: false, poolEvents: null })).toBe('internal');
  });

  it('an unknown plain wallet is just "other wallet"', () => {
    expect(classifyOutflow({ ...base, to: '0x' + '6'.repeat(40), isContract: false, poolEvents: null })).toBe('other_wallet');
  });
});

describe('receipts and pools', () => {
  it('collects Swap and Mint emitters', () => {
    const r = { outputs: [{ events: [
      { address: POOL.toUpperCase().replace('0X', '0x'), topics: [TOPIC.swapV2] },
      { address: '0x' + '5'.repeat(40), topics: [TOPIC.mintV2] },
      { address: MAINNET.b3tr, topics: [TOPIC.transfer] },
    ] }] };
    const { swaps, mints } = receiptPoolEvents(r);
    expect([...swaps]).toEqual([POOL]);
    expect([...mints]).toEqual(['0x' + '5'.repeat(40)]);
  });

  it('poolHoldsB3tr', () => {
    expect(poolHoldsB3tr(MAINNET.b3tr.toLowerCase(), '0x1', MAINNET.b3tr)).toBe(true);
    expect(poolHoldsB3tr('0x1', '0x2', MAINNET.b3tr)).toBe(false);
    expect(poolHoldsB3tr(null, null, MAINNET.b3tr)).toBe(false);
  });
});

describe('summarize', () => {
  const apps = [
    { id: A, name: 'Alpha', active: true, teamWallet: W1, teamAllocationPercentage: 30 },
    { id: B, name: 'Beta', active: true, teamWallet: W2, teamAllocationPercentage: 0 },
  ];
  const claims = [
    { appId: A, round: 1, total: 1000n * E18, toTeam: 300n * E18, toPool: 700n * E18, unallocated: 0n, recipient: W1 },
    { appId: A, round: 2, total: 500n * E18, toTeam: 150n * E18, toPool: 350n * E18, unallocated: 0n, recipient: W1 },
    { appId: B, round: 2, total: 200n * E18, toTeam: 0n, toPool: 200n * E18, unallocated: 0n, recipient: W2 },
  ];
  const deposits = [
    { appId: A, amount: 700n * E18, depositor: XAP },
    { appId: A, amount: 350n * E18, depositor: XAP },
    { appId: A, amount: 50n * E18, depositor: W1 },
    { appId: B, amount: 200n * E18, depositor: XAP },
  ];
  const withdrawals = [{ appId: A, amount: 100n * E18, teamWallet: W1, reason: 'ops' }];
  const poolBalances = { [A]: 200n * E18, [B]: 200n * E18 };
  const wallets = {
    [W1]: {
      balance: 10n * E18,
      outflows: [
        { to: POOL, value: 400n * E18, kind: 'sold' },
        { to: MAINNET.x2EarnRewardsPool.toLowerCase(), value: 50n * E18, kind: 'rewards_pool' },
      ],
    },
    [W2]: { balance: 0n, outflows: [] },
  };
  const s = summarize({ apps, claims, deposits, withdrawals, poolBalances, wallets, xAllocationPool: MAINNET.xAllocationPool });
  const alpha = s.apps.find((a) => a.id === A);
  const beta = s.apps.find((a) => a.id === B);

  it('paid to users = deposits − team withdrawals − pool balance', () => {
    // 1100 in, 100 withdrawn, 200 left → 800 paid out.
    expect(alpha.rewardsPool.paidToUsers).toBe((800n * E18).toString());
    expect(alpha.rewardsPool.depositsByTeam).toBe((50n * E18).toString());
    expect(beta.rewardsPool.paidToUsers).toBe('0');
  });

  it('allocation and ratios', () => {
    expect(alpha.allocation.total).toBe((1500n * E18).toString());
    expect(alpha.rounds).toBe(2);
    expect(alpha.ratios.teamSharePct).toBe(30);
    // sold 400 of (450 team share + 100 withdrawn) = 72.7%
    expect(alpha.ratios.soldPctOfTeamReceipts).toBe(72.7);
    expect(beta.ratios.soldPctOfTeamReceipts).toBe(null);
    // Gross: 450 official share + 100 withdrawn, of 1500 allocated.
    expect(alpha.ratios.takenByTeamGrossPct).toBe(36.6);
    // Net of the 50 the team put back: 500 of 1500.
    expect(alpha.ratios.takenByTeamPct).toBe(33.3);
    // paid 800 + taken 500 + in pool 200 = the 1500 allocated, exactly.
    expect(alpha.ratios.paidToUsersPctOfAllocation + alpha.ratios.takenByTeamPct + alpha.ratios.stillInPoolPct).toBeCloseTo(100, 0);
    expect(s.totals.withdrawnByTeams).toBe((100n * E18).toString());
  });

  it('DBA top-ups are DAO money, not the team putting B3TR back', () => {
    const DBA = MAINNET.dbaPool.toLowerCase();
    // Beta: 200 allocated, plus 50 from the DBA pool and 5 from its own team.
    const dbaDeposits = [...deposits, { appId: B, amount: 50n * E18, depositor: DBA }, { appId: B, amount: 5n * E18, depositor: W2 }];
    const balances = { ...poolBalances, [B]: 55n * E18 };
    const withDba = summarize({ apps, claims, deposits: dbaDeposits, withdrawals, poolBalances: balances, wallets, xAllocationPool: MAINNET.xAllocationPool, dbaPool: MAINNET.dbaPool });
    const b = withDba.apps.find((x) => x.id === B);
    expect(b.rewardsPool.depositsFromDBA).toBe((50n * E18).toString());
    expect(b.rewardsPool.depositsByTeam).toBe((5n * E18).toString());
    expect(withDba.totals.dbaToApps).toBe((50n * E18).toString());
    // 255 in, 55 left → 200 paid. Shares are of the 250 VeBetterDAO put in.
    expect(b.ratios.paidOutAllPct).toBe(80);
    expect(b.ratios.putBackByTeamPct).toBe(2);
    expect(b.ratios.takenByTeamPct).toBe(-2);
    // users + taken (net) + still in pool = allocation + DBA, exactly.
    expect(b.ratios.paidOutAllPct + b.ratios.takenByTeamPct + b.ratios.stillInPoolPct).toBeCloseTo(100, 5);
    // Without the DBA address the old reading (all of it "team") is what you get.
    const old = summarize({ apps, claims, deposits: dbaDeposits, withdrawals, poolBalances: balances, wallets, xAllocationPool: MAINNET.xAllocationPool });
    expect(old.apps.find((x) => x.id === B).rewardsPool.depositsByTeam).toBe((55n * E18).toString());
  });

  it('flags apps that share a team wallet', () => {
    const shared = summarize({
      apps: [apps[0], { ...apps[1], teamWallet: W1 }],
      claims: [],
      deposits: [],
      withdrawals: [],
      poolBalances: {},
      wallets: { [W1]: wallets[W1] },
      xAllocationPool: MAINNET.xAllocationPool,
    });
    expect(shared.apps[0].sharedWalletWith).toEqual([B]);
    // Sold % is against the GROUP's receipts, so it can't exceed what the wallet got.
    const withClaims = summarize({
      apps: [apps[0], { ...apps[1], teamWallet: W1 }],
      claims: [
        { appId: A, round: 1, total: 1000n * E18, toTeam: 400n * E18, toPool: 600n * E18, unallocated: 0n, recipient: W1 },
        { appId: B, round: 1, total: 1000n * E18, toTeam: 400n * E18, toPool: 600n * E18, unallocated: 0n, recipient: W1 },
      ],
      deposits: [],
      withdrawals: [],
      poolBalances: {},
      wallets: { [W1]: wallets[W1] },
      xAllocationPool: MAINNET.xAllocationPool,
    });
    expect(withClaims.apps[0].ratios.soldPctOfTeamReceipts).toBe(50);
    expect(withClaims.apps[0].teamWallet.receivedByWalletGroup).toBe((800n * E18).toString());
    // Totals count the wallet once, not once per app.
    expect(shared.totals.sold).toBe((400n * E18).toString());
  });

  it('latest round total is apps-only and from the newest round', () => {
    expect(s.totals.latestRound).toBe('2');
    expect(s.totals.latestRoundToApps).toBe((700n * E18).toString()); // 500 + 200 in round 2
  });

  it('current round: newest when nearly fully claimed, else the one before', () => {
    const mk = (round, n) => Array.from({ length: n }, () => ({ round }));
    expect(pickCurrentRound([...mk(123, 70), ...mk(124, 66)])).toBe(124); // 94%
    expect(pickCurrentRound([...mk(123, 70), ...mk(124, 10)])).toBe(123); // just ended, half-claimed
    expect(pickCurrentRound(mk(5, 3))).toBe(5);
    expect(pickCurrentRound([])).toBe(0);
    // In the fixture both apps claimed round 2 (2 of 2 vs 1 in round 1).
    expect(s.totals.currentRound).toBe('2');
    expect(alpha.current).toMatchObject({ round: 2, total: (500n * E18).toString() });
  });

  it('pct', () => {
    expect(pct(1n, 3n)).toBe(33.3);
    expect(pct(1n, 0n)).toBe(null);
  });
});

describe('outflows back to the DAO', () => {
  it('a payment to the Treasury or GrantsManager is a return to the DAO, not "other"', () => {
    const c = (to) => classifyOutflow({ to, ownWallets: new Set([W1]), vbdContracts: VBD_CONTRACTS, isContract: true, poolEvents: null, b3trPools: new Set() });
    expect(c(MAINNET.treasury)).toBe('to_dao');
    expect(c(MAINNET.grantsManager)).toBe('to_dao');
    expect(c(MAINNET.timelock)).toBe('to_dao');
    expect(c(MAINNET.b3trMultiSig)).toBe('to_dao');
    expect(c(MAINNET.voterRewards)).toBe('vbd_contract');
  });
});

describe('inflows (grants are not allocation)', () => {
  const own = new Set([W1]);
  it('labels each source literally', () => {
    const c = (from, extra = {}) => classifyInflow({ from, ownWallets: own, vbdContracts: VBD_CONTRACTS, isContract: false, isB3trPool: false, ...extra });
    expect(c(XAP)).toBe('allocation');
    expect(c(MAINNET.x2EarnRewardsPool)).toBe('pool_withdrawal');
    expect(c(MAINNET.grantsManager)).toBe('grants_dao');
    expect(c(MAINNET.treasury)).toBe('grants_dao');
    expect(c(MAINNET.timelock)).toBe('grants_dao');
    expect(c(MAINNET.b3trMultiSig.toUpperCase().replace('0X', '0x'))).toBe('grants_dao');
    expect(c(MAINNET.vot3)).toBe('from_vot3');
    expect(c(MAINNET.voterRewards)).toBe('vbd_other');
    expect(c(W1)).toBe('internal');
    expect(c(POOL, { isContract: true, isB3trPool: true })).toBe('bought');
    expect(c(POOL, { isContract: true })).toBe('other_contract');
    expect(c(W2)).toBe('other_wallet');
  });

  it('a sold grant is measured against everything received, and the grant is shown', () => {
    const s = summarize({
      apps: [{ id: A, name: 'Beach', active: true, teamWallet: W1, teamAllocationPercentage: 0 }],
      claims: [{ appId: A, round: 1, total: 100n * E18, toTeam: 0n, toPool: 100n * E18, unallocated: 0n, recipient: W1, at: 100 }],
      deposits: [{ appId: A, amount: 100n * E18, depositor: XAP }],
      withdrawals: [{ appId: A, amount: 10n * E18, teamWallet: W1, reason: '', at: 50 }],
      poolBalances: { [A]: 0n },
      wallets: {
        [W1]: {
          balance: 0n,
          inflows: [
            { from: MAINNET.x2EarnRewardsPool.toLowerCase(), value: 10n * E18, kind: 'pool_withdrawal' },
            { from: MAINNET.grantsManager, value: 600n * E18, kind: 'grants_dao' },
          ],
          outflows: [{ to: POOL, value: 605n * E18, kind: 'sold', txId: '0xabc', at: 200 }],
        },
      },
      xAllocationPool: MAINNET.xAllocationPool,
    });
    const tw = s.apps[0].teamWallet;
    expect(tw.received.grants_dao).toBe((600n * E18).toString());
    expect(tw.receivedExternal).toBe((610n * E18).toString());
    // Before: 605 sold / 10 received = 6050%. Now against all 610 received.
    expect(s.apps[0].ratios.soldPctOfTeamReceipts).toBe(99.1);
    expect(s.apps[0].ratios.grantsShareOfReceiptsPct).toBe(98.3);
    expect(tw.largestSales).toEqual([{ txId: '0xabc', at: 200, amount: (605n * E18).toString() }]);
    expect(tw.topSenders[0]).toMatchObject({ kind: 'grants_dao', count: 1 });
    // Withdrawal at t=50 lands in round 1 (its first claim is at t=100).
    expect(s.apps[0].perRound).toEqual([{ round: 1, total: (100n * E18).toString(), withdrawn: (10n * E18).toString() }]);
  });

  it('a grant paid to another wallet and forwarded is traced one hop', () => {
    const FOUNDER = '0x' + '3'.repeat(40);
    const s = summarize({
      apps: [{ id: A, name: 'Beach', active: true, teamWallet: W1, teamAllocationPercentage: 0 }],
      claims: [],
      deposits: [],
      withdrawals: [],
      poolBalances: {},
      wallets: {
        [W1]: {
          balance: 0n,
          inflows: [
            { from: FOUNDER, value: 800n * E18, kind: 'other_wallet' },
            { from: MAINNET.vot3.toLowerCase(), value: 400n * E18, kind: 'from_vot3' },
          ],
          outflows: [],
        },
      },
      xAllocationPool: MAINNET.xAllocationPool,
      // The founder got 600 as a grant (forwarded 800: 200 of it from elsewhere);
      // the team wallet got a 500 VOT3 grant and converted 400 of it.
      grantsTo: { [FOUNDER]: { b3tr: 600n * E18, vot3: 0n }, [W1]: { b3tr: 0n, vot3: 500n * E18 } },
    });
    const g = s.apps[0].teamWallet.grants;
    expect(g.direct).toBe((400n * E18).toString());
    expect(g.via[0]).toMatchObject({ address: FOUNDER, counted: (600n * E18).toString() });
    expect(g.total).toBe((1000n * E18).toString());
    expect(s.apps[0].ratios.grantsShareOfReceiptsPct).toBe(83.3);
  });

  it('a forwarded grant is net of what the team sent that wallet, and the whole grant is shown too', () => {
    const RECV = '0x' + '4'.repeat(40);
    // B3TR BEACH's shape: 921 granted to RECV; team sent RECV 200 in March;
    // RECV forwarded 807 to the team. Only 607 of it is grant reaching the team.
    const s = summarize({
      apps: [{ id: A, name: 'Beach', active: true, teamWallet: W1, teamAllocationPercentage: 0 }],
      claims: [],
      deposits: [],
      withdrawals: [],
      poolBalances: {},
      wallets: {
        [W1]: {
          balance: 0n,
          inflows: [{ from: RECV, value: 807n * E18, kind: 'other_wallet' }],
          outflows: [{ to: RECV, value: 200n * E18, kind: 'other_wallet' }],
        },
      },
      xAllocationPool: MAINNET.xAllocationPool,
      grantsTo: { [RECV]: { b3tr: 921n * E18, vot3: 0n } },
    });
    const g = s.apps[0].teamWallet.grants;
    expect(g.via[0]).toMatchObject({ address: RECV, forwarded: (807n * E18).toString(), sentBack: (200n * E18).toString(), counted: (607n * E18).toString() });
    expect(g.total).toBe((607n * E18).toString());
    expect(g.received).toBe((921n * E18).toString());
    expect(g.via[0].wholeGrant).toBe(true);
  });

  it('a wallet that got a big DAO payment and sent an app a little is not its grant', () => {
    const MORB = '0x' + '6'.repeat(40);
    const s = summarize({
      apps: [{ id: A, name: 'Plant', active: true, teamWallet: W1, teamAllocationPercentage: 0 }],
      claims: [],
      deposits: [],
      withdrawals: [],
      poolBalances: {},
      wallets: { [W1]: { balance: 0n, inflows: [{ from: MORB, value: 100n * E18, kind: 'other_wallet' }], outflows: [] } },
      xAllocationPool: MAINNET.xAllocationPool,
      grantsTo: { [MORB]: { b3tr: 65500n * E18, vot3: 0n } },
    });
    const g = s.apps[0].teamWallet.grants;
    expect(g.via[0].wholeGrant).toBe(false);
    expect(g.received).toBe((100n * E18).toString());
  });

  it('a wallet that passed one grant to several apps is not each app\'s whole grant', () => {
    const HUB = '0x' + '5'.repeat(40);
    const s = summarize({
      apps: [
        { id: A, name: 'One', active: true, teamWallet: W1, teamAllocationPercentage: 0 },
        { id: B, name: 'Two', active: true, teamWallet: W2, teamAllocationPercentage: 0 },
      ],
      claims: [],
      deposits: [],
      withdrawals: [],
      poolBalances: {},
      wallets: {
        [W1]: { balance: 0n, inflows: [{ from: HUB, value: 100n * E18, kind: 'other_wallet' }], outflows: [] },
        [W2]: { balance: 0n, inflows: [{ from: HUB, value: 300n * E18, kind: 'other_wallet' }], outflows: [] },
      },
      xAllocationPool: MAINNET.xAllocationPool,
      grantsTo: { [HUB]: { b3tr: 4900n * E18, vot3: 0n } },
    });
    const one = s.apps.find((a) => a.id === A).teamWallet.grants;
    const two = s.apps.find((a) => a.id === B).teamWallet.grants;
    expect(one.via[0]).toMatchObject({ apps: 2, counted: (100n * E18).toString() });
    expect(one.received).toBe((100n * E18).toString());
    expect(two.received).toBe((300n * E18).toString());
  });

  it('a grant receiver named in the GrantsManager record counts in full', () => {
    const ZL = '0x' + '8'.repeat(40);
    const run = (receivers) => summarize({
      apps: [{ id: A, name: 'ZeLoop', active: true, teamWallet: W1, teamAllocationPercentage: 0 }],
      claims: [],
      deposits: [],
      withdrawals: [],
      poolBalances: {},
      wallets: { [W1]: { balance: 0n, inflows: [{ from: ZL, value: 1n * E18, kind: 'other_wallet' }], outflows: [] } },
      xAllocationPool: MAINNET.xAllocationPool,
      grantsTo: { [ZL]: { b3tr: 191184n * E18, vot3: 0n } },
      grantReceivers: receivers,
    }).apps[0].teamWallet.grants;
    expect(run([]).received).toBe((1n * E18).toString());
    const g = run([{ wallet: ZL, appId: A, evidence: 'proposal 1' }]);
    expect(g.received).toBe((191184n * E18).toString());
    expect(g.total).toBe((1n * E18).toString());
    expect(g.via[0]).toMatchObject({ confirmed: 'proposal 1', wholeGrant: true });
  });

  it('values the whole grant on the days VeBetterDAO paid it', () => {
    const RECV = '0x' + '4'.repeat(40);
    const s = summarize({
      apps: [{ id: A, name: 'Beach', active: true, teamWallet: W1, teamAllocationPercentage: 0 }],
      claims: [],
      deposits: [],
      withdrawals: [],
      poolBalances: {},
      wallets: { [W1]: { balance: 0n, inflows: [{ from: RECV, value: 600n * E18, kind: 'other_wallet', at: 3 }], outflows: [] } },
      xAllocationPool: MAINNET.xAllocationPool,
      grantsTo: { [RECV]: { b3tr: 1000n * E18, vot3: 0n } },
      grantsDated: { [RECV]: [[500n * E18, 1], [500n * E18, 2]] },
      priceAt: (t) => ({ 1: 0.01, 2: 0.02, 3: 0.005 })[t],
    });
    expect(s.apps[0].teamWallet.grants.received).toBe((1000n * E18).toString());
    expect(s.apps[0].valueUsd.grantsReceived).toBe(15); // 500 × $0.01 + 500 × $0.02
    expect(s.apps[0].valueUsd.grants).toBe(3); // the 600 that reached the team wallet, at $0.005
  });

  it('values grants in US$ on the day they arrived, counting only the grant part', () => {
    const FOUNDER = '0x' + '3'.repeat(40);
    const s = summarize({
      apps: [{ id: A, name: 'Beach', active: true, teamWallet: W1, teamAllocationPercentage: 0 }],
      claims: [],
      deposits: [],
      withdrawals: [],
      poolBalances: {},
      wallets: {
        [W1]: {
          balance: 0n,
          inflows: [
            { from: MAINNET.treasury.toLowerCase(), value: 100n * E18, kind: 'grants_dao', at: 1 }, // $0.50 → $50
            { from: FOUNDER, value: 800n * E18, kind: 'other_wallet', at: 2 }, // $0.10; 600 of 800 is grant → $60
            { from: MAINNET.vot3.toLowerCase(), value: 400n * E18, kind: 'from_vot3', at: 3 }, // $0.20; all 400 grant → $80
          ],
          outflows: [],
        },
      },
      xAllocationPool: MAINNET.xAllocationPool,
      grantsTo: { [FOUNDER]: { b3tr: 600n * E18, vot3: 0n }, [W1]: { b3tr: 0n, vot3: 500n * E18 } },
      priceAt: (t) => ({ 1: 0.5, 2: 0.1, 3: 0.2 })[t],
    });
    expect(s.apps[0].teamWallet.grants.total).toBe((1100n * E18).toString());
    expect(s.apps[0].valueUsd.grants).toBe(190);
  });

  it('B3TR an address sent back cancels what went to it (other wallets are net per address)', () => {
    const FOUNDER = '0x' + '3'.repeat(40);
    const STRANGER = '0x' + '7'.repeat(40);
    const s = summarize({
      apps: [{ id: A, name: 'Beast', active: true, teamWallet: W1, teamAllocationPercentage: 0 }],
      claims: [],
      deposits: [],
      withdrawals: [],
      poolBalances: {},
      wallets: {
        [W1]: {
          balance: 0n,
          inflows: [{ from: FOUNDER, value: 1600n * E18, kind: 'other_wallet', at: 10 }],
          outflows: [
            { to: FOUNDER, value: 1500n * E18, kind: 'other_wallet', at: 20 },
            { to: FOUNDER, value: 100n * E18, kind: 'other_wallet', at: 30 },
            { to: STRANGER, value: 50n * E18, kind: 'other_wallet', at: 40 },
          ],
        },
      },
      xAllocationPool: MAINNET.xAllocationPool,
      priceAt: () => 0.1,
    });
    const v = s.apps[0].valueUsd;
    expect(v.toOtherWalletsB3tr).toEqual({ gross: (1650n * E18).toString(), net: (50n * E18).toString() });
    expect(v.toOtherWallets).toBe(5); // only the 50 to the stranger, at $0.10
  });

  it('a withdrawal to a wallet that never got a claim is still that app’s wallet', () => {
    const s = summarize({
      apps: [{ id: A, name: 'X', active: true, teamWallet: W1, teamAllocationPercentage: 0 }],
      claims: [],
      deposits: [],
      withdrawals: [{ appId: A, amount: 5n * E18, teamWallet: W2, reason: '', at: 1 }],
      poolBalances: {},
      wallets: { [W2]: { balance: 0n, inflows: [], outflows: [{ to: POOL, value: 5n * E18, kind: 'sold', txId: '0x1' }] } },
      xAllocationPool: MAINNET.xAllocationPool,
    });
    expect(s.apps[0].teamWallets).toContain(W2);
    expect(s.apps[0].teamWallet.sent.sold).toBe((5n * E18).toString());
  });
});

describe('users per app', async () => {
  const { emptyPayouts, foldPayouts, userStats } = await import('../src/users.mjs');
  it('counts distinct receivers per app in 30 / 90 day windows and prunes old rows', () => {
    const now = 1_800_000_000;
    const day = 86_400;
    const c = emptyPayouts();
    foldPayouts(c, [
      { at: now - 5 * day, appId: '0xAA', receiver: W1, amount: 10n * E18 },
      { at: now - 6 * day, appId: '0xaa', receiver: W1.toUpperCase().replace('0X', '0x'), amount: 5n * E18 },
      { at: now - 40 * day, appId: '0xaa', receiver: W2, amount: 1n * E18 },
      { at: now - 2 * day, appId: '0xbb', receiver: W2, amount: 1n * E18 },
      { at: now - 200 * day, appId: '0xaa', receiver: W2, amount: 1n * E18 }, // pruned
    ], now);
    expect(c.rows.length).toBe(4);
    const s = userStats(c, now);
    expect(s.apps['0xaa']).toMatchObject({ users30: 1, users90: 2, payouts30: 2, payouts90: 3, b3tr90: 16 });
    // W1 got 15 of the 16 B3TR paid: one wallet, 93.8% of the rewards.
    expect(s.apps['0xaa'].topReceiver90).toEqual({ address: W1.toLowerCase(), b3tr: 15, sharePct: 93.8 });
    expect(s.apps['0xaa'].top5SharePct90).toBe(100);
    expect(s.apps['0xbb'].users30).toBe(1);
    expect(s.ecosystem).toMatchObject({ users30: 2, users90: 2, people30: 2, people90: 2 });
  });
});

describe('rewards to own team and endorsers are not user rewards', () => {
  it('splits them out of paid-to-users, moves own-team into taken, and keeps the 100% identity', () => {
    const END = '0x' + '5'.repeat(40);
    const USER = '0x' + '6'.repeat(40);
    const s = summarize({
      apps: [{ id: A, name: 'Lotto', active: true, teamWallet: W1, teamAllocationPercentage: 0 }],
      claims: [{ appId: A, round: 1, total: 1000n * E18, toTeam: 0n, toPool: 1000n * E18, unallocated: 0n, recipient: W1, at: 1 }],
      deposits: [{ appId: A, amount: 1000n * E18, depositor: XAP, at: 1 }],
      withdrawals: [],
      poolBalances: { [A]: 100n * E18 },
      wallets: {},
      xAllocationPool: MAINNET.xAllocationPool,
      endorsersOf: { [A.toLowerCase()]: new Set([END]) },
      rewardsTo: {
        [`${A.toLowerCase()}|${W1}`]: { wei: (300n * E18).toString(), usd: 30 }, // team share paid as "rewards"
        [`${A.toLowerCase()}|${END}`]: { wei: (60n * E18).toString(), usd: 6 }, // endorser rewards
        [`0xother|${USER}`]: { wei: '1', usd: 0 },
      },
    });
    const a = s.apps[0];
    expect(a.rewardsPool.paidToUsers).toBe((900n * E18).toString()); // all that left the pool
    expect(a.rewardsPool.paidToRealUsers).toBe((540n * E18).toString());
    expect(a.ratios.paidToUsersPctOfAllocation).toBe(54);
    expect(a.ratios.toEndorsersPct).toBe(6);
    expect(a.ratios.takenByTeamPct).toBe(30);
    expect(a.ratios.paidToUsersPctOfAllocation + a.ratios.toEndorsersPct + a.ratios.takenByTeamPct + a.ratios.stillInPoolPct).toBe(100);
    expect(a.endorsers).toEqual({ wallets: 1, paid: 1 });
    expect(s.totals.toEndorsers).toBe((60n * E18).toString());
  });

  it('a hand-reviewed payout split replaces the endorser guess for that app', () => {
    const s = summarize({
      apps: [{ id: A, name: 'Lotto', active: true, teamWallet: W1, teamAllocationPercentage: 0 }],
      claims: [{ appId: A, round: 1, total: 1000n * E18, toTeam: 0n, toPool: 1000n * E18, unallocated: 0n, recipient: W1, at: 1 }],
      deposits: [{ appId: A, amount: 1000n * E18, depositor: XAP, at: 1 }],
      withdrawals: [],
      poolBalances: { [A]: 10n * E18 },
      wallets: {},
      xAllocationPool: MAINNET.xAllocationPool,
      endorsersOf: {},
      rewardsTo: {},
      payoutSplit: {
        [A.toLowerCase()]: {
          users: { wei: 690n * E18, usd: 69 },
          team: { wei: 240n * E18, usd: 24 },
          endorsers: { wei: 60n * E18, usd: 6 },
          endorserWallets: new Set(['0x' + '7'.repeat(40), '0x' + '8'.repeat(40)]),
          reviewedBy: 'reviewer',
          date: '2026-12-10',
        },
      },
    });
    const a = s.apps[0];
    expect(a.rewardsPool.paidToRealUsers).toBe((690n * E18).toString());
    expect(a.ratios.paidToUsersPctOfAllocation).toBe(69);
    expect(a.ratios.toEndorsersPct).toBe(6);
    expect(a.ratios.takenByTeamPct).toBe(24);
    expect(a.ratios.paidToUsersPctOfAllocation + a.ratios.toEndorsersPct + a.ratios.takenByTeamPct + a.ratios.stillInPoolPct).toBe(100);
    expect(a.endorsers.paid).toBe(2);
    expect(a.reviewedPayouts).toEqual({ by: 'reviewer', date: '2026-12-10' });
  });

  it('does not count an app’s own team or endorsers as its users', async () => {
    const { emptyPayouts, foldPayouts, userStats } = await import('../src/users.mjs');
    const now = 1_800_000_000;
    const c = foldPayouts(emptyPayouts(), [
      { at: now - 10, appId: '0xaa', receiver: W1, amount: E18 },
      { at: now - 10, appId: '0xaa', receiver: W2, amount: E18 },
    ], now);
    expect(userStats(c, now, { '0xaa': new Set([W1.toLowerCase()]) }).apps['0xaa'].users30).toBe(1);
  });
});

import { reviewedNetworkStats as rns, userStats as us2 } from '../src/users.mjs';
describe('B3TR paid to linked networks', () => {
  const now = 10_000_000;
  const c = { apps: ['app1'], receivers: ['a', 'b', 'c'], rows: [[now - 10, 0, 0, 100], [now - 10, 0, 1, 50], [now - 10, 0, 2, 7]] };
  const personOf = (w) => (w === 'b' ? 'a' : w);
  it('counts rewards to wallets whose person has 2+ wallets', () => {
    const u = us2(c, now, {}, personOf);
    expect(u.apps.app1).toMatchObject({ b3tr90: 157, toNetworks90: 150, networkWallets90: 2 });
  });
  it('totals a reviewed network across its wallets', () => {
    const [r] = rns(c, now, personOf, [{ wallets: ['a', 'b'], reviewedBy: 'x' }]);
    expect(r).toMatchObject({ rewardWallets90: 2, b3tr90: 150, byApp90: { app1: 150 }, members: ['a', 'b'] });
  });
});
