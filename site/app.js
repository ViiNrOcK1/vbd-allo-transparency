// Renders data/summary.json. No framework, no tracking.

import { renderCharts, sellerRows } from './charts.js?v=__V__';

const EXPLORER = 'https://explore.vechain.org/accounts/';
const TX = 'https://explore.vechain.org/transactions/';
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** wei string → B3TR number (loses precision past 2^53 wei-units of B3TR, which is fine for display). */
const b3 = (wei) => Number(BigInt(wei || '0') / 10n ** 14n) / 1e4;
const fmt = (n) => {
  const a = Math.abs(n);
  if (n === 0) return '0';
  if (a >= 1e6) return (n / 1e6).toFixed(a >= 1e7 ? 1 : 2) + 'M';
  if (a >= 1e3) return (n / 1e3).toFixed(a >= 1e4 ? 0 : 1) + 'k';
  return n.toFixed(a >= 10 ? 0 : 1);
};
/** Whole dollars → "$1.2M". */
const usdTxt = (n) => (n === null || n === undefined ? '—' : (n < 0 ? '−$' : '$') + fmt(Math.abs(n)));
const pctTxt = (p) => (p === null || p === undefined ? '—' : `${p}%`);
const shareTxt = (p) => (p < 1 ? 'under 1%' : `${Math.round(p)}%`);
const short = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;

const KIND_LABEL = {
  sold: 'Sold for another token (swap in a B3TR pool)',
  liquidity: 'Added to a B3TR pool (liquidity)',
  rewards_pool: 'Back into the rewards pool',
  vot3: 'Converted to VOT3',
  to_dao: 'Returned to the DAO treasury / grants',
  vbd_contract: 'Other VeBetterDAO contract',
  other_contract: 'Other contract',
  other_wallet: 'Other wallet',
};

const IN_LABEL = {
  allocation: 'Allocation (team share)',
  pool_withdrawal: 'Withdrawn from its rewards pool',
  grants_dao: 'Grants / DAO / foundation',
  bought: 'Bought (a swap in a B3TR pool, direct or via a router)',
  lp_removed: 'Taken back out of a B3TR pool (liquidity removed)',
  from_vot3: 'Converted back from VOT3',
  vbd_other: 'Other VeBetterDAO contract',
  other_contract: 'Other contract',
  other_wallet: 'Other wallets (likely exchanges / payroll)',
};

let DATA = null;
let sortKey = 'current';
let sortDir = -1;
let open = null;

// The site's pages: which sections each one shows.
const PAGES = {
  overview: { title: '', desc: '', parts: ['#totals', '#guide'] },
  allocation: { title: 'Allocation', desc: 'What each app received from VeBetterDAO, and how it was split between users, endorsers, the team and what is still in the pool.', parts: ['#viz-split', '#viz-rounds'] },
  team: { title: 'Team money', desc: 'What team wallets did with their B3TR: sold, moved to other wallets, or sent to exchanges.', parts: ['#viz-sellers', '#viz-exchanges'] },
  users: { title: 'Users', desc: 'Who the apps paid: wallets, people (linked wallets merged), brand-new wallets, and networks of linked wallets.', parts: ['#viz-users', '#viz-new', '#viz-networks'] },
  market: { title: 'B3TR market', desc: 'Every buy and sell of B3TR in the VeChain DEX pools since the Dec 2026 crash, every 6 hours: totals, and the biggest sellers and buyers.', parts: ['#viz-market'] },
  vevote: { title: 'VeVote', desc: 'The all-stakeholder vote on vevote.vechain.org, live from the VeChain node: the tally, how validators and node holders voted, and validators grouped by who funded their stake.', parts: ['#viz-vevote'] },
  apps: { title: 'All apps', desc: 'Every app in one table. Search or sort, then tap a row to open it: team wallets, what they sold and where the rest went, top recipients, round history.', parts: ['#applist-section'] },
  about: { title: 'How it works', desc: 'What each number means, and the checks every update has to pass.', parts: ['#how', '#checks'] },
};

function rowsOf(apps) {
  return apps.map((a) => ({
    a,
    name: a.name.toLowerCase(),
    current: a.current ? b3(a.current.total) : -1,
    allocated: b3(a.allocation.total),
    paidPct: a.ratios.paidToUsersPctOfAllocation ?? -1,
    teamPct: a.ratios.takenByTeamPct ?? -Infinity,
    sold: sellerRows([a])[0]?.soldCountedB3tr ?? b3(a.teamWallet.sent.sold),
    held: b3(a.teamWallet.balanceNow),
    grants: b3(a.teamWallet.grants?.received ?? a.teamWallet.grants?.total ?? '0'),
  }));
}

/** Net taken (withdrawn + official share − put back). Paid + this + still in pool = 100%. */
function takenCell(a) {
  const r = a.ratios;
  if (r.takenByTeamPct === null || r.takenByTeamPct === undefined) return '—';
  const back = r.putBackByTeamPct ? ` − ${r.putBackByTeamPct}% put back` : '';
  const viaRewards = r.toOwnTeamAsRewardsPct ? `, ${r.toOwnTeamAsRewardsPct}% paid to its own wallets as “rewards”` : '';
  const how = r.teamSharePct
    ? `${r.takenByTeamGrossPct}% incl. official share${viaRewards}${back}`
    : r.takenByTeamGrossPct
      ? `took ${r.takenByTeamGrossPct}%${viaRewards}${back}`
      : '';
  if (r.takenByTeamPct <= 0) {
    const added = b3(a.rewardsPool.depositsByTeam) - b3(a.teamWallet.receivedFromVeBetterDAO);
    return `None<span class="sub">${added > 0 ? `added ${fmt(added)} of its own` : how || 'nothing withdrawn'}</span>`;
  }
  const v = a.valueUsd;
  return `${r.takenByTeamPct}%<span class="sub">${how}${v && v.takenNet > 0 ? ` · ≈${usdTxt(v.takenNet)} then` : ''}</span>`;
}

function renderTotals(d) {
  const t = d.totals;
  const allocated = b3(t.allocated);
  // Shares below are of everything VeBetterDAO put into apps: allocations + DBA top-ups.
  const dbaIn = b3(t.dbaToApps ?? '0');
  const base = allocated + dbaIn;
  const ofBase = dbaIn > 0 ? 'of allocations + DBA top-ups' : 'of allocations';
  const cards = [
    [`Round #${t.currentRound} to apps`, fmt(b3(t.currentRoundToApps)) + ' B3TR', `${t.currentRoundApps} apps · ${fmt(b3(t.currentRoundToTeams))} of it to team wallets`],
    ['Allocated to apps', fmt(allocated) + ' B3TR', `${d.apps.filter((a) => a.rounds > 0).length} apps, all rounds · ≈${usdTxt(Number(t.allocatedUsd ?? 0))} when received${dbaIn > 0 ? ` · plus ${fmt(dbaIn)} in VeBetterDAO DBA top-ups to apps' rewards pools` : ''}`],
    ['Paid to users', fmt(b3(t.paidToUsers)) + ' B3TR', `${base ? ((b3(t.paidToUsers) / base) * 100).toFixed(1) : '—'}% ${ofBase} · not counting rewards apps paid to their own team or endorsers`],
    ['Paid to endorsers', fmt(b3(t.toEndorsers ?? '0')) + ' B3TR', `${base ? ((b3(t.toEndorsers ?? '0') / base) * 100).toFixed(1) : '—'}% ${ofBase} · ≈${usdTxt(Number(t.toEndorsersUsd ?? 0))} at the time · rewards apps paid to wallets that endorse them`],
    (() => {
      const net = b3(t.toTeams) + b3(t.withdrawnByTeams) - b3(t.depositsByTeams ?? '0');
      return ['Taken by teams (net)', fmt(net) + ' B3TR', `${base ? ((net / base) * 100).toFixed(1) : '—'}% ${ofBase} · ≈${usdTxt(Number(t.takenNetUsd ?? 0))} at the time · withdrew ${fmt(b3(t.withdrawnByTeams))}, put back ${fmt(b3(t.depositsByTeams ?? '0'))}`];
    })(),
    (() => {
      // Team money = VeBetterDAO money only (charts.js sellerRows; src/appmoney.mjs).
      const rows = sellerRows(d.apps);
      const sumOf = (k) => rows.reduce((x, r) => x + (r[k] ?? 0), 0);
      return ['Sold by teams (proven)', fmt(sumOf('soldCountedB3tr')) + ' B3TR', `≈${usdTxt(Math.round(sumOf('appSold')))} when sold · VeBetterDAO money swapped for VET or other tokens · not the same as cashed out · not counted: app income (≈${usdTxt(Math.round(sumOf('rev')))}) and the wallets' own B3TR (≈${usdTxt(Math.round(sumOf('own')))})`];
    })(),
    (() => {
      const rows = sellerRows(d.apps);
      const app = rows.reduce((x, r) => x + (r.appOther ?? 0), 0);
      return ['Moved to other wallets', usdTxt(Math.round(app)), 'VeBetterDAO money team wallets sent to other wallets, value when moved · exchanges, payroll or other wallets · the chain can’t show what happened next'];
    })(),
  ];
  $('#totals').innerHTML = cards
    .map(([k, v, s]) => `<div class="card"><div class="k">${esc(k)}</div><div class="v">${esc(v)}</div><div class="s">${esc(s)}</div></div>`)
    .join('');
}

function detailHtml(a) {
  const alloc = b3(a.allocation.total) || 1;
  const toPool = b3(a.allocation.toRewardsPool);
  const toTeam = b3(a.allocation.toTeam);
  const pool = a.rewardsPool;
  const sent = a.teamWallet.sent;
  const max = Math.max(1, ...a.perRound.map((r) => b3(r.total)));
  const bars = a.perRound.map((r) => `<i title="Round ${r.round}: ${fmt(b3(r.total))} B3TR" style="height:${Math.max(2, (b3(r.total) / max) * 100)}%"></i>`).join('');
  const sentRows = Object.entries(KIND_LABEL)
    .map(([k, label]) => [label, b3(sent[k])])
    .filter(([, v]) => v > 0)
    .map(([label, v]) => `<dt>${esc(label)}</dt><dd>${fmt(v)}</dd>`)
    .join('');
  // "Largest recipients": where the team wallet's B3TR went, biggest first.
  // ReCircleCreator (2026-11-18) found the old one-liner hard to read, so each
  // entry now says what the address is, its share of everything sent, and
  // how many transfers it took, in words.
  // Same basis as the list: moves between its own wallets ('internal') excluded.
  const sentTotal = Object.entries(sent).reduce((t, [k, v]) => (k === 'internal' ? t : t + b3(v)), 0) || 1;
  // B3TR that came back FROM the same address is shown on the same line, so
  // a round trip (out and back) reads as one (Fubar, #BEASTMODE, 2026-11-19).
  const backFrom = new Map((a.teamWallet.topSenders ?? []).map((s) => [s.address.toLowerCase(), b3(s.amount)]));
  const recips = a.teamWallet.topRecipients
    .map((r) => {
      const amt = b3(r.amount);
      const n = r.count === 1 ? '1 transfer' : `${r.count} transfers`;
      const back = backFrom.get(r.address.toLowerCase()) ?? 0;
      const net = amt - back;
      const backTxt = back > 0 ? `<br><span class="sub">This address also sent ${fmt(back)} B3TR to the team wallet${net <= 0.5 ? ' — so it all evened out (net 0 or less)' : `, so net ${fmt(net)} out`}.</span>` : '';
      return `<li><span class="rk">${esc(KIND_LABEL[r.kind] ?? r.kind)}</span>
        <a class="addr" href="${EXPLORER}${esc(r.address)}" target="_blank" rel="noopener">${esc(short(r.address))}</a><br>
        <strong>${fmt(amt)} B3TR</strong> · ${shareTxt((amt / sentTotal) * 100)} of all it sent · ${n}${backTxt}</li>`;
    })
    .join('');
  const rx = a.teamWallet.received ?? {};
  const rxRows = Object.entries(IN_LABEL)
    .map(([k, label]) => [label, b3(rx[k]), k])
    .filter(([, v]) => v > 0)
    .map(([label, v, k]) => `<dt${k === 'grants_dao' ? ' class="grant"' : ''}>${esc(label)}</dt><dd${k === 'grants_dao' ? ' class="grant"' : ''}>${fmt(v)}</dd>`)
    .join('');
  const g = a.teamWallet.grants ?? { total: rx.grants_dao ?? '0', via: [] };
  const grants = b3(g.total); // the part that reached this team wallet, net
  const grantsAll = b3(g.received ?? g.total); // the whole grant
  const viaList = g.via ?? [];
  const viaTxt = viaList
    .map((v) => `<a class="addr" href="${EXPLORER}${esc(v.address)}" target="_blank" rel="noopener">${esc(short(v.address))}</a> (${v.confirmed ? `the grant receiver named in the GrantsManager record; got ${fmt(b3(v.grantReceived))}, passed on ${fmt(b3(v.counted))}` : v.wholeGrant ? `got ${fmt(b3(v.grantReceived))}, passed on ${fmt(b3(v.counted))}` : v.apps > 1 ? `got ${fmt(b3(v.grantReceived))} in grants and passed grant money to ${v.apps} apps; ${fmt(b3(v.counted))} here` : `a wallet that got ${fmt(b3(v.grantReceived))} in grants or DAO payments passed on ${fmt(b3(v.counted))}; only that part is counted`}${b3(v.sentBack ?? '0') >= 1 ? ` net of ${fmt(b3(v.sentBack))} the team had sent it` : ''})`)
    .join(', ');
  const notHere = grantsAll - grants;
  const sales = (a.teamWallet.largestSales ?? [])
    .map((s) => `<li><a class="addr" href="${TX}${esc(s.txId)}" target="_blank" rel="noopener">${esc(short(s.txId))}</a> · ${fmt(b3(s.amount))} B3TR${s.at ? ` · ${esc(new Date(s.at * 1000).toISOString().slice(0, 10))}` : ''}${s.via ? ` · sold via <a class="addr" href="${EXPLORER}${esc(s.via)}" target="_blank" rel="noopener">${esc(short(s.via))}</a>${s.hop > 1 ? ` (${s.hop} wallets from the team)` : ''}` : ''}</li>`)
    .join('');
  // Wallets the app collects payments in (subscriptions …): not DAO money,
  // shown apart from the team totals (services.mjs).
  const payBoxes = (DATA.paymentWallets?.[a.id.toLowerCase()] ?? [])
    .map((p) => {
      const ps = (p.sales ?? [])
        .slice(0, 5)
        .map((s) => `<li><a class="addr" href="${TX}${esc(s.txId)}" target="_blank" rel="noopener">${esc(short(s.txId))}</a> · ${fmt(b3(s.amount))} B3TR · ${esc(new Date(s.at * 1000).toISOString().slice(0, 10))}${s.via ? ` · via <a class="addr" href="${EXPLORER}${esc(s.via)}" target="_blank" rel="noopener">${esc(short(s.via))}</a>` : ''}</li>`)
        .join('');
      return `<div class="dbox"><h3>${esc(p.label)} wallet</h3><dl class="kv">
        <dt>Wallet</dt><dd><a class="addr" href="${EXPLORER}${esc(p.wallet)}" target="_blank" rel="noopener">${esc(short(p.wallet))}</a></dd>
        <dt>Received from users</dt><dd>${fmt(b3(p.received))} B3TR</dd>
        <dt>Sold for another token (proven swaps)</dt><dd>${fmt(b3(p.sold))} B3TR · ${usdTxt(p.soldUsd)}</dd>
        <dt>Sent to other wallets</dt><dd>${fmt(b3(p.toOtherWallets))} B3TR</dd>
        <dt>Holding now</dt><dd>${fmt(b3(p.balanceNow))} B3TR</dd>
      </dl>${ps ? `<ol class="recips">${ps}</ol>` : ''}<p class="fine">Users pay the app here directly (confirmed by ${esc(p.confirmedBy)}). It isn’t DAO allocation money, so it’s not in the team totals above, but what the app sells from it is shown.</p></div>`;
    })
    .join('');
  const wallets = a.teamWallets
    .map((w) => {
      const c = (a.confirmedWallets ?? []).find((x) => x.wallet === w);
      return `<a class="addr" href="${EXPLORER}${esc(w)}" target="_blank" rel="noopener">${esc(short(w))}</a>${w === a.currentTeamWallet ? ' (current)' : ''}${c ? ` (${esc(c.label)}: ${esc(c.evidence)}; confirmed by ${esc(c.confirmedBy)} — can be wrong and will be corrected)` : ''}`;
    })
    .join(', ');
  const soldB = b3(a.teamWallet.sent?.sold ?? '0');
  const otherB = b3(a.valueUsd?.toOtherWalletsB3tr?.net ?? '0');
  const upTo = Math.min(grants, soldB + otherB);
  const grantTop = grantsAll > 0
    ? `<div class="grantbox wide"><strong>Grant money: about ${fmt(grantsAll)} B3TR</strong> from VeBetterDAO grants or the DAO treasury, on top of its allocation${viaTxt ? `, paid to ${viaTxt}` : ''}. <strong>${fmt(grants)} B3TR of it reached this team wallet${a.valueUsd?.grants ? ` (${usdTxt(a.valueUsd.grants)} when it arrived)` : ''}.</strong>${notHere >= 1 ? (() => {
      const sold = viaList.reduce((t, v) => t + b3(v.soldElsewhere ?? '0'), 0);
      const soldUsd = viaList.reduce((t, v) => t + (v.soldElsewhereUsd ?? 0), 0);
      const tx = viaList.flatMap((v) => v.soldElsewhereSales ?? []).slice(0, 3).map((s) => `<a class="addr" href="${TX}${esc(s.txId)}" target="_blank" rel="noopener">${esc(short(s.txId))}</a>`).join(', ');
      return sold >= 1
        ? ` The other ${fmt(notHere)} stayed with or left the wallet it was paid to; <strong>${fmt(sold)} B3TR of it was sold from there or from a wallet it passed it on to</strong> (${usdTxt(soldUsd)}${tx ? `: ${tx}` : ''}).${notHere - sold >= 1 ? ` The remaining ${fmt(notHere - sold)} isn’t traced here (staking, voting or still held).` : ''}`
        : ` The other ${fmt(notHere)} stayed with or left the wallet it was paid to, and isn’t traced here.`;
    })() : ''}${upTo >= 1 ? ` The wallet sold ${fmt(soldB)} B3TR and sent ${fmt(otherB)} to other wallets, so <strong>up to ${fmt(upTo)} B3TR of that could be the grant</strong>. B3TR is interchangeable, so the chain can’t say which coins were sold.` : ''}</div>`
    : '';
  return `${grantTop}<div class="dgrid">
    <div class="dbox">
      <h3>Allocation split</h3>
      <div class="flow" aria-hidden="true">
        <i style="width:${(toPool / alloc) * 100}%;background:var(--bar-users)"></i>
        <i style="width:${(toTeam / alloc) * 100}%;background:var(--bar-team)"></i>
      </div>
      <dl class="kv">
        <dt>To rewards pool</dt><dd>${fmt(toPool)}</dd>
        <dt>To team wallet</dt><dd>${fmt(toTeam)}</dd>
        <dt>Rounds claimed</dt><dd>${a.rounds}${a.firstRound ? ` (#${a.firstRound}–#${a.lastRound})` : ''}</dd>
      </dl>
      <div class="rounds" title="Allocation per round">${bars}</div>
    </div>
    <div class="dbox">
      <h3>Rewards pool</h3>
      <dl class="kv">
        <dt>Deposited</dt><dd>${fmt(b3(pool.deposits))}</dd>
        ${b3(pool.depositsFromDBA ?? '0') > 0 ? `<dt>…of which VeBetterDAO DBA top-ups</dt><dd>${fmt(b3(pool.depositsFromDBA))}</dd>` : ''}
        <dt>…of which topped up by team</dt><dd>${fmt(b3(pool.depositsByTeam))}</dd>
        <dt>Paid to users</dt><dd>${fmt(b3(pool.paidToRealUsers ?? pool.paidToUsers))}</dd>
        ${b3(pool.toEndorsers ?? '0') > 0 ? `<dt>Paid to its endorsers (${a.endorsers?.paid ?? 0} of ${a.endorsers?.wallets ?? 0})</dt><dd>${fmt(b3(pool.toEndorsers))}</dd>` : ''}
        ${a.reviewedPayouts ? `<dt>Payout split</dt><dd>by each reward's tag and the team's wallets, checked by ${esc(a.reviewedPayouts.by)} (${esc(a.reviewedPayouts.date)})</dd>` : ''}
        ${b3(pool.toOwnTeamAsRewards ?? '0') > 0 ? `<dt>Paid to its own team wallets as “rewards”</dt><dd>${fmt(b3(pool.toOwnTeamAsRewards))}</dd>` : ''}
        <dt>Withdrawn by team</dt><dd>${fmt(b3(pool.withdrawnByTeam))}</dd>
        <dt>Still in pool</dt><dd>${fmt(b3(pool.balanceNow))}</dd>
      </dl>
    </div>
    <div class="dbox">
      <h3>Team wallet</h3>
      <dl class="kv">
        <dt>Received from VeBetterDAO</dt><dd>${fmt(b3(a.teamWallet.receivedFromVeBetterDAO))}</dd>
        ${a.sharedWalletWith.length ? `<dt>…by all apps sharing the wallet</dt><dd>${fmt(b3(a.teamWallet.receivedByWalletGroup))}</dd>` : ''}
        ${sentRows || '<dt>Sent out</dt><dd>nothing</dd>'}
        <dt>Balance now</dt><dd>${fmt(b3(a.teamWallet.balanceNow))}</dd>
      </dl>
      <p class="fine">Wallet${a.teamWallets.length > 1 ? 's' : ''}: ${wallets}${a.sharedWalletWith.length ? '<br>Shared with other apps: flows can’t be split between them.' : ''}</p>
    </div>
    ${(() => {
      const u = DATA.users?.apps?.[a.id.toLowerCase()];
      if (!u) return '';
      const top = u.topReceiver90;
      return `<div class="dbox"><h3>Users, last 30 / 90 days</h3><dl class="kv">
        <dt>Wallets paid, 30 days</dt><dd>${fmt(u.users30)}</dd>${u.people30 != null && u.people30 !== u.users30 ? `<dt>…as people (linked wallets merged)</dt><dd>${fmt(u.people30)}</dd>` : ''}
        <dt>Wallets paid, 90 days</dt><dd>${fmt(u.users90)}</dd>
        <dt>B3TR paid to them, 90 days</dt><dd>${fmt(u.b3tr90)}</dd>
        ${top ? `<dt>Biggest single receiver</dt><dd>${top.sharePct}%</dd><dt>Top 5 receivers</dt><dd>${u.top5SharePct90}%</dd>` : ''}
      </dl>${top ? `<p class="fine">Biggest receiver: <a class="addr" href="${EXPLORER}${esc(top.address)}" target="_blank" rel="noopener">${esc(short(top.address))}</a> (${fmt(top.b3tr)} B3TR). When one wallet takes most of an app’s rewards, the app may be paying in bulk to a wallet that hands them out by plain transfers, or paying a team wallet it never registered — or it has one very active user. Open the address to check.</p>` : ''}<p class="fine">Not counted as users: the app’s own team wallets and wallets that have endorsed it.</p></div>`;
    })()}
    ${a.valueUsd ? `<div class="dbox"><h3>Value at the time (USD)</h3><dl class="kv">
        <dt>Allocation, when received</dt><dd>${usdTxt(a.valueUsd.allocation)}</dd>
        <dt>Taken by team, net</dt><dd>${usdTxt(a.valueUsd.takenNet)}</dd>
        ${a.valueUsd.putBack ? `<dt>…withdrawn ${usdTxt(a.valueUsd.takenGross)}, put back</dt><dd>${usdTxt(a.valueUsd.putBack)}</dd>` : ''}
        <dt>Sold for another token (proven swaps)</dt><dd>${usdTxt(a.valueUsd.sold)}</dd>
        <dt>Sent to other wallets${(() => {
          const ow = a.valueUsd.toOtherWalletsB3tr;
          return ow && ow.gross !== ow.net ? ` <span class="sub">(net of ${fmt(b3(ow.gross) - b3(ow.net))} B3TR the same addresses sent back)</span>` : '';
        })()}</dt><dd>${usdTxt(a.valueUsd.toOtherWallets)}</dd>
      </dl><p class="fine">Each transfer is valued at that day’s B3TR price. “Sold” means B3TR was swapped for another token (usually VET) — that’s sell pressure on B3TR, but it isn’t proof of cashing out. Cashing out only shows when the money reaches an exchange (see “Sent to exchanges”). “Other wallets” can be exchanges, payroll or other team wallets; the chain can’t prove where it ended up.</p></div>` : ''}
    ${rxRows ? `<div class="dbox"><h3>Where the wallet’s B3TR came from</h3><dl class="kv">${rxRows}</dl>
      <p class="fine">B3TR is interchangeable, so a sale can’t be tied to one source — “sold %” is measured against everything received.</p></div>` : ''}
    ${sales ? `<div class="dbox"><h3>Largest sales</h3><ol class="recips">${sales}</ol><p class="fine">Each is a transaction that swapped B3TR in a pool — open it to check. “Sold via” means the team sent the B3TR to another wallet that had almost no other income, and that wallet (or the next one it passed the B3TR to, followed hop by hop) swapped it within 30 days of receiving it. B3TR sent to an exchange and sold there can’t be seen on-chain, so “sold” is still a floor.</p></div>` : ''}
    ${payBoxes}
    ${recips ? `<div class="dbox"><h3>Largest recipients</h3>
      <p class="fine">The addresses this app’s team wallet sent the most B3TR to, all time, biggest first. The label says what the address is: a B3TR pool (a sale), the app’s own rewards pool, VeBetterDAO, or an <em>other wallet</em> we can’t identify (often an exchange deposit address or payroll, but we don’t assume). Moves between the app’s own wallets aren’t counted. Tap an address to check it on the explorer.</p>
      <ol class="recips">${recips}</ol></div>` : ''}
  </div>`;
}

function render() {
  const q = $('#q').value.trim().toLowerCase();
  const activeOnly = $('#activeOnly').checked;
  const rows = rowsOf(DATA.apps)
    .filter((r) => (!activeOnly || r.a.active) && (!q || r.name.includes(q)))
    .sort((x, y) => (x[sortKey] < y[sortKey] ? -1 : x[sortKey] > y[sortKey] ? 1 : 0) * sortDir);

  document.querySelectorAll('th[data-k]').forEach((th) => {
    if (th.dataset.k === sortKey) th.setAttribute('aria-sort', sortDir > 0 ? 'ascending' : 'descending');
    else th.removeAttribute('aria-sort');
  });

  $('#empty').hidden = rows.length > 0;
  $('#apps tbody').innerHTML = rows
    .map(({ a, current, allocated, paidPct, teamPct, sold, held }) => {
      const soldPct = a.ratios.soldPctOfTeamReceipts;
      const sr = a.valueUsd ? sellerRows([a])[0] : null;
      const u = DATA.users?.apps?.[a.id.toLowerCase()];
      const conc = u?.topReceiver90 && u.topReceiver90.sharePct >= 50 && u.b3tr90 >= 1000;
      const grantB3 = b3(a.teamWallet.grants?.received ?? a.teamWallet.grants?.total ?? a.teamWallet.received?.grants_dao ?? '0');
      const tags = `${grantB3 >= 1 ? `<span class="tag grant" title="VeBetterDAO paid about ${fmt(grantB3)} B3TR in grants or DAO treasury money for this app, to its team wallet or to a wallet that passed it on, on top of its allocation. Open the row for how much reached the team wallet.">grant: ${fmt(grantB3)}</span>` : ''}${a.sharedWalletWith.length ? '<span class="tag">shared wallet</span>' : ''}${a.active ? '' : '<span class="tag off">inactive</span>'}${conc ? `<span class="tag" title="One wallet received ${u.topReceiver90.sharePct}% of this app’s rewards in the last 90 days">1 wallet: ${u.topReceiver90.sharePct}% of rewards</span>` : ''}`;
      const usersLine = DATA.users ? ` · ${fmt(u?.users30 ?? 0)} wallets paid in 30 days` : '';
      const main = `<tr class="row" data-id="${esc(a.id)}" tabindex="0" aria-expanded="${open === a.id}">
        <td class="l"><strong>${esc(a.name)}</strong>${tags}<span class="sub">${a.rounds} rounds${a.lastRound ? ` · last: ${fmt(b3((a.perRound.find((r) => r.round === a.lastRound) ?? { total: '0' }).total))} in #${a.lastRound}` : ''}${usersLine}</span></td>
        <td data-label="Round #${DATA.totals.currentRound}">${current < 0 ? '—' : fmt(current)}</td>
        <td data-label="All-time allocated">${fmt(allocated)}</td>
        <td data-label="Paid to users" title="Paid to users + paid to its endorsers + taken by team + still in the pool = 100% of what VeBetterDAO gave it (allocation + any DBA top-ups)">${pctTxt(paidPct < 0 ? null : paidPct)}<span class="pctbar"><i style="width:${Math.max(0, Math.min(100, paidPct))}%"></i></span>${a.ratios.toEndorsersPct ? `<span class="sub">+ ${a.ratios.toEndorsersPct}% to its endorsers</span>` : ''}${a.ratios.stillInPoolPct ? `<span class="sub">${a.ratios.stillInPoolPct}% still in pool</span>` : ''}</td>
        <td data-label="Taken by team">${takenCell(a)}</td>
        <td data-label="Sold by team" class="${soldPct >= 50 && !(sr && (sr.own >= 0.5 || sr.rev >= 0.5)) ? 'sold-hi' : ''}">${fmt(sold)}<span class="sub">${sr ? `≈${usdTxt(Math.round(sr.appSold))} of VeBetterDAO money${sr.grantSoldElsewhereB3tr >= 1 ? ` (incl. ${fmt(Math.round(sr.grantSoldElsewhereB3tr))} grant B3TR sold from the grant wallet)` : ''}` : `${soldPct === null ? '—' : `${soldPct}% of all received`}${a.valueUsd?.sold ? ` · ${usdTxt(a.valueUsd.sold)}` : ''}`}${a.sharedWalletWith.length ? ' (shared wallet)' : ''}${sr && sr.appOther >= 0.5 ? `<br>+ ${usdTxt(Math.round(sr.appOther))} to other wallets` : ''}${sr && sr.rev >= 0.5 ? `<br>not counted: ${usdTxt(Math.round(sr.rev))} app income` : ''}${sr && sr.own >= 0.5 ? `<br>not counted: ${usdTxt(Math.round(sr.own))} the wallets' own B3TR (${fmt(b3(a.teamWallet.sent.sold))} swapped in all)` : ''}</span></td>
        <td data-label="Team wallet now">${fmt(held)}</td>
      </tr>`;
      return open === a.id ? `${main}<tr class="detail"><td colspan="7">${detailHtml(a)}</td></tr>` : main;
    })
    .join('');
}

async function main() {
  const res = await fetch('data/summary.json', { cache: 'no-cache' });
  if (!res.ok) throw new Error(`summary.json: HTTP ${res.status}`);
  DATA = await res.json();
  const when = new Date(DATA.generatedAt);
  $('#meta').textContent = `Updated ${when.toLocaleString()} · block ${DATA.bestBlock.toLocaleString()} · ${DATA.apps.length} apps`;
  renderTotals(DATA);
  try {
    renderCharts(DATA);
  } catch (e) {
    console.error('charts', e);
  }
  const head = document.getElementById('curHead');
  if (head) head.textContent = `Round #${DATA.totals.currentRound}`;
  render();
  const checks = DATA.checks ?? [];
  if (checks.length && $('#checks')) {
    const bad = checks.filter((c) => c.ok === false).length;
    $('#checks').innerHTML = `<h2>${bad ? `⚠ ${bad} of ${checks.length} cross-checks failed` : `✓ All ${checks.length} cross-checks passed`}</h2>
      <p class="fine">Each run re-reads the same facts from a second, independent place on-chain and compares.</p>
      <ul>${checks.map((c) => `<li>${c.ok ? '✓' : c.ok === null ? '–' : '✗'} ${esc(c.name)}${c.detail ? ` <span class="sub">${esc(c.detail)}</span>` : ''}</li>`).join('')}</ul>`;
    $('#checks').hidden = false;
  }

  // Look up an app (header box, or a shared link ending in ?app=Name): show
  // only that app in the table, open its details and scroll to it.
  $('#applist').innerHTML = [...DATA.apps].sort((x, y) => x.name.localeCompare(y.name)).map((a) => `<option value="${esc(a.name.trim())}"></option>`).join('');
  const showApp = (text, scroll = true) => {
    const t = String(text ?? '').trim().toLowerCase();
    if (!t) return false;
    const a = DATA.apps.find((x) => x.name.trim().toLowerCase() === t) ?? DATA.apps.find((x) => x.name.toLowerCase().includes(t));
    $('#findmsg').textContent = a ? '' : `No app called “${String(text).trim()}”. Pick one from the list.`;
    if (!a) return false;
    $('#q').value = a.name.trim();
    if (!a.active) $('#activeOnly').checked = false;
    open = a.id;
    render();
    history.replaceState(null, '', `?app=${encodeURIComponent(a.name.trim())}#apps`);
    if (scroll) {
      window.dispatchEvent(new HashChangeEvent('hashchange'));
      document.querySelector('#applist-section')?.scrollIntoView({ block: 'start' });
    }
    return true;
  };
  $('#find').addEventListener('submit', (e) => {
    e.preventDefault();
    showApp($('#findq').value);
  });
  $('#findq').addEventListener('change', () => DATA.apps.some((x) => x.name.trim() === $('#findq').value.trim()) && showApp($('#findq').value));
  // Guide boxes whose section has nothing to show this run are left out.
  document.querySelectorAll('#guide a').forEach((link) => {
    if (PAGES[link.getAttribute('href').slice(1)]) return;
    const target = document.querySelector(link.getAttribute('href'));
    if (!target || target.hidden || (target.classList.contains('viz-card') && !target.innerHTML.trim())) link.hidden = true;
  });
  // Pages (Vinny, 2026-11-28: not one long page). One file and one data
  // load; the menu shows one group of sections at a time. Links: #users,
  // #team … or a section's own id (#viz-users), which opens its page.
  const showPage = (name, anchor = null) => {
    const page = PAGES[name] ? name : 'overview';
    for (const [p, def] of Object.entries(PAGES)) for (const sel of def.parts) document.querySelector(sel)?.classList.toggle('pg-off', p !== page);
    document.body.dataset.page = page;
    document.querySelectorAll('#pages a').forEach((a) => (a.dataset.page === page ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
    $('#pagetitle').textContent = PAGES[page].title;
    $('#pagedesc').textContent = PAGES[page].desc;
    $('#pagehead').classList.toggle('pg-off', page === 'overview');
    const el = anchor && document.querySelector(anchor);
    if (el) el.scrollIntoView({ block: 'start' });
    else if (window.scrollY > $('#pages').offsetTop) $('#pages').scrollIntoView({ block: 'start' });
  };
  const route = () => {
    const h = location.hash.slice(1);
    if (PAGES[h]) return showPage(h);
    const owner = h && Object.entries(PAGES).find(([, def]) => def.parts.includes(`#${h}`));
    if (owner) return showPage(owner[0], `#${h}`);
    showPage('overview');
  };
  window.addEventListener('hashchange', route);
  const wanted = new URLSearchParams(location.search).get('app');
  if (wanted) {
    $('#findq').value = wanted;
    showApp(wanted, false);
    showPage('apps');
  } else route();

  $('#q').addEventListener('input', render);
  $('#activeOnly').addEventListener('change', render);
  $('#sortSel').addEventListener('change', (e) => {
    sortKey = e.target.value;
    sortDir = sortKey === 'name' ? 1 : -1;
    render();
  });
  document.querySelectorAll('th[data-k]').forEach((th) =>
    th.addEventListener('click', () => {
      const k = th.dataset.k;
      sortDir = sortKey === k ? -sortDir : k === 'name' ? 1 : -1;
      sortKey = k;
      render();
    }),
  );
  const toggle = (tr) => {
    open = open === tr.dataset.id ? null : tr.dataset.id;
    render();
  };
  $('#apps tbody').addEventListener('click', (e) => {
    const tr = e.target.closest('tr.row');
    if (tr && !e.target.closest('a')) toggle(tr);
  });
  $('#apps tbody').addEventListener('keydown', (e) => {
    const tr = e.target.closest('tr.row');
    if (tr && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      toggle(tr);
    }
  });
}

main().catch((err) => {
  $('#meta').textContent = `Could not load the data: ${err.message}`;
});
