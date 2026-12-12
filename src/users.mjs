// Users per app = distinct wallets the app paid (RewardDistributed on the
// X2EarnRewardsPool), over the last 30 and 90 days. This is the same thing
// B3TR Beach's own admin panel counts, so the two can be compared directly.
// Recent windows only: all-time would mean reading ~9M events every run.

export const WINDOW_DAYS = 90;
const KEEP_DAYS = 100;
export const NEW_WEEKS = 5;
export const NEW_LOOKBACK_DAYS = 60; // 5 weeks + 60 days fits in KEEP_DAYS
const DAY = 86_400;

/** Empty cache: rows are [unixTs, appIndex, receiverIndex, b3trWhole]. */
export const emptyPayouts = () => ({ lastBlock: -1, apps: [], receivers: [], rows: [] });

/**
 * Add decoded payouts and drop anything older than KEEP_DAYS.
 * @param {ReturnType<typeof emptyPayouts>} c
 * @param {{at:number, appId:string, receiver:string, amount:bigint}[]} payouts
 */
export function foldPayouts(c, payouts, nowTs) {
  const appIdx = new Map(c.apps.map((a, i) => [a, i]));
  const recIdx = new Map(c.receivers.map((r, i) => [r, i]));
  const idx = (map, list, key) => {
    let i = map.get(key);
    if (i === undefined) {
      i = list.length;
      list.push(key);
      map.set(key, i);
    }
    return i;
  };
  for (const p of payouts) {
    c.rows.push([p.at, idx(appIdx, c.apps, p.appId.toLowerCase()), idx(recIdx, c.receivers, p.receiver.toLowerCase()), Number(p.amount / 10n ** 15n) / 1000]);
  }
  const cutoff = nowTs - KEEP_DAYS * DAY;
  c.rows = c.rows.filter((r) => r[0] >= cutoff);
  return c;
}

/**
 * Per app (lower-case id): users and payouts in the last 30 / 90 days, plus
 * ecosystem totals. `excludeOf[appId]` = wallets that are not users of that
 * app: its own team wallets and wallets that endorsed it (Morb, 2026-11-18:
 * endorser and team rewards are paid through the same call as user rewards).
 */
export function userStats(c, nowTs, excludeOf = {}, personOf = null) {
  const per = new Map();
  const eco30 = new Set();
  const eco90 = new Set();
  // People: wallets linked through VeBetter Passport count once (people.mjs).
  const pc = new Map();
  const person = (r) => {
    if (!personOf) return r;
    let p = pc.get(r);
    if (p === undefined) pc.set(r, (p = personOf(c.receivers[r])));
    return p;
  };
  const ppl30 = new Set();
  const ppl90 = new Set();
  // Network size: how many reward wallets (any app, 90 days) each person has.
  // B3TR paid to a wallet whose person has 2+ wallets went to a linked
  // multi-wallet network (Vinny, 2026-11-21: show it, so the data proves it).
  // Also per 30 / 60 days (Pokerdutchie, 2026-12-12: "90 days is a lot of
  // old data"): the network a wallet belongs to is counted from the wallets
  // paid in the same window.
  const NET_WINDOWS = [30, 60, WINDOW_DAYS];
  const netSizeIn = new Map(NET_WINDOWS.map((w) => [w, new Map()]));
  if (personOf) {
    for (const w of NET_WINDOWS) {
      const m = netSizeIn.get(w);
      const seen = new Set();
      for (const [at, , r] of c.rows) {
        const age = nowTs - at;
        if (age > w * DAY || age < 0 || seen.has(r)) continue;
        seen.add(r);
        const p = person(r);
        m.set(p, (m.get(p) ?? 0) + 1);
      }
    }
  }
  const netSize = netSizeIn.get(WINDOW_DAYS);
  for (const [at, a, r, amt] of c.rows) {
    const age = nowTs - at;
    if (age > WINDOW_DAYS * DAY || age < 0) continue;
    const id = c.apps[a];
    if (excludeOf[id]?.has(c.receivers[r])) continue;
    let s = per.get(id);
    if (!s) per.set(id, (s = { u30: new Set(), u90: new Set(), p30: new Set(), p90: new Set(), payouts30: 0, payouts90: 0, b3tr90: 0, toNetworks90: 0, networkWallets90: new Set(), byReceiver: new Map(), win: { 30: { b3tr: 0, net: 0, w: new Set() }, 60: { b3tr: 0, net: 0, w: new Set() } } }));
    for (const w of [30, 60]) {
      if (age > w * DAY) continue;
      const x = s.win[w];
      x.b3tr += amt;
      if ((netSizeIn.get(w).get(person(r)) ?? 1) >= 2) { x.net += amt; x.w.add(r); }
    }
    s.u90.add(r);
    s.p90.add(person(r));
    ppl90.add(person(r));
    s.payouts90++;
    s.b3tr90 += amt;
    if ((netSize.get(person(r)) ?? 1) >= 2) {
      s.toNetworks90 += amt;
      s.networkWallets90.add(r);
    }
    s.byReceiver.set(r, (s.byReceiver.get(r) ?? 0) + amt);
    eco90.add(r);
    if (age <= 30 * DAY) {
      s.u30.add(r);
      s.p30.add(person(r));
      ppl30.add(person(r));
      s.payouts30++;
      eco30.add(r);
    }
  }
  // New wallets (Morb, 2026-11-27: "Mugshot getting hammered by farmers,
  // +6.3k new wallets"). A wallet is new when its first reward from ANY app
  // in the cache falls in the week; it is credited to the app that paid it
  // first. The cache keeps KEEP_DAYS, so "new" means no reward from any app
  // in the NEW_LOOKBACK_DAYS before; weeks without that much history behind
  // them are not reported.
  const first = new Map(); // receiver → [at, appIndex]
  for (const [at, a, r] of c.rows) {
    const f = first.get(r);
    if (!f || at < f[0]) first.set(r, [at, a]);
  }
  const oldest = c.rows.reduce((m, row) => Math.min(m, row[0]), Infinity);
  const newWeeks = [];
  for (let w = 0; w < NEW_WEEKS; w++) {
    const end = nowTs - w * 7 * DAY;
    if (end - 7 * DAY - oldest >= NEW_LOOKBACK_DAYS * DAY) newWeeks.push({ w, start: end - 7 * DAY, end });
  }
  const newBy = new Map(); // appId → { weeks: number[], linked7: number }
  for (const [r, [at, a]] of first) {
    const wk = newWeeks.find((x) => at >= x.start && at < x.end);
    if (!wk) continue;
    const id = c.apps[a];
    if (excludeOf[id]?.has(c.receivers[r])) continue;
    const n = newBy.get(id) ?? newBy.set(id, { weeks: newWeeks.map(() => 0), linked7: 0 }).get(id);
    n.weeks[newWeeks.indexOf(wk)]++;
    if (wk.w === 0 && (netSize.get(person(r)) ?? 1) >= 2) n.linked7++;
  }
  // New in 30 days (Vinny, 2026-11-28: a farm with no money links between
  // its wallets still counts as "people"; this shows it without accusing
  // anyone). Of the wallets the app paid in the last 30 days, how many got
  // their first reward from ANY app inside those 30 days. Only reported with
  // NEW_LOOKBACK_DAYS of history before the window, so "new" means no reward
  // from any app in the 60 days before.
  const new30Start = nowTs - 30 * DAY;
  const new30Ok = new30Start - oldest >= NEW_LOOKBACK_DAYS * DAY;
  const isNew30 = (r) => first.get(r)[0] >= new30Start;
  const ecoNew30 = new30Ok ? [...eco30].filter(isNew30).length : null;
  const apps = {};
  for (const [id, s] of per) {
    // Concentration (Morb, 2026-11-18): an app that pays rewards in bulk to
    // one wallet and hands them out by plain transfers (Juicy Finance), or
    // pays its team through a wallet it never registered, shows up as one
    // receiver taking most of the rewards. Facts only: the share and the
    // address, for readers to check.
    const ranked = [...s.byReceiver.entries()].sort((a, b) => b[1] - a[1]);
    const share = (n) => (s.b3tr90 > 0 ? Math.round((ranked.slice(0, n).reduce((x, [, v]) => x + v, 0) / s.b3tr90) * 1000) / 10 : 0);
    apps[id] = {
      users30: s.u30.size,
      users90: s.u90.size,
      people30: s.p30.size,
      people90: s.p90.size,
      ...(new30Ok ? { new30: [...s.u30].filter(isNew30).length } : {}),
      payouts30: s.payouts30,
      payouts90: s.payouts90,
      b3tr90: Math.round(s.b3tr90),
      ...(personOf ? { toNetworks90: Math.round(s.toNetworks90), networkWallets90: s.networkWallets90.size } : {}),
      b3tr30: Math.round(s.win[30].b3tr),
      b3tr60: Math.round(s.win[60].b3tr),
      ...(personOf ? { toNetworks30: Math.round(s.win[30].net), networkWallets30: s.win[30].w.size, toNetworks60: Math.round(s.win[60].net), networkWallets60: s.win[60].w.size } : {}),
      topReceiver90: ranked[0] ? { address: c.receivers[ranked[0][0]], b3tr: Math.round(ranked[0][1]), sharePct: share(1) } : null,
      top5SharePct90: share(5),
      ...(newBy.has(id) ? { newWallets: { perWeek: newBy.get(id).weeks, linked7: newBy.get(id).linked7 } } : {}),
    };
  }
  return {
    apps,
    ecosystem: { users30: eco30.size, users90: eco90.size, people30: ppl30.size, people90: ppl90.size, ...(new30Ok ? { new30: ecoNew30 } : {}) },
    peopleLinked: Boolean(personOf),
    newWallets: newWeeks.length ? { weeksEnding: newWeeks.map((x) => x.end), lookbackDays: NEW_LOOKBACK_DAYS } : null,
  };
}

/**
 * Totals for each hand-reviewed network (reviewed.mjs): every reward wallet
 * of the same person in the last 90 days, the B3TR each app paid them, and
 * the wallets themselves (for the vote lookup and for readers to check).
 */
export function reviewedNetworkStats(c, nowTs, personOf, entries) {
  const out = [];
  for (const e of entries) {
    const p = personOf(e.wallets[0].toLowerCase());
    const members = new Set();
    const byApp = new Map();
    let b3tr = 0;
    for (const [at, a, r, amt] of c.rows) {
      const age = nowTs - at;
      if (age > WINDOW_DAYS * DAY || age < 0) continue;
      if (personOf(c.receivers[r]) !== p) continue;
      members.add(c.receivers[r]);
      byApp.set(c.apps[a], (byApp.get(c.apps[a]) ?? 0) + amt);
      b3tr += amt;
    }
    out.push({
      ...e,
      rewardWallets90: members.size,
      b3tr90: Math.round(b3tr),
      byApp90: Object.fromEntries([...byApp.entries()].sort((x, y) => y[1] - x[1]).map(([k, v]) => [k, Math.round(v)])),
      members: [...members].sort(),
    });
  }
  return out;
}
