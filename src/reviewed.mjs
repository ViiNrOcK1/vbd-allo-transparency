// Links checked by a person (Vinny, 2026-11-21: "the blockchain is public;
// the point is transparency"). For networks the automatic rules can't join
// on their own, e.g. a farmer whose wallets are only connected through an
// exchange account. Every entry says who reviewed it, when, and the on-chain
// evidence, so anyone can check it. A link means "one operator", nothing
// more; entries are added only after the reviewer confirms them.
//
// DISCLAIMER: these are estimates from public on-chain data and can be
// wrong. Entries are corrected or removed as new evidence comes in, to keep
// the data as accurate and precise as possible. Spot a mistake? Tell
// B3TR Beach and it will be checked.
export const REVIEWED_LINKS = [
  {
    wallets: ['0x5ea9700efcfded17b7521186efc42e830501cb77', '0x38d3d4b247727d3d1e28e1a9dc54f2937d61505d'],
    reviewedBy: 'morbidejs',
    date: '2026-11-21',
    evidence:
      '0x38d3… (a wallet that collects rewards from ~50 wallets) was first funded by 0x5ea9… on 2026-09-21, as were its member wallets, and forwards 96% of what it receives to another wallet 0x5ea9… funded. Reviewer: side branch of the same network.',
  },
  {
    wallets: ['0x4b3882b52654a044f1bd0f7de0247a30a19d7e4b', '0x8df42cd6a5fd1f8682fcf9d7b5fb4d2d9e58ca68'],
    reviewedBy: 'Sett (PerGram developer) and Pokerdutchie',
    date: '2026-11-21',
    evidence:
      '0x4b38… first funded 45 wallets (2026-10-26 to 11-01) and 0x8df4… first funded 25 wallets (all on 2026-11-17); all 70 earn only from PerGram and convert their rewards to VOT3. Both funders got their VTHO from the same exchange hot wallet (Kraken, 0xdb49…050a) on 2026-11-17, hours apart: 17,300 VTHO at 05:04 UTC (tx 0xd37c5f38…49b4) and 17,000 VTHO at 14:20 UTC (tx 0x5d9d4b98…fef9); 0x4b38… also got 14,300 VTHO on 2026-10-26 (tx 0xe1730157…1490). Pokerdutchie found the 70 wallets as one set; the PerGram developer checked them and found almost all uploaded receipts from the camera roll instead of live photos.',
  },
];

/** Pairs for people.mjs: each entry's wallets chained to its first wallet. */
export function reviewedPairs(list = REVIEWED_LINKS) {
  const pairs = [];
  for (const e of list) {
    const ws = e.wallets.map((w) => w.toLowerCase());
    for (const w of ws.slice(1)) pairs.push([w, ws[0]]);
  }
  return pairs;
}

// Apps whose reward payouts were checked by a person and found to mix user
// rewards with team and endorser payments in the same distributeReward call.
// For these, the tracker reads every RewardDistributed for the app and splits
// it by the proof's description tag and by the listed team wallets, instead
// of guessing from who endorsed the app:
//   tag matches userTag            → users
//   receiver is a listed team wallet → the app's own team
//   anything else                  → endorsers (incl. veDelegate vaults and fee)
export const REVIEWED_APP_PAYOUTS = [
  {
    app: 'VeLottery',
    userTag: 'VeLottery winner',
    teamWallets: [
      '0x609d3d3d1078240f16072e4ba20fec935a32e8a8',
      '0x691c06a927571b8c8b3fef1dccfa0990ab7c01ba',
      '0xb95d29eeeb72b139627a5d895cce18dae169fd42',
    ],
    reviewedBy: 'morbidejs',
    date: '2026-12-10',
    evidence:
      'Reviewer: user rewards are tagged "VeLottery winner"; VeLottery pays its 3 team wallets and its endorsers (with veDelegate\'s 10% fee) in the same multi-clause transactions, e.g. tx 0x87ec25db…bf71 (3 winners + 3 equal untagged payments of 603.29 B3TR). Checked on mainnet 2026-12-10: all-time 1,432,001 B3TR paid; 994,061 tagged winner (69.4%); the 3 team wallets 114,609 each, 343,827 (24.0%), never tagged; the rest untagged to endorsers and veDelegate vaults.',
  },
];

/** The reviewed payout rules' team wallets, in the services.mjs CONFIRMED_TEAM_WALLETS shape, so they are shown with the app's wallets and their flows are tracked. */
export function reviewedTeamWallets(apps, list = REVIEWED_APP_PAYOUTS) {
  const out = [];
  for (const rv of list) {
    const app = apps.find((a) => String(a.name).trim().toLowerCase() === rv.app.trim().toLowerCase());
    if (!app) continue;
    for (const w of rv.teamWallets) out.push({ wallet: w.toLowerCase(), appId: app.id, label: 'Paid from the rewards pool (untagged)', evidence: rv.evidence, confirmedBy: `${rv.reviewedBy}, ${rv.date}` });
  }
  return out;
}

// App money splits a team confirmed for itself. B3TR is interchangeable, so
// the replay (appmoney.mjs) splits a mixed balance in proportion; a team can
// state that more of what it sold was VeBetterDAO money than that estimate.
// Only ever raises a team's own count, never lowers it, and only up to what
// the chain shows it actually sold.
export const REVIEWED_APP_MONEY = [
  {
    app: 'B3TR BEACH',
    // The part of the 921,290 B3TR grant that reached the team wallets; the
    // other 313,829 was sold from the wallet the grant was paid to and is
    // counted by the grant trail (index.mjs).
    soldVbdB3tr: 607461,
    // US$ of those team-wallet grant sales, from the books' Swap Log (B3TR
    // price on the day): Sale 1 2026-05-25 333,333 B3TR $4,050.99 (tx
    // 0x6ad67e8a…), Sale 2 2026-07-28 271,295 B3TR $1,514.97 (tx 0xefbe02b4…).
    // Without it the dollars would be the wallets' average sale price, which
    // mixes in personal trades at other prices.
    soldVbdUsd: 5565.96,
    reviewedBy: 'Vinny Delgado (B3TR Beach CFO)',
    date: '2026-12-12',
    evidence:
      'Team: the whole 921,290 B3TR grant was sold (swapped for VET) or sent out. The 25,000 B3TR paid back to the VeBetterDAO treasury (6 payments, 2026-03-29 to 06-01, from 0xd17c…598e) came from staking rewards, not the grant; what is left (about 4k VOT3 in the app treasury wallet and B3TR in the rewards pool) never left. Checked on mainnet 2026-12-12: 937k B3TR was swapped from the team wallets and the wallet the grant was paid to, more than the grant itself.',
  },
];
