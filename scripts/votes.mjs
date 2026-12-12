// How the top B3TR sellers voted on the B3TR governor before they sold
// (Vinny, 2026-12-12). VoteCast(address indexed voter, uint256 indexed
// proposalId, uint8 support, uint256 weight, uint256 power, string reason):
// support 0 = against, 1 = for, 2 = abstain.
//
//   workflow input investigate=votes[:hours]   (sell window, default 120)
//
// Public log: counts only. Addresses: investigate/out.json (encrypted).
import { readFile, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { toEventSelector } from 'viem';
import { MAINNET } from '../src/abi.mjs';

const say = (...a) => console.log('[votes]', ...a);
const NODE = 'https://mainnet.vechain.org';
const HOURS = Number(String(process.env.APP ?? '').split(':')[1] || 120);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function req(p, b) {
  for (let i = 0; ; i++) {
    const r = await fetch(NODE + p, b ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) } : undefined).catch(() => null);
    if (r?.ok) return r.json();
    if (i >= 6) throw new Error(`HTTP ${r?.status} ${p}`);
    await sleep(1500 * (i + 1));
  }
}
const pad = (a) => '0x' + '0'.repeat(24) + a.toLowerCase().slice(2);
const T_VOTE = toEventSelector('VoteCast(address,uint256,uint8,uint256,uint256,string)');
const iso = (ts) => new Date(ts * 1000).toISOString().slice(0, 16);
const units = (h) => Number(BigInt(h) / 10n ** 18n);
const ascii = (hex) => Buffer.from(hex.slice(2), 'hex').toString('latin1').replace(/[^\x20-\x7e\n]+/g, ' ').replace(/\s{2,}/g, ' ').trim();

execFileSync('node', ['scripts/dumps.mjs'], { stdio: 'inherit', env: { ...process.env, APP: `dumps:${HOURS}` } });
const D = JSON.parse(await readFile('investigate/out.json', 'utf8'));
const sellers = (D.allSellers ?? []).sort((a, b) => b.b3tr - a.b3tr).slice(0, 60);
const best = await req('/blocks/best');
const from = best.number - Math.ceil((60 * 86400) / 10);
const votes = [];
for (const s of sellers) {
  const logs = await req('/logs/event', { range: { unit: 'block', from, to: best.number }, options: { offset: 0, limit: 1000 }, criteriaSet: [{ address: MAINNET.b3trGovernor, topic0: T_VOTE, topic1: pad(s.wallet) }], order: 'asc' });
  for (const l of logs) votes.push({ wallet: s.wallet, sold: s.b3tr, proposalId: BigInt(l.topics[2]).toString(), support: ['against', 'for', 'abstain'][parseInt(l.data.slice(2, 66), 16)] ?? 'other', weight: units('0x' + l.data.slice(66, 130)), at: iso(l.meta.blockTimestamp) });
}
const ids = [...new Set(votes.map((v) => v.proposalId))];
const proposals = {};
for (const id of ids) {
  const hex = '0x' + BigInt(id).toString(16).padStart(64, '0');
  const logs = await req('/logs/event', { range: { unit: 'block', from: 0, to: best.number }, options: { offset: 0, limit: 5 }, criteriaSet: [{ address: MAINNET.b3trGovernor, topic1: hex }], order: 'asc' });
  const first = logs[0];
  proposals[id] = { created: first ? iso(first.meta.blockTimestamp) : null, text: first ? ascii(first.data).slice(0, 600) : null };
  // Whole-electorate tally for context.
  const all = [];
  for (let offset = 0; offset < 20000; offset += 1000) {
    const page = await req('/logs/event', { range: { unit: 'block', from, to: best.number }, options: { offset, limit: 1000 }, criteriaSet: [{ address: MAINNET.b3trGovernor, topic0: T_VOTE, topic2: hex }], order: 'asc' });
    all.push(...page);
    if (page.length < 1000) break;
  }
  const t = { for: 0, against: 0, abstain: 0, voters: all.length };
  for (const l of all) { const k = ['against', 'for', 'abstain'][parseInt(l.data.slice(2, 66), 16)]; if (k) t[k] += units('0x' + l.data.slice(66, 130)); }
  proposals[id].tally = t;
}
const bySupport = {};
for (const v of votes) bySupport[v.support] = (bySupport[v.support] ?? 0) + 1;
say(`${votes.length} votes by the top ${sellers.length} sellers in the last 60 days on ${ids.length} proposals; ${JSON.stringify(bySupport)}`);
await writeFile('investigate/out.json', JSON.stringify({ votes, proposals }));
say('done');
