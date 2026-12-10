// Wallets that look like a farm's collector to the sweep rule but are an
// app's or a business's payment wallet: many users pay them, so the payers
// are customers, not one person. Each entry names who confirmed it.
export const KNOWN_SERVICE_WALLETS = new Map([
  // Morb, 2026-11-21: "Mugshot's owned wallet where they collect subscription
  // payments. Users directly send the b3tr to that wallet." Was merging 217
  // subscribers into one "person".
  ['0x14750a75aa18ede1d0403d40d04aff9fe450ed48', 'Mugshot subscription payments'],
]);

/**
 * Wallets an app collects payments in (subscriptions, shop sales) — not DAO
 * allocation money, so they stay out of the team totals, but what they sell
 * is shown on the app (Vinny, 2026-11-24: Mugshot sold 322k B3TR of
 * subscription money the same day as 227k of allocation money, and the
 * tracker showed neither as sold). Add an entry once it's confirmed.
 */
export const APP_PAYMENT_WALLETS = [
  {
    wallet: '0x14750a75aa18ede1d0403d40d04aff9fe450ed48',
    appId: '0x2fc30c2ad41a2994061efaf218f1d52dc92bc4a31a0f02a4916490076a7a393a',
    label: 'Subscription payments',
    confirmedBy: 'morbidejs, 2026-11-21',
  },
];

// Wallets an app's team uses besides the ones VeBetterDAO pays, counted as
// that app's team wallets (moves between them are internal; what they sell
// is the team's sale). Each needs on-chain evidence AND a named confirmation.
export const CONFIRMED_TEAM_WALLETS = [
  {
    wallet: '0x16417216c91709d9a6661bfb740feec255c4979c',
    appId: '0x2fc30c2ad41a2994061efaf218f1d52dc92bc4a31a0f02a4916490076a7a393a',
    label: 'Treasury',
    evidence: 'funded by the Mugshot team wallet; passes it on',
    confirmedBy: 'morbidejs, 2026-11-25',
  },
  {
    wallet: '0x4123ff180d70a6016ae426e4c01ae8eb6e86f233',
    appId: '0x2fc30c2ad41a2994061efaf218f1d52dc92bc4a31a0f02a4916490076a7a393a',
    label: 'Swap wallet (B3TR → VET)',
    evidence: 'funded only by the Treasury above; swaps it',
    confirmedBy: 'morbidejs, 2026-11-25',
  },
  // Found by the all-apps payout audit (scripts/audit-payouts.mjs), 2026-12-10:
  // wallets the X2EarnApps contract itself names as the app's admin, reward
  // distributor or creator, that the app also paid as "rewards".
  {
    wallet: '0x1d2d4aeababe02ce568b85ec1f2ea3b751c36788',
    appId: '0xd66717ae318034b4b6a424acbec8d0cb98fc01e75a10500add71db045f28adbf',
    label: 'Admin and reward distributor',
    evidence: 'X2EarnApps lists it as Juicy Finance\'s admin, reward distributor and creator; it distributed rewards to itself (tag "Juicy Finance Rewards Distributor"), 51% of the app\'s rewards over the 90 days to 2026-12-10, then sent B3TR on in 3,466 transfers to 134 wallets',
    confirmedBy: 'X2EarnApps contract roles, checked 2026-12-10',
  },
  {
    wallet: '0xc991fdfebf0361d35e7ae3f79044813e59a83c7d',
    appId: '0x110e85f34223f807973a8d6d3d7fd9342cc18b1992a949f9a777102e5f68ff63',
    label: 'Admin and reward distributor',
    evidence: 'X2EarnApps lists it as #BEASTMODE\'s admin, reward distributor, moderator and creator; it was paid 11% of the app\'s rewards over the 90 days to 2026-12-10 as game rewards',
    confirmedBy: 'X2EarnApps contract roles, checked 2026-12-10',
  },
];

/**
 * Grant receivers named by the GrantsManager itself: the grant proposal's
 * grantsReceiver, with milestone metadata that names the app. Their whole
 * grant counts as the app's grant even when they passed little or nothing to
 * the team wallet (Vinny, 2026-12-04: ZeLoop showed 1 B3TR of a 191,184
 * grant). Each needs the proposal id so anyone can check it.
 */
export const CONFIRMED_GRANT_RECEIVERS = [
  {
    wallet: '0xb8d534e26784f1d0bf65c26d84030a2067631b07',
    appId: '0x5bb2ef79e3b23a39d13b02cea56780627ce65664e1cb037232a615583f6c4d77',
    evidence: 'GrantsManager proposal 66967028613757928322508530503154504837464484789971316406717232088379869389662: grantsReceiver, milestones name ZeLoop',
    confirmedBy: 'on-chain GrantsManager record, 2026-12-04',
  },
];

/**
 * Collectors that look like a price list rather than a farm, for a person to
 * check (not excluded automatically): most payments in are the same round
 * amount (≥ 10 B3TR, a multiple of 5) from several different wallets. A farm
 * forwards whatever each wallet earned, so its amounts vary.
 * @param sweeps foldSweeps cache, @param dests addresses to check
 */
export function priceLikeCollectors(sweeps, dests, sinceTs, { minSenders = 5, minShare = 0.5 } = {}) {
  const want = new Set(dests);
  const by = new Map(); // dest → Map(amount → Set(sender))
  const total = new Map();
  for (const [at, f, d, amt] of sweeps.rows) {
    if (at < sinceTs) continue;
    const dest = sweeps.addrs[d];
    if (!want.has(dest)) continue;
    total.set(dest, (total.get(dest) ?? 0) + 1);
    const a = Math.round(amt * 1000) / 1000;
    if (a < 10 || a % 5 !== 0) continue;
    const m = by.get(dest) ?? by.set(dest, new Map()).get(dest);
    (m.get(a) ?? m.set(a, new Set()).get(a)).add(sweeps.addrs[f]);
  }
  const out = [];
  for (const [dest, m] of by) {
    let roundPays = 0;
    let top = [0, 0];
    for (const [a, s] of m) {
      roundPays += s.size;
      if (s.size > top[1]) top = [a, s.size];
    }
    const share = roundPays / total.get(dest);
    if (top[1] >= minSenders && share >= minShare) out.push({ dest, topAmount: top[0], payersOfTopAmount: top[1], roundShare: Math.round(share * 100) / 100 });
  }
  return out.sort((a, b) => b.payersOfTopAmount - a.payersOfTopAmount);
}
