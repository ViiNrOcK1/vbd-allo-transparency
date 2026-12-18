// Hourly VeVote watch (workflow vevote-watch.yml): prints the newest
// proposal's tally, validator vs node split, votes by stake cluster and the
// votes of the last N hours to the public Actions log. Public data only.
//
//   node scripts/vevote-watch.mjs [hours=2]

import { VEVOTE, TOPIC_VOTE, TOPIC_PROPOSAL, SUPPORT, decodeVote, decodeProposal, tallyVotes } from '../site/vevote.js';

const NODE = 'https://mainnet.vechain.org';
const hours = Number(process.argv[2] ?? 2);

async function post(path, body) {
  const r = await fetch(`${NODE}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}
async function logs(criteria) {
  const out = [];
  for (let offset = 0; offset < 50000; offset += 1000) {
    const page = await post('/logs/event', { range: { unit: 'block', from: 0, to: 2 ** 32 - 1 }, options: { offset, limit: 1000 }, criteriaSet: [criteria], order: 'asc' });
    out.push(...page);
    if (page.length < 1000) break;
  }
  return out;
}

const fmt = (n) => Math.round(n).toLocaleString('en-US');

async function main() {
  const best = await fetch(`${NODE}/blocks/best`).then((r) => r.json());
  let labels = { endorsers: {}, clusters: [] };
  try {
    labels = await fetch('https://allocations.b3trbeach.org/data/vevote.json').then((r) => r.json());
  } catch {}
  const proposals = (await logs({ address: VEVOTE, topic0: TOPIC_PROPOSAL })).map(decodeProposal).sort((a, b) => b.startBlock - a.startBlock);
  console.log(`VEVOTE WATCH ${new Date().toISOString()} best block ${best.number}; ${proposals.length} proposals`);
  if (!proposals.length) return;
  const p = proposals[0];
  const state = best.number < p.startBlock ? `NOT STARTED (starts in ~${fmt(((p.startBlock - best.number) * 10) / 3600)} h)` : best.number <= p.endBlock ? `OPEN (ends in ~${fmt(((p.endBlock - best.number) * 10) / 3600)} h)` : 'CLOSED';
  console.log(`PROPOSAL ${p.id} created ${new Date(p.at * 1000).toISOString()} by ${p.proposer} ipfs ${p.cid} blocks ${p.startBlock}-${p.endBlock} ${state}`);
  const votes = (await logs({ address: VEVOTE, topic0: TOPIC_VOTE, topic2: p.id })).map(decodeVote);
  const t = tallyVotes(votes, labels.endorsers);
  console.log(`TALLY voters ${t.voters} weight ${fmt(t.weight)} | For ${fmt(t.by[1])} (${t.n[1]}) | Against ${fmt(t.by[0])} (${t.n[0]}) | Abstain ${fmt(t.by[2])} (${t.n[2]})`);
  console.log(`SPLIT validators ${t.validators.n} = ${fmt(t.validators.weight)} [F ${fmt(t.validators.by[1])} A ${fmt(t.validators.by[0])} Ab ${fmt(t.validators.by[2])}] | nodes ${t.nodes.n} = ${fmt(t.nodes.weight)} [F ${fmt(t.nodes.by[1])} A ${fmt(t.nodes.by[0])} Ab ${fmt(t.nodes.by[2])}]`);
  // Validator endorsers whose stake trail reaches a Foundation genesis or
  // Foundation-linked wallet. A trail is not proof of ownership, and node
  // NFTs are not traced, so this is a floor.
  const lowerLabels = Object.fromEntries(Object.entries(labels.endorsers ?? {}).map(([a, l]) => [a.toLowerCase(), l]));
  const fnd = { n: 0, weight: 0, by: [0, 0, 0] };
  for (const v of votes) {
    if (!lowerLabels[String(v.voter).toLowerCase()]?.anchors?.length) continue;
    fnd.n += 1;
    fnd.weight += v.weight;
    fnd.by[v.support] += v.weight;
  }
  const pct = t.weight ? ((100 * fnd.weight) / t.weight).toFixed(1) : '0.0';
  console.log(`FOUNDATION trail endorsers ${fnd.n} = ${fmt(fnd.weight)} (${pct}% of all weight) [F ${fmt(fnd.by[1])} A ${fmt(fnd.by[0])} Ab ${fmt(fnd.by[2])}] | everyone else [F ${fmt(t.by[1] - fnd.by[1])} A ${fmt(t.by[0] - fnd.by[0])} Ab ${fmt(t.by[2] - fnd.by[2])}]`);
  const name = (id) => labels.clusters?.find((c) => c.id === id)?.name ?? id;
  for (const [id, c] of Object.entries(t.clusters).sort((a, b) => b[1].weight - a[1].weight)) console.log(`CLUSTER ${name(id)} | voted ${c.n} | F ${fmt(c.by[1])} A ${fmt(c.by[0])} Ab ${fmt(c.by[2])}`);
  const since = Date.now() / 1000 - hours * 3600;
  const recent = votes.filter((v) => v.at >= since).sort((a, b) => b.weight - a.weight);
  console.log(`RECENT ${recent.length} votes in the last ${hours} h`);
  for (const v of recent.slice(0, 40)) {
    const l = labels.endorsers?.[v.voter];
    console.log(`VOTE ${new Date(v.at * 1000).toISOString().slice(0, 16)} ${v.voter} ${SUPPORT[v.support]} ${fmt(v.weight)} ${v.validator ? 'validator' : `${v.tokens.length} nodes`}${l?.cluster ? ` ${l.cluster}` : ''}${l?.anchors?.length ? ` trail: ${l.anchors.join('; ')}` : ''} tx ${v.tx}`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
