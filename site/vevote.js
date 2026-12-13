// VeVote — VeChain's all-stakeholder vote (vevote.vechain.org), read live
// from a public VeChain node in the browser, so the tally is current without
// waiting for the 6-hour rebuild. Labels for validator endorsers (who funded
// their stake) come from data/vevote.json, built by scripts/vevote-labels.mjs.
//
// Contract: VeVote 0x7d812e8e544bb0c7898ea656b70173e7ef426b4c
// (docs.vevote.vechain.org/for-developers/editor). Events, read off mainnet:
//   VoteCast         topic0 0xcecbe388…  topic1 voter, topic2 proposalId
//                    data: support (0 against, 1 for, 2 abstain), weight
//                    (voting units x100), reason (string), node token ids
//                    (empty for a validator's endorser)
//   ProposalCreated  topic0 0xb27d94df…  topic1 proposalId, topic2 proposer
//                    data: description (IPFS CID), startBlock, duration (blocks)
// Voting power (docs.vevote.vechain.org/vevote/publish-your-docs): staked VET
// / 10,000 x multiplier; a validator = 25M VET x 2.0 = 5,000 units. Power is
// read when the vote is cast. Quorum: 5% of all eligible power.

export const VEVOTE = '0x7d812e8e544bb0c7898ea656b70173e7ef426b4c';
export const TOPIC_VOTE = '0xcecbe388b168cee1f8f12661f8f5a5a93f0e8891f277468bf19c093c656fe862';
export const TOPIC_PROPOSAL = '0xb27d94dfc56ec5753b757fa745803ecbf15fab4b5c2a712e0fa971adc70bc4d4';
export const SUPPORT = ['Against', 'For', 'Abstain'];
const NODE = 'https://mainnet.vechain.org';

const words = (data) => String(data).slice(2).match(/.{64}/g) ?? [];
const addr = (topic) => `0x${String(topic).slice(26)}`.toLowerCase();

/** One VoteCast log → { proposal, voter, origin, support, weight, tokens, at, block, tx }. Pure. */
export function decodeVote(l) {
  const w = words(l.data);
  const arr = parseInt(w[3] ?? '0', 16) / 32;
  const n = Number.isFinite(arr) && w[arr] ? parseInt(w[arr], 16) : 0;
  const tokens = [];
  for (let i = 0; i < n; i++) tokens.push(parseInt(w[arr + 1 + i], 16));
  return {
    proposal: String(l.topics[2]).toLowerCase(),
    voter: addr(l.topics[1]),
    origin: String(l.meta?.txOrigin ?? '').toLowerCase(),
    support: parseInt(w[0], 16),
    weight: parseInt(w[1], 16) / 100,
    tokens,
    validator: tokens.length === 0,
    at: l.meta?.blockTimestamp ?? 0,
    block: l.meta?.blockNumber ?? 0,
    tx: l.meta?.txID ?? '',
  };
}

/** One ProposalCreated log → { id, proposer, cid, startBlock, endBlock, at }. Pure. */
export function decodeProposal(l) {
  const w = words(l.data);
  const off = parseInt(w[0], 16) / 32;
  const len = parseInt(w[off] ?? '0', 16);
  const hex = w.slice(off + 1).join('').slice(0, len * 2);
  let cid = '';
  for (let i = 0; i < hex.length; i += 2) cid += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16));
  const startBlock = parseInt(w[1], 16);
  const duration = parseInt(w[2], 16);
  return { id: String(l.topics[1]).toLowerCase(), proposer: addr(l.topics[2]), cid, startBlock, endBlock: startBlock + duration, at: l.meta?.blockTimestamp ?? 0 };
}

/**
 * Tally a proposal's votes. `labels` = data/vevote.json endorsers map.
 * Returns totals by support, by voter type, and by endorser cluster. Pure.
 */
export function tallyVotes(votes, labels = {}) {
  const t = { voters: 0, weight: 0, by: [0, 0, 0], n: [0, 0, 0], validators: { n: 0, weight: 0, by: [0, 0, 0] }, nodes: { n: 0, weight: 0, by: [0, 0, 0] }, clusters: {} };
  for (const v of votes) {
    t.voters++;
    t.weight += v.weight;
    t.by[v.support] = (t.by[v.support] ?? 0) + v.weight;
    t.n[v.support] = (t.n[v.support] ?? 0) + 1;
    const g = v.validator ? t.validators : t.nodes;
    g.n++;
    g.weight += v.weight;
    g.by[v.support] += v.weight;
    if (v.validator) {
      const c = labels[v.voter]?.cluster ?? 'unclustered';
      const row = (t.clusters[c] ??= { n: 0, weight: 0, by: [0, 0, 0] });
      row.n++;
      row.weight += v.weight;
      row.by[v.support] += v.weight;
    }
  }
  return t;
}

async function post(path, body) {
  const r = await fetch(`${NODE}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`node ${r.status}`);
  return r.json();
}
async function logs(topic0, extra = {}) {
  const out = [];
  for (let offset = 0; offset < 20000; offset += 1000) {
    const page = await post('/logs/event', { range: { unit: 'block', from: 0, to: 2 ** 32 - 1 }, options: { offset, limit: 1000 }, criteriaSet: [{ address: VEVOTE, topic0, ...extra }], order: 'asc' });
    out.push(...page);
    if (page.length < 1000) break;
  }
  return out;
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fmt = (n) => Math.round(n).toLocaleString('en-US');
const short = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const when = (s) => new Date(s * 1000).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';

/** Renders the VeVote card into `el` and refreshes it every minute while the page is open. */
export function vevoteCard(el) {
  if (!el) return;
  el.innerHTML = '<h3>VeVote — live</h3><p class="muted">Loading from the VeChain node…</p>';
  let labels = { endorsers: {}, clusters: [] };
  let selected = null;
  let timer = null;

  const draw = async () => {
    try {
      const [props, best] = await Promise.all([logs(TOPIC_PROPOSAL), fetch(`${NODE}/blocks/best`).then((r) => r.json())]);
      const proposals = props.map(decodeProposal).sort((a, b) => b.startBlock - a.startBlock);
      if (!proposals.length) {
        el.innerHTML = '<h3>VeVote — live</h3><p>No VeVote proposals found yet.</p>';
        return;
      }
      const p = proposals.find((x) => x.id === selected) ?? proposals[0];
      selected = p.id;
      const votes = (await logs(TOPIC_VOTE, { topic2: p.id })).map(decodeVote);
      const t = tallyVotes(votes, labels.endorsers);
      const status = best.number < p.startBlock ? `starts in ~${fmt(((p.startBlock - best.number) * 10) / 3600)} h` : best.number <= p.endBlock ? `open — ends in ~${fmt(((p.endBlock - best.number) * 10) / 3600)} h` : 'closed';
      const pct = (x) => (t.weight ? `${((x / t.weight) * 100).toFixed(1)}%` : '—');
      const bar = (by, total) => total ? `<div class="vv-bar">${by.map((w, i) => (w ? `<span class="vv-s${i}" style="width:${(w / total) * 100}%" title="${SUPPORT[i]}: ${fmt(w)}"></span>` : '')).join('')}</div>` : '';
      const clusterName = (id) => labels.clusters.find((c) => c.id === id)?.name ?? (id === 'unclustered' ? 'Not in a cluster' : id);
      const clusterRows = Object.entries(t.clusters).sort((a, b) => b[1].weight - a[1].weight).map(([id, c]) => `<tr><td>${esc(clusterName(id))}</td><td class="num">${c.n}</td><td class="num">${fmt(c.weight)}</td><td>${bar(c.by, c.weight)}</td><td class="num">${fmt(c.by[1])} / ${fmt(c.by[0])} / ${fmt(c.by[2])}</td></tr>`).join('');
      const top = [...votes].sort((a, b) => b.weight - a.weight || b.at - a.at).slice(0, 40);
      const latest = [...votes].sort((a, b) => b.at - a.at).slice(0, 15);
      const who = (v) => {
        const l = labels.endorsers[v.voter];
        const kind = v.validator ? `validator endorser${l?.validators > 1 ? ` (${l.validators} validators)` : ''}` : `${v.tokens.length} node${v.tokens.length === 1 ? '' : 's'}`;
        const trail = l?.anchors?.length ? ` · stake trail: ${esc(l.anchors.join(', '))}` : '';
        return `${kind}${l?.cluster ? ` · ${esc(clusterName(l.cluster))}` : ''}${trail}`;
      };
      const row = (v) => `<tr><td><a href="https://explore.vechain.org/accounts/${v.voter}" target="_blank" rel="noopener">${short(v.voter)}</a></td><td class="vv-t${v.support}">${SUPPORT[v.support] ?? v.support}</td><td class="num">${fmt(v.weight)}</td><td class="muted">${who(v)}</td><td class="muted">${when(v.at)}</td></tr>`;
      el.innerHTML = `<h3>VeVote — live</h3>
        <div class="vv-pick">${proposals.map((x) => `<button type="button" data-p="${x.id}"${x.id === p.id ? ' aria-pressed="true"' : ''}>${new Date(x.at * 1000).toISOString().slice(0, 10)}</button>`).join(' ')}</div>
        <p><strong>Proposal ${short(p.id)}</strong> · ${status} · blocks ${fmt(p.startBlock)}–${fmt(p.endBlock)} · <a href="https://ipfs.io/ipfs/${esc(p.cid)}" target="_blank" rel="noopener">proposal text (IPFS)</a> · <a href="https://vevote.vechain.org" target="_blank" rel="noopener">vevote.vechain.org</a></p>
        <div class="cards">
          <div class="card"><div class="label">For</div><div class="value vv-t1">${fmt(t.by[1])}</div><div class="sub">${pct(t.by[1])} · ${t.n[1]} voters</div></div>
          <div class="card"><div class="label">Against</div><div class="value vv-t0">${fmt(t.by[0])}</div><div class="sub">${pct(t.by[0])} · ${t.n[0]} voters</div></div>
          <div class="card"><div class="label">Abstain</div><div class="value">${fmt(t.by[2])}</div><div class="sub">${pct(t.by[2])} · ${t.n[2]} voters</div></div>
          <div class="card"><div class="label">Validators' share of the weight</div><div class="value">${t.weight ? `${((t.validators.weight / t.weight) * 100).toFixed(0)}%` : '—'}</div><div class="sub">${t.validators.n} validator endorsers (${fmt(t.validators.weight)}) vs ${t.nodes.n} node holders (${fmt(t.nodes.weight)})</div></div>
        </div>
        <h4>Validator votes by stake cluster</h4>
        <p class="muted">A cluster = validator endorsers whose 25M VET stake came from the same funding wallet. A "stake trail" names a known wallet the stake money passed through. Every VET started in a genesis wallet in 2018, so a trail alone does not prove who owns a validator; shared funders do show coordination.</p>
        <table class="nw"><thead><tr><th>Cluster</th><th class="num">Voted</th><th class="num">Weight</th><th>Split</th><th class="num">For / Against / Abstain</th></tr></thead><tbody>${clusterRows || '<tr><td colspan="5" class="muted">No validator votes yet.</td></tr>'}</tbody></table>
        <h4>Biggest votes</h4>
        <table class="nw"><thead><tr><th>Voter</th><th>Vote</th><th class="num">Weight</th><th>Who</th><th>When</th></tr></thead><tbody>${top.map(row).join('') || '<tr><td colspan="5" class="muted">No votes yet.</td></tr>'}</tbody></table>
        <h4>Latest votes</h4>
        <table class="nw"><thead><tr><th>Voter</th><th>Vote</th><th class="num">Weight</th><th>Who</th><th>When</th></tr></thead><tbody>${latest.map(row).join('') || '<tr><td colspan="5" class="muted">No votes yet.</td></tr>'}</tbody></table>
        <p class="muted">Read live from mainnet.vechain.org every minute while this page is open. Weight = VeVote voting units (validator 5,000; Mjolnir X 2,340; Thunder X 840; Strength X 240 …). Labels as of ${labels.generatedAt ? esc(labels.generatedAt.slice(0, 16).replace('T', ' ')) + ' UTC' : '—'}.</p>`;
      el.querySelectorAll('[data-p]').forEach((b) => b.addEventListener('click', () => { selected = b.dataset.p; draw(); }));
    } catch (e) {
      el.innerHTML = `<h3>VeVote — live</h3><p class="muted">Couldn't reach the VeChain node (${esc(e.message)}). It retries every minute.</p>`;
    }
  };

  fetch('data/vevote.json', { cache: 'no-store' })
    .then((r) => (r.ok ? r.json() : null))
    .then((j) => { if (j) labels = j; })
    .catch(() => {})
    .finally(() => {
      draw();
      timer = setInterval(() => { if (!el.closest('.pg-off')) draw(); }, 60000);
    });
  return () => clearInterval(timer);
}
