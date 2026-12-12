// Turn decoded events into the per-app summary the page shows. Pure.
// Amounts are BigInt wei here and decimal strings in the output JSON.

import { IN_KINDS, KINDS } from './classify.mjs';

const ZERO = 0n;
const sum = (xs) => xs.reduce((a, b) => a + b, ZERO);

/** Percent with one decimal, or null when the denominator is zero. */
export function pct(part, whole) {
  if (!whole || whole === ZERO) return null;
  return Number((part * 1000n) / whole) / 10;
}

/**
 * @param {object} input
 * @param {{id:string,name:string,active:boolean,teamWallet:string,teamAllocationPercentage:number|null}[]} input.apps
 * @param {{appId:string,round:number,total:bigint,toTeam:bigint,toPool:bigint,unallocated:bigint,recipient:string}[]} input.claims
 * @param {{appId:string,amount:bigint,depositor:string}[]} input.deposits
 * @param {{appId:string,amount:bigint,teamWallet:string,reason:string}[]} input.withdrawals
 * @param {Record<string,bigint>} input.poolBalances appId → totalBalance now
 * @param {Record<string,{balance:bigint,outflows:{to:string,value:bigint,kind:string}[]}>} input.wallets lower-case wallet → flows
 * @param {string} input.xAllocationPool
 */
export function summarize({ apps, claims, deposits, withdrawals, poolBalances, wallets, xAllocationPool, dbaPool = '', grantsTo = {}, priceAt = () => null, endorsersOf = {}, rewardsTo = {}, payoutSplit = {}, extraWallets = [], grantReceivers = [], grantsDated = {} }) {
  const xap = xAllocationPool.toLowerCase();
  // VeBetterDAO's Dynamic Base Allocation pool also deposits into apps'
  // rewards pools. That is DAO money, not a team topping its pool up
  // (found 2026-12-04: B3TR BEACH's 4,751 "team top-up" was all DBA).
  const dba = dbaPool.toLowerCase();
  const fromDao = (d) => d.depositor.toLowerCase() === xap || (dba !== '' && d.depositor.toLowerCase() === dba);
  // Dollars at the time: each amount × the B3TR price on the day it moved.
  const usd = (wei, ts) => {
    const p = priceAt(ts);
    return p == null ? null : (Number(wei / 10n ** 12n) / 1e6) * p;
  };
  const dollars = (items) => {
    let total = 0;
    let unpriced = ZERO;
    for (const [wei, ts, exact] of items) {
      // `exact`: what a sale actually returned, when it could be read.
      const v = typeof exact === 'number' ? exact : usd(wei, ts);
      if (v == null) unpriced += wei;
      else total += v;
    }
    return { total: Math.round(total), unpriced };
  };

  // Every wallet that ever received an app's team share, plus the current one.
  const walletsOf = new Map();
  for (const a of apps) walletsOf.set(a.id, new Set([a.teamWallet.toLowerCase()]));
  for (const c of claims) walletsOf.get(c.appId)?.add(c.recipient.toLowerCase());
  // A withdrawal can go to a wallet that never received a claim.
  for (const w of withdrawals) walletsOf.get(w.appId)?.add(w.teamWallet.toLowerCase());
  // Wallets the team uses besides those, confirmed by name (services.mjs).
  const extraOf = new Map();
  for (const x of extraWallets) {
    const id = [...walletsOf.keys()].find((k) => k.toLowerCase() === x.appId.toLowerCase());
    if (!id) continue;
    walletsOf.get(id).add(x.wallet.toLowerCase());
    (extraOf.get(id) ?? extraOf.set(id, []).get(id)).push({ wallet: x.wallet.toLowerCase(), label: x.label, evidence: x.evidence, confirmedBy: x.confirmedBy });
  }

  // Which apps share a wallet — their wallet flows cannot be split per app.
  const appsOfWallet = new Map();
  for (const [appId, ws] of walletsOf) for (const w of ws) {
    if (!appsOfWallet.has(w)) appsOfWallet.set(w, new Set());
    appsOfWallet.get(w).add(appId);
  }

  // What VeBetterDAO paid into each app's team wallet(s): its team share plus
  // what it withdrew from its rewards pool.
  const receivedOf = new Map(apps.map((a) => [a.id, ZERO]));
  for (const c of claims) if (receivedOf.has(c.appId)) receivedOf.set(c.appId, receivedOf.get(c.appId) + c.toTeam);
  for (const w of withdrawals) if (receivedOf.has(w.appId)) receivedOf.set(w.appId, receivedOf.get(w.appId) + w.amount);

  // How many apps each grant-forwarding wallet passed B3TR to. One wallet
  // got 4.9M from the GrantsManager and forwarded to six apps: its whole
  // grant can't be shown as each app's grant, only what reached each.
  const viaApps = new Map();
  for (const app of apps) {
    const seen = new Set();
    for (const w of walletsOf.get(app.id) ?? []) {
      for (const f of wallets[w]?.inflows ?? []) {
        const from = f.from?.toLowerCase();
        if (!from || seen.has(from) || !grantsTo[from] || (f.kind !== 'other_wallet' && f.kind !== 'other_contract')) continue;
        seen.add(from);
        viaApps.set(from, (viaApps.get(from) ?? 0) + 1);
      }
    }
  }

  // "Current" = the newest round that's been (nearly) fully claimed. Right
  // after a round ends, apps claim one by one; showing a half-claimed round as
  // "current" would make allocations look like they collapsed.
  const currentRound = pickCurrentRound(claims);

  // Round boundaries for timing withdrawals: the first claim of round N is
  // made just after round N ends. A withdrawal is counted in the first round
  // whose boundary is at or after it (rounds are a week; this is approximate
  // to a few hours and only used for the per-round view).
  const boundary = new Map();
  for (const c of claims) if (c.at != null) boundary.set(c.round, Math.min(boundary.get(c.round) ?? Infinity, c.at));
  const bounds = [...boundary.entries()].sort((a, b) => a[0] - b[0]);
  const roundOfTime = (t) => {
    if (t == null) return null;
    for (const [r, at] of bounds) if (t <= at) return r;
    return (bounds.at(-1)?.[0] ?? 0) + 1; // after the last claimed round: the round in progress
  };

  const out = apps.map((app) => {
    const myClaims = claims.filter((c) => c.appId === app.id).sort((a, b) => a.round - b.round);
    const myDeposits = deposits.filter((d) => d.appId === app.id);
    const myWithdrawals = withdrawals.filter((w) => w.appId === app.id);

    const allocation = {
      total: sum(myClaims.map((c) => c.total)),
      toTeam: sum(myClaims.map((c) => c.toTeam)),
      toRewardsPool: sum(myClaims.map((c) => c.toPool)),
      unallocated: sum(myClaims.map((c) => c.unallocated)),
    };

    const depositsTotal = sum(myDeposits.map((d) => d.amount));
    const depositsFromAllocation = sum(myDeposits.filter((d) => d.depositor.toLowerCase() === xap).map((d) => d.amount));
    const depositsFromDBA = dba ? sum(myDeposits.filter((d) => d.depositor.toLowerCase() === dba).map((d) => d.amount)) : ZERO;
    const depositsByTeam = depositsTotal - depositsFromAllocation - depositsFromDBA;
    // Everything VeBetterDAO put into this app: its allocation plus DBA top-ups.
    // The pool ratios below are shares of this, so they still add up to 100%.
    const fromVbdTotal = allocation.total + depositsFromDBA;
    const withdrawnByTeam = sum(myWithdrawals.map((w) => w.amount));
    const balanceNow = poolBalances[app.id] ?? ZERO;
    // B3TR leaves the X2EarnRewardsPool only by distributeReward (to users) or
    // withdraw (to the team). So whatever went in and was not withdrawn and is
    // not still there was paid to users. Exact, without reading every payout.
    const paidToUsers = depositsTotal - withdrawnByTeam - balanceNow;

    const myWallets = [...(walletsOf.get(app.id) ?? [])];
    const sharedWith = new Set();
    for (const w of myWallets) for (const other of appsOfWallet.get(w) ?? []) if (other !== app.id) sharedWith.add(other);

    const sent = Object.fromEntries(KINDS.map((k) => [k, ZERO]));
    const received = Object.fromEntries(IN_KINDS.map((k) => [k, ZERO]));
    const recipients = new Map();
    const senders = new Map();
    const sales = [];
    let walletBalance = ZERO;
    for (const w of myWallets) {
      const flows = wallets[w];
      if (!flows) continue;
      walletBalance += flows.balance;
      for (const f of flows.inflows ?? []) {
        received[f.kind] = (received[f.kind] ?? ZERO) + f.value;
        if (f.kind === 'internal') continue;
        const key = f.from.toLowerCase();
        const s = senders.get(key) ?? { address: key, kind: f.kind, amount: ZERO, count: 0 };
        s.amount += f.value;
        s.count += 1;
        senders.set(key, s);
      }
      for (const f of flows.outflows) {
        sent[f.kind] = (sent[f.kind] ?? ZERO) + f.value;
        if (f.kind === 'sold' && f.txId) sales.push(f);
        if (f.kind === 'internal') continue;
        const key = f.to.toLowerCase();
        const r = recipients.get(key) ?? { address: key, kind: f.kind, amount: ZERO, count: 0 };
        r.amount += f.value;
        r.count += 1;
        recipients.set(key, r);
      }
    }
    // Re-sales of B3TR the team wallets bought themselves (#BEASTMODE,
    // 2026-12-12). In time order: every purchase adds to the wallets' own
    // B3TR, every sale uses that first. Only purchases made BEFORE a sale can
    // cover it, so selling app money and buying back later doesn't hide.
    const ownEvents = [];
    for (const w of myWallets) {
      const flows = wallets[w];
      if (!flows) continue;
      for (const f of flows.inflows ?? []) if (f.kind === 'bought') ownEvents.push({ at: f.at ?? 0, buy: true, v: f.value });
      for (const f of flows.outflows) if (f.kind === 'sold') ownEvents.push({ at: f.at ?? 0, buy: false, v: f.value });
    }
    ownEvents.sort((x, y) => x.at - y.at || (x.buy === y.buy ? 0 : x.buy ? -1 : 1));
    let ownAvailable = ZERO;
    let resoldOwn = ZERO;
    for (const e of ownEvents) {
      if (e.buy) ownAvailable += e.v;
      else {
        const take = e.v < ownAvailable ? e.v : ownAvailable;
        resoldOwn += take;
        ownAvailable -= take;
      }
    }
    // App money, wallet by wallet (Vinny, 2026-12-12: "my BaTOG is personal;
    // if nothing touches it from B3TR Beach it shouldn't show"). A team
    // wallet's sales and transfers out count only up to the app money that
    // wallet itself received: team share of allocations, anything from the
    // app's rewards pool, grants / DAO, and transfers from the app's other
    // team wallets. Purchases made before a sale cover it first (own
    // trading). Everything beyond is the wallet's own B3TR.
    const APP_IN = new Set(['allocation', 'pool_withdrawal', 'grants_dao', 'internal']);
    let candSold = ZERO;
    let candOther = ZERO;
    let countedSold = ZERO;
    let countedOther = ZERO;
    for (const w of myWallets) {
      const flows = wallets[w];
      if (!flows) continue;
      const ev = [];
      for (const f of flows.inflows ?? []) if (f.kind === 'bought') ev.push({ at: f.at ?? 0, k: 'buy', v: f.value });
      for (const f of flows.outflows) if (f.kind === 'sold') ev.push({ at: f.at ?? 0, k: 'sell', v: f.value });
      ev.sort((x, y) => x.at - y.at || (x.k === y.k ? 0 : x.k === 'buy' ? -1 : 1));
      let own = ZERO;
      let resold = ZERO;
      for (const e of ev) {
        if (e.k === 'buy') own += e.v;
        else { const t = e.v < own ? e.v : own; resold += t; own -= t; }
      }
      // + B3TR forwarded by a wallet that got a grant (B3TR BEACH's grant went
      // to a receiver first), + granted VOT3 converted back to B3TR.
      const fromVot3 = sum((flows.inflows ?? []).filter((f) => f.kind === 'from_vot3').map((f) => f.value));
      const vot3Grant = grantsTo[w]?.vot3 ?? ZERO;
      const appIn =
        sum((flows.inflows ?? []).filter((f) => APP_IN.has(f.kind) || ((f.kind === 'other_wallet' || f.kind === 'other_contract') && grantsTo[f.from.toLowerCase()])).map((f) => f.value)) +
        (vot3Grant < fromVot3 ? vot3Grant : fromVot3);
      // App money it sent back (to the rewards pool, the DAO, the app's other
      // team wallets) can't also have been sold.
      const returned = sum(flows.outflows.filter((f) => f.kind === 'rewards_pool' || f.kind === 'to_dao' || f.kind === 'internal').map((f) => f.value));
      const appAvail = appIn > returned ? appIn - returned : ZERO;
      const sold = sum(flows.outflows.filter((f) => f.kind === 'sold').map((f) => f.value)) - resold;
      // To other wallets, net per wallet: B3TR that went out and came back
      // from the same wallet is a round trip, not money out.
      const backFrom = new Map();
      for (const f of flows.inflows ?? []) if (f.kind === 'other_wallet') backFrom.set(f.from.toLowerCase(), (backFrom.get(f.from.toLowerCase()) ?? ZERO) + f.value);
      const outTo = new Map();
      for (const f of flows.outflows) if (f.kind === 'other_wallet') outTo.set(f.to.toLowerCase(), (outTo.get(f.to.toLowerCase()) ?? ZERO) + f.value);
      let other = ZERO;
      for (const [to, v] of outTo) { const b = backFrom.get(to) ?? ZERO; if (v > b) other += v - b; }
      candSold += sold;
      candOther += other;
      const out = sold + other;
      if (out <= appAvail) { countedSold += sold; countedOther += other; }
      else if (out > ZERO) { countedSold += (sold * appAvail) / out; countedOther += (other * appAvail) / out; }
    }
    const share = (a, b) => (b > ZERO ? Number((a * 1_000_000n) / b) / 1_000_000 : 1);
    const appMoneyShare = { sold: share(countedSold, candSold), other: share(countedOther, candOther), soldB3tr: countedSold.toString(), otherB3tr: countedOther.toString() };
    const receivedFromVbd = allocation.toTeam + withdrawnByTeam;
    // Rewards this app paid (distributeReward) to its OWN team wallets, or to
    // wallets that have endorsed it. They leave the pool exactly like user
    // rewards, so they sit inside paidToUsers; split them out (Morb,
    // 2026-11-18: VeLottery takes its team share this way, and endorser
    // rewards are "not really payments to users").
    const appKey = app.id.toLowerCase();
    const own = new Set(myWallets);
    let toOwnTeam = ZERO;
    let toOwnTeamUsd = 0;
    for (const w of own) {
      const e = rewardsTo[`${appKey}|${w}`];
      if (e) (toOwnTeam += BigInt(e.wei)), (toOwnTeamUsd += e.usd);
    }
    let toEndorsers = ZERO;
    let toEndorsersUsd = 0;
    let endorsersPaid = 0;
    for (const w of endorsersOf[appKey] ?? []) {
      if (own.has(w)) continue;
      const e = rewardsTo[`${appKey}|${w}`];
      if (e && BigInt(e.wei) > ZERO) (toEndorsers += BigInt(e.wei)), (toEndorsersUsd += e.usd), endorsersPaid++;
    }
    // A hand-reviewed split (src/reviewed.mjs) replaces the guess above.
    const split = payoutSplit[appKey];
    if (split) {
      toOwnTeam = split.team.wei;
      toOwnTeamUsd = split.team.usd;
      toEndorsers = split.endorsers.wei;
      toEndorsersUsd = split.endorsers.usd;
      endorsersPaid = split.endorserWallets.size;
    }
    const paidToRealUsers = paidToUsers - toOwnTeam - toEndorsers;
    // A shared wallet's outflows belong to the whole group, so the sold
    // percentage has to be measured against the whole group's receipts —
    // otherwise one app carries every app's sales (it read 236% in testing).
    const groupReceived = receivedFromVbd + sum([...sharedWith].map((id) => receivedOf.get(id) ?? ZERO));
    // EVERYTHING that came into the wallet(s) from outside — allocation,
    // withdrawals, grants/DAO, purchases, transfers. B3TR is interchangeable,
    // so a sale can't be pinned to one source; it's measured against all of
    // it, and the grants line is shown beside it (B3TR Beach's 605k was a grant).
    const receivedExternal = sum(Object.entries(received).filter(([k]) => k !== 'internal').map(([, v]) => v));

    // Grants: direct (B3TR from a grant source; VOT3 grants count as far as
    // the wallet converted VOT3 back to B3TR) plus ONE hop — a wallet that got
    // a grant and forwarded B3TR here. Counted up to the smaller of what it
    // got as a grant and what it forwarded; it's labelled "via" so readers can
    // check the address themselves.
    // Net of what the team wallet(s) sent that same wallet: the team's own
    // B3TR going out and coming back is not grant money (B3TR BEACH: 200,000
    // went team → grant wallet in March and came back inside the 807,460;
    // Vinny, 2026-12-04).
    const directVot3 = sum(myWallets.map((w) => grantsTo[w]?.vot3 ?? ZERO));
    const grantsDirect = received.grants_dao + (directVot3 < received.from_vot3 ? directVot3 : received.from_vot3);
    const via = [...senders.values()]
      .filter((s) => (s.kind === 'other_wallet' || s.kind === 'other_contract') && grantsTo[s.address])
      .map((s) => {
        const g = grantsTo[s.address].b3tr + grantsTo[s.address].vot3;
        const sentBack = recipients.get(s.address)?.amount ?? ZERO;
        const forwardedNet = s.amount > sentBack ? s.amount - sentBack : ZERO;
        const apps = viaApps.get(s.address) ?? 1;
        // Its whole grant counts as this app's only when it fed this app alone
        // AND passed on at least half of it. A wallet that got 65,500 in DAO
        // payments and sent an app 100 B3TR is not that app's grant receiver.
        const wholeGrant = apps === 1 && forwardedNet * 2n >= g;
        return { address: s.address, forwarded: s.amount, sentBack, forwardedNet, grantReceived: g, counted: g < forwardedNet ? g : forwardedNet, apps, wholeGrant };
      })
      .filter((v) => v.counted > ZERO)
      .sort((a, b) => (b.counted > a.counted ? 1 : -1));
    // Grant receivers the GrantsManager record names for this app (services.mjs):
    // their whole grant is this app's, whether or not they forwarded it.
    for (const c of grantReceivers) {
      if (c.appId.toLowerCase() !== app.id.toLowerCase()) continue;
      const addr = c.wallet.toLowerCase();
      const g = grantsTo[addr] ? grantsTo[addr].b3tr + grantsTo[addr].vot3 : ZERO;
      const have = via.find((v) => v.address === addr);
      if (have) Object.assign(have, { wholeGrant: true, confirmed: c.evidence });
      else if (g > ZERO) via.push({ address: addr, forwarded: ZERO, sentBack: ZERO, forwardedNet: ZERO, grantReceived: g, counted: ZERO, apps: 1, wholeGrant: true, confirmed: c.evidence });
    }
    const grantsTotal = grantsDirect + sum(via.map((v) => v.counted));
    // The whole grant, not just the part that reached the team wallet: what
    // VeBetterDAO paid the team wallet directly plus what it paid each
    // forwarding wallet (B3TR BEACH: 921,290, of which 607,460 reached it).
    // A wallet that passed grant money to several apps: only what reached this one.
    const grantsReceived = grantsDirect + sum(via.map((v) => (v.wholeGrant ? v.grantReceived : v.counted)));

    // ── Value at the time (USD) ──
    const allocUsd = dollars(myClaims.map((c) => [c.total, c.at]));
    const shareUsd = dollars(myClaims.map((c) => [c.toTeam, c.at]));
    const withdrawnUsd = dollars(myWithdrawals.map((w) => [w.amount, w.at]));
    const putBackUsd = dollars(myDeposits.filter((d) => !fromDao(d)).map((d) => [d.amount, d.at]));
    const outs = myWallets.flatMap((w) => wallets[w]?.outflows ?? []);
    const soldUsd = dollars(outs.filter((f) => f.kind === 'sold').map((f) => [f.value, f.at, f.usd]));
    // "Other wallets" is NET per address: B3TR that the same address sent back
    // to the team wallets cancels out what went to it (Fubar, #BEASTMODE,
    // 2026-11-19: 1.6k out to a wallet that had put the same 1.6k in read as
    // "took 1.6k"). Each address's outflows are scaled by (out − back) / out.
    const isOther = (k) => k === 'other_wallet' || k === 'other_contract';
    const backFrom = new Map();
    for (const w of myWallets) {
      for (const f of wallets[w]?.inflows ?? []) {
        if (!isOther(f.kind) || !f.from) continue;
        const k = f.from.toLowerCase();
        backFrom.set(k, (backFrom.get(k) ?? ZERO) + f.value);
      }
    }
    const outBy = new Map();
    for (const f of outs) {
      if (!isOther(f.kind)) continue;
      const k = f.to.toLowerCase();
      if (!outBy.has(k)) outBy.set(k, []);
      outBy.get(k).push(f);
    }
    let otherTotal = 0;
    let otherUnpriced = ZERO;
    let otherNetB3tr = ZERO;
    let otherGrossB3tr = ZERO;
    for (const [k, fs] of outBy) {
      const out = fs.reduce((t, f) => t + f.value, ZERO);
      const back = backFrom.get(k) ?? ZERO;
      const net = out > back ? out - back : ZERO;
      otherGrossB3tr += out;
      otherNetB3tr += net;
      if (net === ZERO) continue;
      const d = dollars(fs.map((f) => [f.value, f.at]));
      const scale = Number((net * 1_000_000n) / out) / 1_000_000;
      otherTotal += d.total * scale;
      otherUnpriced += (d.unpriced * net) / out;
    }
    const otherUsd = { total: Math.round(otherTotal), unpriced: otherUnpriced };
    // Grants in US$ on the day each one arrived (Vinny, 2026-11-28: show the
    // grant next to what the team sold). Same parts as grantsTotal: direct
    // grant transfers, the VOT3 grant as far as it was converted (dated by the
    // conversions), and each forwarding wallet's transfers scaled to the part
    // counted as grant.
    const ins = myWallets.flatMap((w) => wallets[w]?.inflows ?? []);
    const scaled = (fs, part, whole) => {
      if (part <= ZERO || whole <= ZERO) return { total: 0, unpriced: ZERO };
      const d = dollars(fs.map((f) => [f.value, f.at]));
      const k = Number((part * 1_000_000n) / whole) / 1_000_000;
      return { total: d.total * k, unpriced: (d.unpriced * part) / whole };
    };
    const vot3Counted = directVot3 < received.from_vot3 ? directVot3 : received.from_vot3;
    const grantParts = [
      dollars(ins.filter((f) => f.kind === 'grants_dao').map((f) => [f.value, f.at])),
      scaled(ins.filter((f) => f.kind === 'from_vot3'), vot3Counted, received.from_vot3),
      ...via.map((v) => scaled(ins.filter((f) => isOther(f.kind) && f.from?.toLowerCase() === v.address), v.counted, v.forwarded)),
    ];
    const grantsUsd = { total: Math.round(grantParts.reduce((t, d) => t + d.total, 0)), unpriced: grantParts.reduce((t, d) => t + d.unpriced, ZERO) };
    // The whole grant in US$, valued on the days VeBetterDAO paid it, for a
    // wallet whose whole grant is this app's; the reached part otherwise.
    const receivedParts = [
      grantParts[0],
      grantParts[1],
      ...via.map((v, i) => (v.wholeGrant && grantsDated[v.address] ? dollars(grantsDated[v.address]) : grantParts[2 + i])),
    ];
    const grantsReceivedUsd = Math.round(receivedParts.reduce((t, d) => t + d.total, 0));
    const valueUsd = {
      allocation: allocUsd.total,
      takenGross: shareUsd.total + withdrawnUsd.total + Math.round(toOwnTeamUsd),
      putBack: putBackUsd.total,
      takenNet: shareUsd.total + withdrawnUsd.total + Math.round(toOwnTeamUsd) - putBackUsd.total,
      toEndorsers: Math.round(toEndorsersUsd),
      sold: soldUsd.total,
      toOtherWallets: otherUsd.total,
      /** Grants / DAO money the team wallet received, at each day's price. */
      grants: grantsUsd.total,
      /** The whole grant (see teamWallet.grants.received), at the price on the days it was paid. */
      grantsReceived: grantsReceivedUsd,
      /** B3TR to other wallets/contracts: gross, and net of what each address sent back. */
      toOtherWalletsB3tr: { gross: otherGrossB3tr.toString(), net: otherNetB3tr.toString() },
      /** B3TR moved on days with no known price (before pools traded). */
      unpricedB3tr: [allocUsd, withdrawnUsd, soldUsd, otherUsd, grantsUsd].reduce((a, x) => a + x.unpriced, ZERO).toString(),
    };

    return {
      id: app.id,
      name: app.name,
      valueUsd,
      active: app.active,
      teamAllocationPercentage: app.teamAllocationPercentage,
      teamWallets: myWallets,
      confirmedWallets: extraOf.get(app.id) ?? [],
      currentTeamWallet: app.teamWallet.toLowerCase(),
      sharedWalletWith: [...sharedWith],
      rounds: myClaims.length,
      firstRound: myClaims[0]?.round ?? null,
      lastRound: myClaims.at(-1)?.round ?? null,
      perRound: (() => {
        const wd = new Map();
        for (const w of myWithdrawals) {
          const r = roundOfTime(w.at);
          if (r != null) wd.set(r, (wd.get(r) ?? ZERO) + w.amount);
        }
        const rounds = [...new Set([...myClaims.map((c) => c.round), ...wd.keys()])].sort((a, b) => a - b);
        const byRound = new Map(myClaims.map((c) => [c.round, c]));
        return rounds.map((r) => ({
          round: r,
          total: (byRound.get(r)?.total ?? ZERO).toString(),
          withdrawn: (wd.get(r) ?? ZERO).toString(),
        }));
      })(),
      current: (() => {
        const c = myClaims.find((x) => x.round === currentRound);
        return c ? { round: c.round, total: c.total.toString(), toTeam: c.toTeam.toString(), toRewardsPool: c.toPool.toString() } : null;
      })(),
      allocation: str(allocation),
      rewardsPool: str({
        deposits: depositsTotal,
        depositsFromAllocation,
        /** VeBetterDAO's Dynamic Base Allocation top-ups: DAO money, not the team's. */
        depositsFromDBA,
        depositsByTeam,
        withdrawnByTeam,
        balanceNow,
        paidToUsers,
        /** paidToUsers minus what went to the app's own team wallets and its endorsers. */
        paidToRealUsers,
        toOwnTeamAsRewards: toOwnTeam,
        toEndorsers,
      }),
      endorsers: { wallets: (endorsersOf[appKey]?.size ?? 0), paid: endorsersPaid },
      reviewedPayouts: split ? { by: split.reviewedBy, date: split.date } : null,
      teamWallet: {
        receivedFromVeBetterDAO: receivedFromVbd.toString(),
        // Equal to the above unless the wallet is shared; then it covers every app sharing it.
        receivedByWalletGroup: groupReceived.toString(),
        /** Every B3TR transfer INTO the wallet(s), by where it came from. */
        received: str(received),
        receivedExternal: receivedExternal.toString(),
        grants: {
          direct: grantsDirect.toString(),
          via: via.slice(0, 5).map((v) => str(v)),
          /** The part that reached the team wallet(s), net. */
          total: grantsTotal.toString(),
          /** The whole grant: paid to the team wallet or to a wallet that passed some of it on. */
          received: grantsReceived.toString(),
          /** Sent back to the Treasury / GrantsManager / Timelock / multisig. */
          returnedToDao: sent.to_dao.toString(),
        },
        /** The largest proven sales, with their transactions, for anyone to check. */
        resoldOwn: resoldOwn.toString(),
        appMoneyShare,
        largestSales: sales
          .sort((a, b) => (b.value > a.value ? 1 : b.value < a.value ? -1 : 0))
          .slice(0, 5)
          .map((f) => ({ txId: f.txId, at: f.at ?? null, amount: f.value.toString(), ...(f.via ? { via: f.via, hop: f.hop ?? 1 } : {}) })),
        topSenders: [...senders.values()]
          .sort((a, b) => (b.amount > a.amount ? 1 : b.amount < a.amount ? -1 : 0))
          .slice(0, 10)
          .map((s) => ({ ...s, amount: s.amount.toString() })),
        balanceNow: walletBalance.toString(),
        sent: str(sent),
        topRecipients: [...recipients.values()]
          .sort((a, b) => (b.amount > a.amount ? 1 : b.amount < a.amount ? -1 : 0))
          .slice(0, 10)
          .map((r) => ({ ...r, amount: r.amount.toString() })),
      },
      ratios: {
        // Users only: excludes rewards to its own team wallets and endorsers.
        // Shares of everything VeBetterDAO put in (allocation + DBA top-ups);
        // equal to shares of the allocation for apps that got no DBA.
        paidToUsersPctOfAllocation: pct(paidToRealUsers, fromVbdTotal),
        paidOutAllPct: pct(paidToUsers, fromVbdTotal),
        toEndorsersPct: pct(toEndorsers, fromVbdTotal),
        toOwnTeamAsRewardsPct: pct(toOwnTeam, fromVbdTotal),
        // Sold as a share of ALL B3TR the wallet received (falls back to the
        // VeBetterDAO receipts when inflows weren't read).
        soldPctOfTeamReceipts: pct(sent.sold, receivedExternal > ZERO ? receivedExternal : groupReceived),
        grantsShareOfReceiptsPct: pct(grantsTotal, receivedExternal),
        teamSharePct: pct(allocation.toTeam, allocation.total),
        // What the team actually took, NET: the official split plus pool
        // withdrawals, minus what the team put back into its pool. On mainnet
        // almost every app's split is 0% and teams take B3TR by withdrawing.
        // Net, because teams recycle (withdraw, then top the pool up again):
        // gross withdrawals counted that B3TR twice — once as taken, once as
        // paid — and paid% + taken% went over 100% (Vinny, 2026-11-16).
        // With the net figure, every app adds up exactly:
        //   paid + taken (net) + still in pool = allocation   (100%)
        // Net can be negative: the team added more than it took.
        // Net taken now includes rewards the app paid to its own team wallets.
        //   users + endorsers + taken (net) + still in pool = allocation (100%)
        // DBA top-ups are DAO money, not "put back" by the team (2026-12-04):
        //   users + endorsers + taken (net) + still in pool = allocation + DBA (100%)
        takenByTeamPct: pct(receivedFromVbd + toOwnTeam - depositsByTeam, fromVbdTotal),
        takenByTeamGrossPct: pct(receivedFromVbd + toOwnTeam, fromVbdTotal),
        putBackByTeamPct: pct(depositsByTeam, fromVbdTotal),
        stillInPoolPct: pct(balanceNow, fromVbdTotal),
      },
    };
  });

  // The newest round anyone has claimed, and what apps got in it: all-time
  // totals hide emission cuts, the latest round shows them.
  const latestRound = claims.reduce((m, c) => Math.max(m, c.round), 0);
  const inCurrent = claims.filter((c) => c.round === currentRound);
  const totals = str({
    latestRound: BigInt(latestRound),
    latestRoundToApps: sum(claims.filter((c) => c.round === latestRound).map((c) => c.total)),
    currentRound: BigInt(currentRound),
    currentRoundToApps: sum(inCurrent.map((c) => c.total)),
    currentRoundToTeams: sum(inCurrent.map((c) => c.toTeam)),
    currentRoundApps: BigInt(inCurrent.length),
    allocated: sum(out.map((a) => BigInt(a.allocation.total))),
    toTeams: sum(out.map((a) => BigInt(a.allocation.toTeam))),
    withdrawnByTeams: sum(out.map((a) => BigInt(a.rewardsPool.withdrawnByTeam))),
    depositsByTeams: sum(out.map((a) => BigInt(a.rewardsPool.depositsByTeam))),
    dbaToApps: sum(out.map((a) => BigInt(a.rewardsPool.depositsFromDBA))),
    paidToUsers: sum(out.map((a) => BigInt(a.rewardsPool.paidToRealUsers))),
    paidOutAll: sum(out.map((a) => BigInt(a.rewardsPool.paidToUsers))),
    toEndorsers: sum(out.map((a) => BigInt(a.rewardsPool.toEndorsers))),
    toOwnTeamAsRewards: sum(out.map((a) => BigInt(a.rewardsPool.toOwnTeamAsRewards))),
    // Per WALLET, not per app: a wallet shared by two apps is counted once.
    soldUsd: BigInt(
      dollars(Object.values(wallets).flatMap((w) => w.outflows.filter((f) => f.kind === 'sold').map((f) => [f.value, f.at, f.usd]))).total,
    ),
    toOtherWalletsUsd: BigInt(
      dollars(
        Object.values(wallets).flatMap((w) =>
          w.outflows.filter((f) => f.kind === 'other_wallet' || f.kind === 'other_contract').map((f) => [f.value, f.at]),
        ),
      ).total,
    ),
    allocatedUsd: BigInt(out.reduce((a, x) => a + x.valueUsd.allocation, 0)),
    takenNetUsd: BigInt(out.reduce((a, x) => a + x.valueUsd.takenNet, 0)),
    toEndorsersUsd: BigInt(out.reduce((a, x) => a + x.valueUsd.toEndorsers, 0)),
    withdrawnUsd: BigInt(out.reduce((a, x) => a + x.valueUsd.takenGross, 0)),
    putBackUsd: BigInt(out.reduce((a, x) => a + x.valueUsd.putBack, 0)),
    sold: sum(
      Object.values(wallets).flatMap((w) => w.outflows.filter((f) => f.kind === 'sold').map((f) => f.value)),
    ),
  });

  return { apps: out, totals };
}

function str(o) {
  return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'bigint' ? v.toString() : v]));
}

/**
 * The newest round whose claims are (nearly) complete: at least 90% as many
 * claims as the round before it. Otherwise the round before.
 */
export function pickCurrentRound(claims) {
  const count = new Map();
  for (const c of claims) count.set(c.round, (count.get(c.round) ?? 0) + 1);
  const rounds = [...count.keys()].sort((a, b) => b - a);
  if (rounds.length === 0) return 0;
  const [newest, previous] = rounds;
  if (previous === undefined) return newest;
  return count.get(newest) >= 0.9 * count.get(previous) ? newest : previous;
}
