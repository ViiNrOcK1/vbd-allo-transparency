// Overview charts across all apps (Pokerdutchie asked for charts on
// 2026-11-19: "an overview of all apps"). Plain SVG/HTML, no library.
//
//   1. Where each app's allocation went: one 100% bar per app, split into
//      paid to users / to its endorsers / taken by team (net) / still in pool.
//      These four add up to the whole allocation (the page's identity check).
//   2. Every round: B3TR allocated to all apps vs withdrawn by teams.
//   3. Users in the last 30 days, top apps, beside each app's share of the
//      latest round's allocation.
//
// Colours: categorical slots 1–3 of the dataviz reference palette, validated
// for both themes on this page's panel colours (blue / aqua / orange
// adjacent: CVD ΔE ≥ 9.2, normal ≥ 20.9). Aqua is under 3:1 on white, so
// every bar also carries its numbers in text and the table below is the
// full table view. "Still in pool" is a neutral grey, not a category.

import { vevoteCard } from './vevote.js?v=__V__';
const b3 = (wei) => Number(BigInt(wei || '0') / 10n ** 14n) / 1e4;
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fmt = (n) => {
  const a = Math.abs(n);
  if (n === 0) return '0';
  if (a >= 1e6) return (n / 1e6).toFixed(a >= 1e7 ? 1 : 2) + 'M';
  if (a >= 1e3) return (n / 1e3).toFixed(a >= 1e4 ? 0 : 1) + 'k';
  return n.toFixed(a >= 10 ? 0 : 1);
};
const pct = (p) => (p === null || p === undefined ? '—' : `${Math.round(p)}%`);

const SEGMENTS = [
  { key: 'users', label: 'Paid to users', cls: 's1' },
  { key: 'endorsers', label: 'To its endorsers', cls: 's3' },
  { key: 'team', label: 'Taken by team (net)', cls: 's2' },
  { key: 'pool', label: 'Still in pool', cls: 'sn' },
];
const ROWS_COLLAPSED = 12;

/** One app's split of its allocation, in % (team share net of top-ups). */
export function splitOf(a) {
  const r = a.ratios ?? {};
  const raw = {
    users: r.paidToUsersPctOfAllocation ?? 0,
    endorsers: r.toEndorsersPct ?? 0,
    team: r.takenByTeamPct ?? 0,
    pool: r.stillInPoolPct ?? 0,
  };
  // A team that put back more than it took has a negative "taken"; the bar
  // can't draw that, so it draws 0 and the text says so.
  const draw = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, Math.max(0, Number(v) || 0)]));
  const sum = Object.values(draw).reduce((t, v) => t + v, 0) || 1;
  return { raw, widths: Object.fromEntries(Object.entries(draw).map(([k, v]) => [k, (v / sum) * 100])) };
}

/** Ecosystem totals per round: { round, allocated, withdrawn } ascending. */
export function perRoundTotals(apps) {
  const by = new Map();
  for (const a of apps) {
    for (const r of a.perRound ?? []) {
      const t = by.get(r.round) ?? { round: r.round, allocated: 0, withdrawn: 0 };
      t.allocated += b3(r.total);
      t.withdrawn += b3(r.withdrawn);
      by.set(r.round, t);
    }
  }
  return [...by.values()].sort((x, y) => x.round - y.round);
}

// ── shared tooltip ──
let tip;
function tooltip() {
  if (tip) return tip;
  tip = document.createElement('div');
  tip.className = 'viz-tip';
  tip.setAttribute('role', 'status');
  tip.hidden = true;
  document.body.appendChild(tip);
  return tip;
}
function showTip(html, x, y) {
  const t = tooltip();
  t.innerHTML = html;
  t.hidden = false;
  const w = t.offsetWidth;
  const h = t.offsetHeight;
  const left = Math.min(Math.max(8, x + 14), window.innerWidth - w - 8);
  const top = y - h - 12 < 8 ? y + 16 : y - h - 12;
  t.style.left = `${left + window.scrollX}px`;
  t.style.top = `${top + window.scrollY}px`;
}
const hideTip = () => tip && (tip.hidden = true);

// ── 1. where the allocation went ──
function splitChart(el, apps, state = { sort: 'allocated', all: false }) {
  const list = apps.filter((a) => b3(a.allocation?.total) > 0);
  const sorters = {
    allocated: (a) => b3(a.allocation.total),
    team: (a) => a.ratios?.takenByTeamPct ?? 0,
    users: (a) => a.ratios?.paidToUsersPctOfAllocation ?? 0,
    // Pokerdutchie: "which app pays the least".
    usersLeast: (a) => -(a.ratios?.paidToUsersPctOfAllocation ?? 0),
  };
  const draw = () => {
    const rows = [...list].sort((x, y) => sorters[state.sort](y) - sorters[state.sort](x));
    const shown = state.all ? rows : rows.slice(0, ROWS_COLLAPSED);
    el.querySelector('.split-rows').innerHTML = shown
      .map((a) => {
        const { raw, widths } = splitOf(a);
        const segs = SEGMENTS.filter((s) => widths[s.key] > 0)
          .map((s) => `<i class="${s.cls}" style="width:${widths[s.key].toFixed(2)}%"></i>`)
          .join('');
        // Fubar (#BEASTMODE): a team that never took anything didn't "put
        // back" — it added its own B3TR. Say which one happened.
        const tookNone = !(a.ratios?.takenByTeamGrossPct > 0);
        const negTxt = tookNone ? `team took none and added its own B3TR (+${pct(-raw.team)})` : `team put back ${pct(-raw.team)} more than it took`;
        const teamTxt = raw.team < 0 ? negTxt : raw.team === 0 && tookNone ? 'team took none' : `${pct(raw.team)} team`;
        const tipHtml = `<strong>${esc(a.name)}</strong><br>${fmt(b3(a.allocation.total))} B3TR allocated, all time<br>${SEGMENTS.map(
          (s) => `<span class="sw ${s.cls}"></span>${s.label}: ${s.key === 'team' && raw.team < 0 ? (tookNone ? `none (added its own B3TR, +${pct(-raw.team)})` : `−${pct(-raw.team)} (put back more than it took)`) : pct(raw[s.key])}`,
        ).join('<br>')}`;
        return `<div class="split-row" tabindex="0" data-tip="${esc(tipHtml)}">
          <div class="split-head"><span class="nm">${esc(a.name)}</span><span class="amt">${fmt(b3(a.allocation.total))} B3TR</span></div>
          <div class="split-bar" aria-hidden="true">${segs}</div>
          <div class="split-txt">${pct(raw.users)} users · ${teamTxt}${raw.endorsers ? ` · ${pct(raw.endorsers)} endorsers` : ''}${raw.pool ? ` · ${pct(raw.pool)} in pool` : ''}</div>
        </div>`;
      })
      .join('');
    const more = el.querySelector('.split-more');
    more.hidden = rows.length <= ROWS_COLLAPSED;
    more.textContent = state.all ? `Show top ${ROWS_COLLAPSED}` : `Show all ${rows.length} apps`;
  };
  el.innerHTML = `<div class="viz-head"><h3>Where each app’s allocation went</h3>
      <label class="viz-ctl">Sort <select>
        <option value="allocated">Most allocated</option>
        <option value="team">Most taken by team</option>
        <option value="users">Most paid to users</option>
        <option value="usersLeast">Least paid to users</option>
      </select></label></div>
    <div class="viz-legend">${SEGMENTS.map((s) => `<span><span class="sw ${s.cls}"></span>${s.label}</span>`).join('')}</div>
    <div class="split-rows"></div>
    <button type="button" class="split-more"></button>
    <p class="fine">Each bar is one app’s whole allocation since it started. The four parts add up to 100%. “Taken by team” is net: what the team took minus what it put back.</p>`;
  el.querySelector('select').value = state.sort;
  el.querySelector('select').addEventListener('change', (e) => {
    state.sort = e.target.value;
    draw();
  });
  el.querySelector('.split-more').addEventListener('click', () => {
    state.all = !state.all;
    draw();
  });
  draw();
}

// ── 2. every round ──
function roundsChart(el, apps) {
  // Stop at the last round whose allocation has been claimed: the round in
  // progress has no allocation yet (it's claimed after the round ends), so
  // drawing it made the line crash to 0 (Vinny, 2026-11-19).
  const all = perRoundTotals(apps);
  const lastClaimed = Math.max(...all.filter((p) => p.allocated > 0).map((p) => p.round), -Infinity);
  const pts = all.filter((p) => p.round <= lastClaimed && (p.allocated > 0 || p.withdrawn > 0));
  if (pts.length < 2) {
    el.hidden = true;
    return;
  }
  // Drawn at the card's real pixel width so text stays 11px on phones too.
  // Card width, falling back to the page width if the card isn't laid out yet.
  const W = Math.max(280, Math.round((el.getBoundingClientRect().width || document.documentElement.clientWidth - 32) - 32));
  const H = W < 520 ? 200 : 260;
  const m = { l: 44, r: 12, t: 12, b: 26 };
  const iw = W - m.l - m.r;
  const ih = H - m.t - m.b;
  const r0 = pts[0].round;
  const r1 = pts.at(-1).round;
  const top = Math.max(...pts.map((p) => Math.max(p.allocated, p.withdrawn))) || 1;
  const mag = 10 ** Math.floor(Math.log10(top / 4));
  const tickStep = [1, 2, 2.5, 5, 10].map((f) => f * mag).find((st) => st * 4 >= top);
  const yMax = tickStep * 4;
  const x = (r) => m.l + ((r - r0) / Math.max(1, r1 - r0)) * iw;
  const y = (v) => m.t + ih - (v / yMax) * ih;
  const path = (k) => pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.round).toFixed(1)},${y(p[k]).toFixed(1)}`).join('');
  const ticks = [0, 1, 2, 3, 4].map((i) => tickStep * i);
  const xt = [];
  const step = Math.max(1, Math.ceil((r1 - r0) / (W < 520 ? 4 : 7) / 5) * 5);
  for (let r = Math.ceil(r0 / step) * step; r <= r1; r += step) xt.push(r);
  const totalAlloc = pts.reduce((t, p) => t + p.allocated, 0);
  const totalWd = pts.reduce((t, p) => t + p.withdrawn, 0);
  el.innerHTML = `<div class="viz-head"><h3>Every round, all apps</h3></div>
    <div class="viz-legend"><span><span class="sw s1"></span>Allocated to apps</span><span><span class="sw s2"></span>Withdrawn by teams from their rewards pools</span></div>
    <svg viewBox="0 0 ${W} ${H}" class="viz-svg" role="img" aria-label="B3TR allocated to all apps and withdrawn by teams, per round, rounds ${r0} to ${r1}">
      ${ticks.map((t) => `<line class="grid" x1="${m.l}" x2="${W - m.r}" y1="${y(t)}" y2="${y(t)}"/><text class="ax" x="${m.l - 6}" y="${y(t) + 4}" text-anchor="end">${fmt(t)}</text>`).join('')}
      ${xt.map((r) => `<text class="ax" x="${x(r)}" y="${H - 8}" text-anchor="${x(r) > W - m.r - 18 ? 'end' : 'middle'}">#${r}</text>`).join('')}
      <path class="ln s1" d="${path('allocated')}"/>
      <path class="ln s2" d="${path('withdrawn')}"/>
      <line class="cross" y1="${m.t}" y2="${m.t + ih}" visibility="hidden"/>
      <circle class="dot s1" r="4" visibility="hidden"/><circle class="dot s2" r="4" visibility="hidden"/>
      <rect class="hit" x="${m.l}" y="${m.t}" width="${iw}" height="${ih}" fill="transparent"/>
    </svg>
    <p class="fine">B3TR per round, all apps together. Since round #${r0}: ${fmt(totalAlloc)} allocated, ${fmt(totalWd)} withdrawn by teams (${pct((totalWd / (totalAlloc || 1)) * 100)}). Withdrawals are counted in the round they happened. Ends at round #${r1}, the last round whose allocation has been claimed; the round in progress is added once it ends.</p>`;
  const svg = el.querySelector('svg');
  const cross = svg.querySelector('.cross');
  const [d1, d2] = svg.querySelectorAll('.dot');
  const move = (clientX, clientY) => {
    const box = svg.getBoundingClientRect();
    const sx = ((clientX - box.left) / box.width) * W;
    const r = Math.round(r0 + ((sx - m.l) / iw) * (r1 - r0));
    const p = pts.reduce((best, q) => (Math.abs(q.round - r) < Math.abs(best.round - r) ? q : best), pts[0]);
    const px = x(p.round);
    cross.setAttribute('x1', px);
    cross.setAttribute('x2', px);
    d1.setAttribute('cx', px);
    d1.setAttribute('cy', y(p.allocated));
    d2.setAttribute('cx', px);
    d2.setAttribute('cy', y(p.withdrawn));
    for (const n of [cross, d1, d2]) n.setAttribute('visibility', 'visible');
    showTip(
      `<strong>Round #${p.round}</strong><br><span class="sw s1"></span>Allocated: ${fmt(p.allocated)} B3TR<br><span class="sw s2"></span>Withdrawn by teams: ${fmt(p.withdrawn)} B3TR`,
      clientX,
      clientY,
    );
  };
  const leave = () => {
    for (const n of [cross, d1, d2]) n.setAttribute('visibility', 'hidden');
    hideTip();
  };
  const hit = svg.querySelector('.hit');
  hit.addEventListener('pointermove', (e) => move(e.clientX, e.clientY));
  hit.addEventListener('pointerdown', (e) => move(e.clientX, e.clientY));
  hit.addEventListener('pointerleave', leave);
}

// Lists show the top TOP_N rows, with a button for every app (Vinny,
// 2026-11-19: every active app, and with "All apps" every app ever listed).
const TOP_N = 15;
function showAllButton(el, total, state, repaint) {
  if (total <= TOP_N) return;
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'split-more';
  b.textContent = state.all ? `Show top ${TOP_N}` : `Show all ${total} apps`;
  b.addEventListener('click', () => {
    state.all = !state.all;
    repaint();
  });
  el.querySelector('.users-rows').after(b);
}

// ── 4. what teams sold / moved out, in dollars at the time ──
/**
 * One row per team wallet: apps that share a wallet are one row (their flows
 * can't be split), so nothing is counted twice. Ranked by sold + moved out.
 */
export function sellerRows(apps) {
  const by = new Map();
  for (const a of apps) {
    const v = a.valueUsd;
    if (!v) continue;
    const key = [...(a.teamWallets ?? [a.currentTeamWallet ?? a.id])].map((w) => String(w).toLowerCase()).sort().join(',');
    const r = by.get(key) ?? { names: [], sold: 0, other: 0, allocated: 0, soldB3tr: 0, otherB3tr: 0, boughtB3tr: 0, grantsUsd: 0, grantsB3tr: 0, grantAllB3tr: 0, grantAllUsd: 0, grantElsewhereB3tr: 0, grantElsewhereUsd: 0 };
    r.names.push(a.name.trim());
    // Same wallet → same flows on every app that shares it: take them once.
    r.sold = Math.max(r.sold, v.sold ?? 0);
    r.other = Math.max(r.other, v.toOtherWallets ?? 0);
    const tok = (x) => (x ? Number(BigInt(x) / 10n ** 18n) : 0);
    r.soldB3tr = Math.max(r.soldB3tr, tok(a.teamWallet?.sent?.sold));
    r.boughtB3tr = Math.max(r.boughtB3tr, tok(a.teamWallet?.received?.bought));
    r.resoldOwnB3tr = Math.max(r.resoldOwnB3tr ?? 0, tok(a.teamWallet?.resoldOwn ?? '0'));
    // App money the wallets ever got: team share of allocations, anything
    // from the app's rewards pool (withdrawals and rewards paid to itself),
    // grants / DAO.
    const rc = a.teamWallet?.received ?? {};
    if (a.teamWallet?.appMoneyShare) r.share = a.teamWallet.appMoneyShare;
    if (a.teamWallet?.appMoneyShare?.reviewed) r.reviewed = a.teamWallet.appMoneyShare.reviewed;
    r.appMoneyB3tr = Math.max(r.appMoneyB3tr ?? 0, tok(rc.allocation) + tok(rc.pool_withdrawal) + Math.max(tok(rc.grants_dao), tok(a.teamWallet?.grants?.total)));
    r.otherB3tr = Math.max(r.otherB3tr, tok(v.toOtherWalletsB3tr?.net));
    // grantsB3tr = the part of the grant that reached the team wallet (what
    // the bar can contain); grantAll = the whole grant; grantElsewhere = grant
    // money sold from the wallet it was paid to, or one it passed it on to.
    r.grantsB3tr = Math.max(r.grantsB3tr, tok(a.teamWallet?.grants?.total));
    r.grantsUsd = Math.max(r.grantsUsd, v.grants ?? 0);
    r.grantAllB3tr = Math.max(r.grantAllB3tr, tok(a.teamWallet?.grants?.received ?? a.teamWallet?.grants?.total));
    r.grantAllUsd = Math.max(r.grantAllUsd, v.grantsReceived ?? v.grants ?? 0);
    const viaList = a.teamWallet?.grants?.via ?? [];
    r.grantElsewhereB3tr = Math.max(r.grantElsewhereB3tr, viaList.reduce((t, x) => t + tok(x.soldElsewhere), 0));
    r.grantElsewhereUsd = Math.max(r.grantElsewhereUsd, viaList.reduce((t, x) => t + (x.soldElsewhereUsd ?? 0), 0));
    r.allocated += v.allocation ?? 0;
    by.set(key, r);
  }
  // Three kinds of money leave a team's wallets (src/appmoney.mjs, Vinny
  // 2026-12-12): VeBetterDAO money (allocation share, rewards pool, grants),
  // app income (paid in by contracts: tickets, subscriptions…), and the
  // wallets' own B3TR (bought, personal, voter rewards). Only VeBetterDAO
  // money is "team money": it's the total and the ranking. Income and own
  // money are shown beside it, never added in.
  for (const r of by.values()) {
    r.resoldB3tr = Math.min(r.resoldOwnB3tr ?? 0, r.soldB3tr);
    r.resold = r.soldB3tr > 0 ? (r.sold * r.resoldB3tr) / r.soldB3tr : 0;
    // Older data without the replay: the whole group against its VeBetterDAO money.
    const candB3tr = r.soldB3tr - r.resoldB3tr + r.otherB3tr;
    const f = candB3tr > 0 ? Math.min(1, r.appMoneyB3tr / candB3tr) : 1;
    const sh = r.share ?? { sold: f, other: f, soldRev: 0, otherRev: 0 };
    const netSold = r.sold - r.resold; // US$ of sales not covered by its own earlier buys
    r.appSold = r.reviewed?.soldUsd != null ? Math.min(netSold, r.reviewed.soldUsd) : netSold * sh.sold;
    r.appOther = r.other * sh.other;
    r.revSold = netSold * (sh.soldRev ?? 0);
    r.revOther = r.other * (sh.otherRev ?? 0);
    r.rev = r.revSold + r.revOther;
    r.own = Math.max(0, r.sold + r.other - r.appSold - r.appOther - r.rev);
    r.soldCountedB3tr = (r.soldB3tr - r.resoldB3tr) * sh.sold;
    r.otherCountedB3tr = r.otherB3tr * sh.other;
    // Grant money inside the team money (up to the grant), sales first.
    const countedB3tr = r.soldCountedB3tr + r.otherCountedB3tr;
    const gShare = countedB3tr > 0 ? Math.min(r.grantsB3tr, countedB3tr) / countedB3tr : 0;
    const g = gShare * (r.appSold + r.appOther);
    r.grantInSold = Math.min(g, r.appSold);
    r.grantInOther = g - r.grantInSold;
    // Grant money sold straight from the wallet the grant was paid to (or one
    // it passed it on to), never through the team wallet: still VeBetterDAO
    // money the team sold (Vinny, 2026-12-12: B3TR BEACH's grant). Added to
    // the team money; it's all grant money.
    r.grantSoldElsewhereB3tr = r.grantElsewhereB3tr;
    r.grantSoldElsewhereUsd = r.grantElsewhereUsd;
    r.appSold += r.grantElsewhereUsd;
    r.soldCountedB3tr += r.grantElsewhereB3tr;
    r.grantInSold += r.grantElsewhereUsd;
    r.grantOutB3tr = Math.min(r.grantsB3tr, countedB3tr) + r.grantElsewhereB3tr;
    r.grantOutPct = r.soldCountedB3tr + r.otherCountedB3tr > 0 ? Math.round((r.grantOutB3tr / (r.soldCountedB3tr + r.otherCountedB3tr)) * 100) : 0;
    r.soldCountedUsd = r.appSold;
    r.rank = r.appSold + r.appOther;
  }
  // Every team wallet, including ones that never sold or moved anything out.
  return [...by.values()].sort((x, y) => y.rank - x.rank || x.names[0].localeCompare(y.names[0]));
}

function sellersChart(el, apps, state = { all: false }, repaint = () => {}) {
  const all = sellerRows(apps);
  if (!all.length) {
    el.hidden = true;
    return;
  }
  const rows = state.all ? all : all.slice(0, TOP_N);
  const max = Math.max(1, ...all.map((r) => r.rank + r.rev + r.own));
  const usd = (n) => '$' + fmt(n);
  const sum = (k) => all.reduce((t, r) => t + r[k], 0);
  el.innerHTML = `<div class="viz-head"><h3>Team money sold or moved out — all time, in US$ at each day’s price</h3></div>
    <div class="viz-legend"><span><span class="sw sg"></span>Grant money (up to)</span><span><span class="sw s2"></span>VeBetterDAO money sold</span><span><span class="sw s4"></span>VeBetterDAO money sent to other wallets</span><span><span class="sw s6"></span>App income (not counted)</span><span><span class="sw s5"></span>The wallets’ own B3TR (not counted)</span></div>
    <div class="users-row sel users-hd" aria-hidden="true"><span></span><span></span><span class="v">Team money</span><span class="v gr">Grants</span><span class="sh">Allocated</span></div>
    <div class="users-rows">${rows
      .map((r) => {
        const name = r.names.join(' + ');
        const elsewhere = r.grantAllB3tr - r.grantsB3tr;
        const grantTip = r.grantAllB3tr >= 1
          ? `<br><span class="sw sg"></span>Grant: ${usd(r.grantAllUsd)} (${fmt(r.grantAllB3tr)} B3TR) when paid` +
            (elsewhere >= 1 ? `<br>&nbsp;&nbsp;${fmt(r.grantsB3tr)} B3TR of it reached the team wallet` : '') +
            (r.grantElsewhereB3tr >= 1 ? `<br>&nbsp;&nbsp;${fmt(r.grantElsewhereB3tr)} B3TR of it sold from the wallet it was paid to (${usd(r.grantElsewhereUsd)}), counted in the team money` : '') +
            (r.grantOutB3tr >= 1 ? `<br>&nbsp;&nbsp;up to ${fmt(r.grantOutB3tr)} B3TR (${r.grantOutPct}%) of the team money that left could be grant money` : '')
          : '';
        const tipHtml = `<strong>${esc(name)}</strong>${r.names.length > 1 ? ' (one shared wallet)' : ''}` +
          `<br><strong>Team money (VeBetterDAO money): ${usd(r.rank)}</strong>` +
          `<br><span class="sw s2"></span>Sold: ${usd(r.appSold)} (${fmt(r.soldCountedB3tr)} B3TR)` +
          (r.grantSoldElsewhereB3tr >= 1 ? `<br>&nbsp;&nbsp;incl. ${usd(r.grantSoldElsewhereUsd)} (${fmt(r.grantSoldElsewhereB3tr)} B3TR) of grant money sold from the wallet the grant was paid to, not the team wallet` : '') +
          `<br><span class="sw s4"></span>Sent to other wallets: ${usd(r.appOther)} (${fmt(r.otherCountedB3tr)} B3TR)` +
          grantTip +
          (r.rev >= 0.5 ? `<br><span class="sw s6"></span>App income sold or moved: ${usd(r.rev)} (B3TR paid in by contracts such as ticket sales or subscriptions; not counted)` : '') +
          (r.own >= 0.5 ? `<br><span class="sw s5"></span>The wallets’ own B3TR: ${usd(r.own)}${r.resoldB3tr >= 1 ? `, incl. ${fmt(r.resoldB3tr)} B3TR they bought themselves and sold again` : ''} (not counted)` : '') +
          (r.reviewed ? `<br>✓ Split confirmed by the team (${esc(r.reviewed.by)}, ${esc(r.reviewed.date)}): counted as VeBetterDAO money in full` : '') +
          `<br>All of it together: ${fmt(r.soldB3tr + (r.grantSoldElsewhereB3tr ?? 0))} B3TR swapped, ${usd(r.sold + r.other + (r.grantSoldElsewhereUsd ?? 0))} sold or moved out` +
          `<br>Allocation was worth ${usd(r.allocated)} when received`;
        const w = (x) => ((x / max) * 100).toFixed(2);
        const g = r.grantInSold + r.grantInOther;
        const seg = (cls, x) => (x >= 0.5 ? `<i class="${cls}" style="width:${w(x)}%"></i>` : '');
        return `<div class="users-row sel" tabindex="0" data-tip="${esc(tipHtml)}">
          <span class="nm">${esc(name)}</span>
          <span class="bar split-bar">${seg('sg', g)}${seg('s2', r.appSold - r.grantInSold)}${seg('s4', r.appOther - r.grantInOther)}${seg('s6', r.rev)}${seg('s5', r.own)}${r.rank + r.rev + r.own < 0.5 ? '<span class="none">none</span>' : ''}</span>
          <span class="v">${usd(r.rank)}${r.rev >= 0.5 ? `<span class="sub">+ ${usd(r.rev)} app income</span>` : ''}${r.own >= 0.5 ? `<span class="sub">+ ${usd(r.own)} own money</span>` : ''}</span>
          <span class="v gr">${r.grantAllB3tr >= 1 ? usd(r.grantAllUsd) : '—'}</span>
          <span class="sh">${usd(r.allocated)}</span>
        </div>`;
      })
      .join('')}</div>
    <p class="fine"><strong>Team money is VeBetterDAO money only</strong>: the team’s share of allocations, anything from the app’s rewards pool, and grants. Each team’s wallets are replayed in time order and every B3TR in them is tracked as one of three kinds, which stay apart however they’re moved (between the team’s wallets, into VOT3 or liquidity and back, out to another wallet and back):</p>
    <ul class="fine">
      <li><strong>VeBetterDAO money</strong> (counted, ranked): ${usd(sum('appSold'))} sold for another token and ${usd(sum('appOther'))} sent to other wallets across all apps. <strong class="grant-t">Violet</strong> is the part that could be grant money (up to the grant). A grant sold straight from the wallet it was paid to, without passing through the team wallet, is counted too.</li>
      <li><strong>App income</strong> (teal, not counted): ${usd(sum('rev'))}. B3TR paid in by contracts that aren’t DEX pools or routers, such as ticket sales, subscriptions or payment contracts.</li>
      <li><strong>The wallets’ own B3TR</strong> (grey, not counted): ${usd(sum('own'))}. B3TR they bought themselves (a sale is covered first by B3TR bought before it), personal B3TR sent in from other wallets, voter rewards. Payments users send straight from their own wallets can’t be told apart from this, so they’re here too.</li>
    </ul>
    <p class="fine">B3TR sent back to the rewards pool or the DAO comes out of the VeBetterDAO money first. A wallet that never received VeBetterDAO money shows nothing as team money. B3TR is interchangeable, so the split is an estimate. Dollars are at each day’s price (hover a row for B3TR); B3TR was worth far more in early 2025, so a big sale this year can be a small dollar figure. “Sold” is a swap we can prove on-chain (usually for VET), not proof of cashing out; exchanges have their own chart. Apps that share one team wallet are one row. Moving B3TR out isn’t wrong in itself — teams pay real costs — this just shows the size.</p>`;
  showAllButton(el, all.length, state, repaint);
}

// ── 3. users vs share of the allocation ──
function usersChart(el, data, state = { all: false }, repaint = () => {}) {
  const u = data.users?.apps;
  if (!u) {
    el.hidden = true;
    return;
  }
  const roundTotal = b3(data.totals?.currentRoundToApps) || 0;
  const rows = data.apps
    .map((a) => {
      const x = u[a.id.toLowerCase()];
      // People = wallets with Passport-linked ones merged (falls back to wallets).
      return { a, wallets: x?.users30 ?? 0, users: x?.people30 ?? x?.users30 ?? 0, new30: x?.new30 ?? null, wallets90: x?.users90 ?? 0, share: roundTotal && a.current ? (b3(a.current.total) / roundTotal) * 100 : null };
    })
    .sort((x, y) => y.users - x.users || y.wallets - x.wallets || x.a.name.localeCompare(y.a.name));
  // Every app in the filter still shows up, but the ones that paid nobody in
  // the last 30 days (ended or inactive apps) are listed in one line below
  // the chart instead of as rows of zeros (Vinny, 2026-11-21).
  const idle = rows.filter((r) => r.wallets === 0 && r.users === 0);
  rows.splice(0, rows.length, ...rows.filter((r) => r.wallets > 0 || r.users > 0));
  const allRows = rows.slice();
  if (!state.all) rows.splice(TOP_N);
  if (!rows.length && !idle.length) {
    el.hidden = true;
    return;
  }
  const idleNote = idle.length
    ? `<p class="fine">${idle.length} app${idle.length === 1 ? '' : 's'} paid nobody in the last 30 days (ended or inactive), so ${idle.length === 1 ? 'it isn’t' : 'they aren’t'} charted: ${idle
        .sort((x, y) => y.wallets90 - x.wallets90 || x.a.name.localeCompare(y.a.name))
        .map((r) => `${esc(r.a.name.trim())}${r.wallets90 ? ` (${r.wallets90.toLocaleString()} wallets in 90 days)` : ''}`)
        .join(', ')}.</p>`
    : '';
  const eco = data.users.ecosystem ?? {};
  const linked = Boolean(data.users.peopleLinked);
  // Bars are scaled to wallets: the solid part is people, the faded rest is
  // the extra wallets merged into them (Vinny: show both, compactly).
  const max = Math.max(1, ...allRows.map((r) => r.wallets || r.users));
  const dupPct = (r) => (r.wallets > 0 ? Math.round((1 - r.users / r.wallets) * 100) : 0);
  // New = wallets whose first reward from any app came in these 30 days.
  const hasNew = linked && data.users.ecosystem?.new30 != null;
  const newPct = (r) => (r.wallets > 0 && r.new30 != null ? Math.round((r.new30 / r.wallets) * 100) : null);
  el.innerHTML = `<div class="viz-head"><h3>${linked ? 'Multi-wallet users &amp; connections · last 30 days' : 'Wallets paid in the last 30 days'}</h3></div>
    ${linked ? '<div class="viz-legend"><span><span class="sw s1"></span>People</span><span><span class="sw s1 faded"></span>Extra wallets merged into them</span></div>' : ''}
    <div class="users-row ${linked ? 'ppl ' : ''}${hasNew ? 'nw ' : ''}users-hd" aria-hidden="true"><span></span><span></span><span class="v">${linked ? 'People' : 'Wallets'}</span>${linked ? '<span class="v">Wallets</span><span class="dp">Dupes</span>' : ''}${hasNew ? '<span class="nw">New</span>' : ''}<span class="sh">Round share</span></div>
    <div class="users-rows">${rows
      .map(
        (r) => `<div class="users-row${linked ? ' ppl' : ''}${hasNew ? ' nw' : ''}" tabindex="0" data-tip="${esc(`<strong>${esc(r.a.name)}</strong><br>${linked ? `${r.users.toLocaleString()} people (${r.wallets.toLocaleString()} wallets, linked ones merged)` : `${r.users.toLocaleString()} wallets`} paid a reward in the last 30 days${hasNew && r.new30 != null ? `<br>${r.new30.toLocaleString()} of the ${r.wallets.toLocaleString()} wallets (${newPct(r)}%) got their first reward from any app in these 30 days` : ''}${r.share === null ? '' : `<br>${r.share.toFixed(1)}% of round #${data.totals.currentRound}’s allocation`}`)}">
          <span class="nm">${esc(r.a.name)}</span>
          <span class="bar">${linked ? `<span class="track" style="width:${Math.max(0.5, ((r.wallets || r.users) / max) * 100).toFixed(2)}%"><i class="s1" style="width:${(r.wallets ? (r.users / r.wallets) * 100 : 100).toFixed(2)}%"></i></span>` : `<i class="s1" style="width:${Math.max(0.5, (r.users / max) * 100).toFixed(2)}%"></i>`}</span>
          <span class="v">${r.users.toLocaleString()}</span>
          ${linked ? `<span class="v wl">${r.wallets.toLocaleString()}</span><span class="dp">${dupPct(r) > 0 ? `−${dupPct(r)}%` : '0%'}</span>` : ''}
          ${hasNew ? `<span class="nw">${newPct(r) === null ? '—' : `${newPct(r)}%`}</span>` : ''}
          <span class="sh">${r.share === null ? '—' : `${r.share < 0.1 ? '<0.1' : r.share.toFixed(1)}%`}</span>
        </div>`,
      )
      .join('')}</div>
    ${idleNote}
    <p class="fine">Who got at least one reward from the app in the last 30 days (not all time; its own team wallets and endorsers left out).${linked ? ' Wallets count as one person when they’re linked in VeBetterDAO’s Passport, when several of them sent most of their rewards to the same wallet, when their first VET/VTHO came from the same wallet and they were set up as a batch for the same app or sent rewards back to it, or when collector wallets passed most of their money on to the same wallet (the usual farm patterns). App and shop payment wallets (e.g. Mugshot subscriptions) and exchanges never link anyone. A few links were checked by hand and are listed with their on-chain evidence in <a href="https://github.com/ViiNrOcK1/vbd-allo-transparency/blob/main/src/reviewed.mjs">src/reviewed.mjs</a>. <strong>These links are estimates from public on-chain data and can be wrong.</strong> We correct them as new evidence comes in, so the numbers stay as accurate as we can make them. Spot a mistake? Tell us and we’ll check it.' : ''}${(() => {
      const sw = data.users.sweeps;
      if (!sw) return '';
      const f = sw.funders;
      return ` In the last 90 days: ${sw.walletsInGroups.toLocaleString()} wallets in ${sw.groups.toLocaleString()} groups that sent their rewards (B3TR or VOT3) to the same wallet${sw.caughtUp ? '' : ` (still reading history: ${sw.coveredDays} of 90 days)`}${f ? `, and ${f.walletsInGroups.toLocaleString()} wallets in ${f.groups.toLocaleString()} groups whose first VET or VTHO came from the same wallet${f.caughtUp ? '' : ` (checked ${f.checkedWallets.toLocaleString()} of ${f.ofWallets.toLocaleString()} wallets so far, so this grows)`}` : ''}. A wallet can be in both.${data.users.groupSizes?.largest?.[0] > 50 ? ` The biggest linked networks have ${data.users.groupSizes.largest.filter((n) => n > 50).map((n) => n.toLocaleString()).join(', ')} reward wallets.` : ''} We count every linked network as one person: deliberate multi-wallet setups are rarely innocent.`;
    })()} Someone running several wallets they never linked still counts several times, so treat this as a ceiling on real users.${hasNew ? ` <strong>New</strong> is the share of the app’s wallets that got their first reward from any app in these 30 days (none in the 60 days before). New wallets are a good thing: that’s what growth looks like. What matters is what they’re for: real people using the app, or wallets made to collect rewards. This column can’t tell the two apart (the links above only catch wallets that move money between each other), so read it as “how much of this app’s activity is brand new”, nothing more.${eco.new30 != null && eco.users30 ? ` Across all apps: ${eco.new30.toLocaleString()} of ${eco.users30.toLocaleString()} wallets (${Math.round((eco.new30 / eco.users30) * 100)}%) are new.` : ''}` : ''} The right column is the app’s share of round #${data.totals.currentRound}’s allocation, so you can compare who has users with who gets the B3TR.${eco.users30 ? ` Across all apps: ${linked && eco.people30 ? `${eco.people30.toLocaleString()} people from ${eco.users30.toLocaleString()} wallets in 30 days (−${Math.round((1 - eco.people30 / eco.users30) * 100)}%)${eco.people90 ? `; ${eco.people90.toLocaleString()} people from ${eco.users90.toLocaleString()} wallets in 90 days (−${Math.round((1 - eco.people90 / eco.users90) * 100)}%)` : ''}` : `${eco.users30.toLocaleString()} different wallets`}.` : ''}</p>`;
  showAllButton(el, allRows.length, state, repaint);
}

/**
 * Each chart has its own Active / All apps filter, Active by default
 * (Pokerdutchie, 2026-11-19: active apps are the priority).
 */
function withFilter(card, draw) {
  let mode = 'active';
  const paint = () => {
    draw(mode);
    const head = card.querySelector('.viz-head');
    if (!head) return;
    const f = document.createElement('div');
    f.className = 'viz-filter';
    f.setAttribute('role', 'group');
    f.setAttribute('aria-label', 'Which apps');
    for (const [m, label] of [['active', 'Active apps'], ['all', 'All apps']]) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.setAttribute('aria-pressed', String(mode === m));
      b.addEventListener('click', () => {
        if (mode === m) return;
        mode = m;
        card.hidden = false;
        paint();
      });
      f.appendChild(b);
    }
    const ctl = head.querySelector('.viz-ctl');
    const box = document.createElement('div');
    box.className = 'viz-ctls';
    box.appendChild(f);
    if (ctl) box.appendChild(ctl);
    head.appendChild(box);
  };
  paint();
  return paint;
}


// ── 5. rewards paid to linked multi-wallet networks (Vinny, 2026-11-21:
// "it should show these numbers so it can be proved from the data alone") ──
export function networkRows(apps, users, win = 90) {
  return apps
    .map((a) => {
      const x = users?.[a.id.toLowerCase()];
      return { a, total: x?.[`b3tr${win}`] ?? 0, net: x?.[`toNetworks${win}`] ?? 0, wallets: x?.[`networkWallets${win}`] ?? 0 };
    })
    .filter((r) => r.net > 0)
    .sort((x, y) => y.net - x.net || x.a.name.localeCompare(y.a.name));
}

function networksChart(el, data, state = { all: false }, repaint = () => {}) {
  const u = data.users?.apps;
  if (!u || !data.users.peopleLinked) {
    el.hidden = true;
    return;
  }
  // 30 / 60 / 90 days (Pokerdutchie, 2026-12-12). Older data only has 90.
  const hasWin = Object.values(u).some((x) => x && 'toNetworks30' in x);
  const win = hasWin ? state.win ?? 30 : 90;
  const allRows = networkRows(data.apps, u, win);
  const rows = state.all ? allRows : allRows.slice(0, TOP_N);
  const nameOf = new Map((data.allApps ?? data.apps).map((a) => [a.id.toLowerCase(), a.name.trim()]));
  const reviewed = data.users.reviewedNetworks ?? [];
  const totalNet = allRows.reduce((t, r) => t + r.net, 0);
  const vcs = (w) => `https://vechainstats.com/account/${w}`;
  const short = (w) => `${w.slice(0, 6)}…${w.slice(-4)}`;
  el.innerHTML = `<div class="viz-head"><h3>Rewards paid to linked multi-wallet networks · last ${win} days</h3></div>
    ${hasWin ? `<p class="mkt-win">${[30, 60, 90].map((d) => `<button type="button" data-netwin="${d}" class="${d === win ? 'on' : ''}">${d} days</button>`).join(' ')}</p>` : ''}
    <div class="users-row users-hd" aria-hidden="true"><span></span><span></span><span class="v">B3TR</span><span class="sh">Of app</span></div>
    <div class="users-rows">${
      rows.length
        ? rows
            .map((r) => {
              const p = r.total ? (r.net / r.total) * 100 : 0;
              return `<div class="users-row" tabindex="0" data-tip="${esc(`<strong>${esc(r.a.name)}</strong><br>${Math.round(r.net).toLocaleString()} of ${Math.round(r.total).toLocaleString()} B3TR in rewards (${win} days) went to ${r.wallets.toLocaleString()} wallets that belong to a linked network of 2+ wallets`)}">
          <span class="nm">${esc(r.a.name)}</span>
          <span class="bar"><i class="s2" style="width:${Math.max(0.5, p).toFixed(2)}%"></i></span>
          <span class="v">${fmt(r.net)}</span>
          <span class="sh">${p < 1 ? '<1' : Math.round(p)}%</span>
        </div>`;
            })
            .join('')
        : '<p class="fine">No rewards went to linked networks in these apps.</p>'
    }</div>
    <p class="fine">B3TR each app paid in the last ${win} days to wallets that belong to a linked network: one person’s 2+ reward wallets paid in the same ${win} days, linked by the rules under the chart above. The bar is that part of the app’s rewards. ${fmt(totalNet)} B3TR across the apps shown. Not every network is a farm (some people simply use two wallets), so the hand-reviewed ones are listed below with their evidence.</p>
    ${
      reviewed.length
        ? `<h4 class="rv-h">Hand-reviewed networks</h4>${reviewed
            .map((n) => {
              const apps = Object.entries(n.byApp90 ?? {}).map(([id, b]) => `${esc(nameOf.get(id) ?? id.slice(0, 10))} ${Math.round(b).toLocaleString()}`);
              const v = n.votes90;
              const votes = v && v.voters
                ? `${v.voters} of these wallets voted in ${v.rounds.length} round${v.rounds.length > 1 ? `s (${v.rounds[0]}–${v.rounds.at(-1)})` : ` (${v.rounds[0]})`}. Vote weight per round, on average: ${Object.entries(v.vot3ByApp)
                    .slice(0, 8)
                    .map(([id, w]) => `${Math.round(w / v.rounds.length).toLocaleString()} VOT3 for ${esc(nameOf.get(id) ?? id.slice(0, 10))}`)
                    .join(', ')}${Object.keys(v.vot3ByApp).length > 8 ? `, and ${Object.keys(v.vot3ByApp).length - 8} more apps` : ''}.`
                : 'No votes from these wallets in the last 90 days.';
              return `<div class="rv">
          <p><strong>${n.rewardWallets90.toLocaleString()} reward wallets · ${n.b3tr90.toLocaleString()} B3TR in 90 days</strong> (${apps.join(' · ') || '—'})</p>
          <p>${votes}</p>
          <p class="fine">${esc(n.evidence)}</p>
          <div class="fine">Reviewed by ${esc(n.reviewedBy)}, ${esc(n.date)}. <details><summary>All ${n.members.length} wallets</summary>${n.members.map((w) => `<a href="${vcs(w)}" rel="noopener">${short(w)}</a>`).join(' ')}</details></div>
        </div>`;
            })
            .join('')}
    <p class="fine"><strong>These links are estimates from public on-chain data and can be wrong.</strong> We correct them as new evidence comes in. Spot a mistake? Tell us and we’ll check it.</p>`
        : ''
    }`;
  showAllButton(el, allRows.length, state, repaint);
  el.querySelectorAll('[data-netwin]').forEach((b) => b.addEventListener('click', () => { state.win = Number(b.dataset.netwin); repaint(); }));
}

// ── new wallets per week (Morb, 2026-11-27: "Mugshot getting hammered by
// farmers, +6.3k new wallets") ──
export function newWalletsCard(el, data) {
  const nw = data.users?.newWallets;
  const u = data.users?.apps;
  if (!nw || !u) {
    el.hidden = true;
    return;
  }
  const name = new Map(data.apps.map((a) => [a.id, a.name.trim()]));
  const rows = Object.entries(u)
    .filter(([, x]) => x.newWallets && x.newWallets.perWeek.some((n) => n > 0))
    .map(([id, x]) => ({ name: name.get(id) ?? id.slice(0, 10), w: x.newWallets.perWeek, linked: x.newWallets.linked7 }))
    .sort((a, b) => b.w[0] - a.w[0])
    .slice(0, 10);
  if (!rows.length) {
    el.hidden = true;
    return;
  }
  const weeks = nw.weeksEnding.map((t) => new Date(t * 1000).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })).reverse();
  const esc2 = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  el.innerHTML = `<h3>New wallets per week, by the app that paid them first</h3>
    <div class="nw-wrap"><table class="nw">
      <thead><tr><th>App</th>${weeks.map((d, i) => `<th class="num">${i === weeks.length - 1 ? 'Last 7 days' : `Week to ${d}`}</th>`).join('')}<th class="num">Last 7 days: already in a multi-wallet network</th></tr></thead>
      <tbody>${rows
        .map((r) => {
          const w = [...r.w].reverse();
          const base = w.slice(0, -1).filter((n) => n > 0);
          const avg = base.length ? base.reduce((a, b) => a + b, 0) / base.length : 0;
          const jump = avg > 0 && w[w.length - 1] >= 3 * avg && w[w.length - 1] >= 200;
          return `<tr><td>${esc2(r.name)}</td>${w.map((n, i) => `<td class="num${i === w.length - 1 && jump ? ' hot' : ''}">${fmt(n)}</td>`).join('')}<td class="num">${fmt(r.linked)}${w[w.length - 1] ? ` (${Math.round((r.linked / w[w.length - 1]) * 100)}%)` : ''}</td></tr>`;
        })
        .join('')}</tbody>
    </table></div>
    <p class="fine">A wallet counts as new in the week of its first reward from any app, with no reward from any app in the ${nw.lookbackDays} days before. It is credited to the app that paid it first. Highlighted: at least 3× that app's usual week and at least 200 wallets. A burst of brand-new wallets on one app is the usual sign of a farm being set up, but it can also be a real marketing push; check the "multi-wallet network" column, which counts the new wallets already linked to others by the rules above (it grows as their rewards move).</p>`;
}

// ── team money sent to exchanges (src/exchanges.mjs) ──
export function exchangesCard(el, data) {
  const ex = data.exchanges;
  const rows = Object.entries(ex?.byApp ?? {})
    .map(([id, t]) => {
      const names = {};
      for (const tok of ['B3TR', 'VET']) for (const [n, e] of Object.entries(t[tok]?.byExchange ?? {})) names[n] = (names[n] ?? 0) + e.usd;
      return {
        name: data.apps.find((a) => a.id === id)?.name.trim() ?? id.slice(0, 10),
        usd: (t.B3TR?.usd ?? 0) + (t.VET?.usd ?? 0),
        b3tr: t.B3TR?.total ?? 0,
        vet: t.VET?.total ?? 0,
        names: Object.entries(names).sort((a, b) => b[1] - a[1]).map(([n]) => n),
      };
    })
    .filter((r) => r.usd > 0 || r.b3tr > 0 || r.vet > 0)
    .sort((a, b) => b.usd - a.usd);
  if (!rows.length) {
    el.hidden = true;
    return;
  }
  const esc2 = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const usd = (n) => '$' + fmt(Math.round(n));
  const show = (all) => {
    const list = all ? rows : rows.slice(0, 12);
    el.innerHTML = `<h3>Team money sent to exchanges, all time</h3>
      <div class="nw-wrap"><table class="nw">
        <thead><tr><th>App</th><th class="num">US$ at the time</th><th class="num">B3TR</th><th class="num">VET</th><th>Exchanges</th></tr></thead>
        <tbody>${list.map((r) => `<tr><td>${esc2(r.name)}</td><td class="num">${usd(r.usd)}</td><td class="num">${fmt(Math.round(r.b3tr))}</td><td class="num">${fmt(Math.round(r.vet))}</td><td>${esc2(r.names.join(', '))}</td></tr>`).join('')}</tbody>
      </table></div>
      ${rows.length > 12 ? `<button class="toggle" type="button">${all ? 'Show top 12' : `Show all ${rows.length} apps`}</button>` : ''}
      <p class="fine">B3TR and VET that team wallets sent straight to an exchange's hot wallet, or to a deposit address (a wallet that passed at least 80% of what it ever sent to one exchange hot wallet; exchanges give each customer their own). VET is mostly what B3TR sales returned. Exchanges: ${esc2(Object.values(ex.wallets).join(', '))} (${esc2(ex.source)}). Other exchanges aren't counted yet, so this is a floor. What happens inside an exchange can't be seen on chain. This can be wrong and will be corrected.</p>`;
    el.querySelector('.toggle')?.addEventListener('click', () => show(!all));
  };
  show(false);
}

// ── B3TR market record (src/market.mjs): every DEX buy and sell since Dec 7 2026 ──
export function marketCard(el, data) {
  const m = data.market;
  if (!m) {
    el.hidden = true;
    return;
  }
  const e2 = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const n = (x) => fmt(Math.round(x));
  const signed = (x) => (x > 0 ? '+' : x < 0 ? '−' : '') + fmt(Math.abs(Math.round(x)));
  const usd = (x) => (x == null ? '—' : '$' + fmt(Math.round(x)));
  const when = (t) => new Date(t * 1000).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric' });
  const wl = (a) => `<a href="https://explore.vechain.org/accounts/${e2(a)}" target="_blank" rel="noopener">${e2(a.slice(0, 6))}…${e2(a.slice(-4))}</a>`;
  const tag = (r) => [r.team ? `team: ${r.team}` : '', r.exchange ? `exchange: ${r.exchange}` : ''].filter(Boolean).map((t) => `<span class="tag">${e2(t)}</span>`).join(' ');
  const h24 = m.windows.h24;
  const price = m.priceNow == null ? '—' : '$' + Number(m.priceNow).toPrecision(3);
  const state = { win: 'h24' };
  const WIN = { h24: 'Last 24 hours', d7: 'Last 7 days', all: 'Since Dec 7, 2026' };
  const list = (rows, key) => rows.length
    ? `<div class="nw-wrap"><table class="nw"><thead><tr><th>#</th><th>Wallet (signer)</th><th class="num">Sold</th><th class="num">Bought</th><th class="num">Net</th><th></th></tr></thead>
      <tbody>${rows.map((r, i) => `<tr><td>${i + 1}</td><td>${wl(r.wallet)}</td><td class="num${key === 'sold' ? ' hot' : ''}">${n(r.sold)}</td><td class="num">${n(r.bought)}</td><td class="num">${signed(r.net)}</td><td>${tag(r)}</td></tr>`).join('')}</tbody></table></div>`
    : '<p class="fine">None in this window.</p>';
  const draw = () => {
    const w = m.windows[state.win];
    const recent = [...m.buckets].reverse().slice(0, 28);
    el.innerHTML = `<h3>B3TR market: every DEX buy and sell</h3>
      <div class="cards">
        <div class="card"><div class="k">Sold, last 24 h</div><div class="v">${n(h24.sold)} B3TR</div></div>
        <div class="card"><div class="k">Bought, last 24 h</div><div class="v">${n(h24.bought)} B3TR</div></div>
        <div class="card"><div class="k">Net, last 24 h</div><div class="v">${signed(h24.bought - h24.sold)}</div><div class="s">${h24.wallets} wallets traded</div></div>
        <div class="card"><div class="k">B3TR price (day)</div><div class="v">${price}</div></div>
      </div>
      <h4>Every 6 hours (last 7 days, newest first)</h4>
      <div class="nw-wrap"><table class="nw"><thead><tr><th>6 h from</th><th class="num">Sold</th><th class="num">Bought</th><th class="num">Net</th><th class="num">Sellers</th><th class="num">Buyers</th><th class="num">≈US$ sold</th></tr></thead>
      <tbody>${recent.map((b) => `<tr><td>${e2(when(b.t))}</td><td class="num">${n(b.sold)}</td><td class="num">${n(b.bought)}</td><td class="num${b.net < -1e6 ? ' hot' : ''}">${signed(b.net)}</td><td class="num">${b.sellers}</td><td class="num">${b.buyers}</td><td class="num">${usd(b.usdSold)}</td></tr>`).join('')}</tbody></table></div>
      <h4>Biggest sellers and buyers</h4>
      <p class="mkt-win">${Object.entries(WIN).map(([k, label]) => `<button type="button" data-win="${k}" class="${k === state.win ? 'on' : ''}">${label}</button>`).join(' ')}</p>
      <p class="fine">${WIN[state.win]}: ${n(w.sold)} sold, ${n(w.bought)} bought by ${w.wallets} wallets.</p>
      <h5>Top sellers</h5>${list(w.sellers, 'sold')}
      <h5>Top buyers</h5>${list(w.buyers, 'bought')}
      <h4>Day by day since Dec 7, 2026</h4>
      <div class="nw-wrap"><table class="nw"><thead><tr><th>Day (UTC)</th><th class="num">Sold</th><th class="num">Bought</th><th class="num">Net</th><th class="num">Trades</th><th class="num">Price</th></tr></thead>
      <tbody>${[...m.daily].reverse().map((d) => `<tr><td>${e2(d.day)}</td><td class="num">${n(d.sold)}</td><td class="num">${n(d.bought)}</td><td class="num">${signed(d.net)}</td><td class="num">${d.trades}</td><td class="num">${d.price == null ? '—' : '$' + Number(d.price).toPrecision(3)}</td></tr>`).join('')}</tbody></table></div>
      <p class="fine">Liquidity since Dec 7: ${n(m.liquidity.added)} B3TR added to the pools, ${n(m.liquidity.removed)} removed (not counted as trades).</p>
      <p class="fine">${e2(m.method)} Wallets are shown as the chain records them; a big seller here isn't accused of anything, and everyone is free to trade. Updated every 6 hours.</p>`;
    el.querySelectorAll('[data-win]').forEach((b) => b.addEventListener('click', () => { state.win = b.dataset.win; draw(); }));
  };
  draw();
}

export function renderCharts(data) {
  const root = document.getElementById('charts');
  if (!root || !data?.apps?.length) return;
  root.innerHTML = `<h2>Charts — all apps</h2>
    <div class="viz-card" id="viz-split"></div>
    <div class="viz-card" id="viz-sellers"></div>
    <div class="viz-card" id="viz-rounds"></div>
    <div class="viz-card" id="viz-users"></div>
    <div class="viz-card" id="viz-new"></div>
    <div class="viz-card" id="viz-exchanges"></div>
    <div class="viz-card" id="viz-networks"></div>
    <div class="viz-card" id="viz-market"></div>
    <div class="viz-card" id="viz-vevote"></div>`;
  const pick = (mode) => (mode === 'all' ? data.apps : data.apps.filter((a) => a.active));
  // Visible BEFORE drawing, so the line chart measures its real width (it was
  // measuring a hidden card and drawing at 280px, then scaling up huge).
  root.hidden = false;
  const splitState = { sort: 'allocated', all: false };
  withFilter(root.querySelector('#viz-split'), (mode) => splitChart(root.querySelector('#viz-split'), pick(mode), splitState));
  const sellersState = { all: false };
  let repaintSellers = () => {};
  repaintSellers = withFilter(root.querySelector('#viz-sellers'), (mode) => sellersChart(root.querySelector('#viz-sellers'), pick(mode), sellersState, () => repaintSellers()));
  const rounds = root.querySelector('#viz-rounds');
  const repaintRounds = withFilter(rounds, (mode) => roundsChart(rounds, pick(mode)));
  let lastW = rounds.clientWidth;
  const onResize = () => {
    if (!rounds.clientWidth || Math.abs(rounds.clientWidth - lastW) < 40) return; // 0 = its page isn't showing
    lastW = rounds.clientWidth;
    repaintRounds();
  };
  if (typeof ResizeObserver === 'function') new ResizeObserver(onResize).observe(rounds);
  else window.addEventListener('resize', onResize);
  const usersState = { all: false };
  let repaintUsers = () => {};
  repaintUsers = withFilter(root.querySelector('#viz-users'), (mode) => usersChart(root.querySelector('#viz-users'), { ...data, apps: pick(mode) }, usersState, () => repaintUsers()));
  newWalletsCard(root.querySelector('#viz-new'), data);
  exchangesCard(root.querySelector('#viz-exchanges'), data);
  try { marketCard(root.querySelector('#viz-market'), data); } catch (e) { console.error('market', e); }
  try { vevoteCard(root.querySelector('#viz-vevote')); } catch (e) { console.error('vevote', e); }
  const netState = { all: false };
  let repaintNet = () => {};
  repaintNet = withFilter(root.querySelector('#viz-networks'), (mode) => networksChart(root.querySelector('#viz-networks'), { ...data, apps: pick(mode), allApps: data.apps }, netState, () => repaintNet()));
  // Hover and keyboard focus show the same tooltip for bar rows.
  const at = (e) => e.target.closest?.('[data-tip]');
  root.addEventListener('pointermove', (e) => {
    const t = at(e);
    if (t) showTip(t.dataset.tip, e.clientX, e.clientY);
    else if (!e.target.closest?.('svg')) hideTip();
  });
  root.addEventListener('pointerleave', hideTip);
  root.addEventListener('focusin', (e) => {
    const t = at(e);
    if (!t) return;
    const b = t.getBoundingClientRect();
    showTip(t.dataset.tip, b.left + 20, b.top);
  });
  root.addEventListener('focusout', hideTip);
}
