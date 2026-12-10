// X-node participation over the last N allocation rounds (BreakingBallz,
// 2026-12-07: "the amount of xnodes that voted, had a gm nft, and 4 weekly
// actions across the last 50 rounds").
//
//   workflow input investigate=xnodes:<N>      (default 50)
//
// Read-only. The public log gets COUNTS ONLY; no address is printed.
//
// Definitions (per completed round r, snapshot block S = roundSnapshot(r)):
//   X-node       a StargateNFT token for which isXToken(id) is true TODAY and
//                that already existed (was minted) at S. X-nodes burned before
//                today are not in the set; each round reports its denominator.
//   wallets      the token's owner at S (from Transfer history) and its
//                manager at S (StargateNFT TokenManagerAdded/Removed and the
//                older NodeManagement NodeDelegated history), plus every
//                veDelegate pool owned TODAY by either (votes cast by a pool),
//                plus EVERY contract that voted in the window and whose
//                owner() TODAY is that wallet (veDelegate Lock to Earn and any
//                other smart-wallet product; Vinny 2026-12-08: "Vedelegate
//                does lock to earn ... it's a separate address").
//   voted        XAllocationVoting.hasVoted(r, w) for the owner/manager or one
//                of their pools (covers manual votes and auto-voting), or an
//                AllocationVoteCast for round r from a contract they own.
//                Rows also give the old number (without owned contracts).
//   GM           GalaxyMember.getSelectedTokenIdAtBlock(w, S) != 0 for the
//                owner or manager; GM level = levelOf(that token) TODAY
//                (level 1 = Earth; 2+ = Moon or higher, paid or node-attached).
//   4 actions    >= 4 RegisteredAction events from VeBetterPassport with
//                user = w and round = r (every X2Earn reward registers one).
//                userRoundActionCount(w, r) is read too as a cross-check: that
//                counter only exists from the passport upgrade of ~round 92,
//                so earlier rounds read 0 there even for active wallets.
//   qualifies    ONE wallet (owner or manager) meets voted + GM + 4 actions
//                (its vote may come through its own veDelegate pool).
//                "owner-only" = that wallet is the owner.
import { mkdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { decodeAbiParameters, encodeFunctionData, parseAbi, toEventSelector } from 'viem';

const say = (...a) => console.log('[xnodes]', ...a);
const NODE = 'https://mainnet.vechain.org';
const N = Number(String(process.env.APP ?? '').split(':')[1] || 50);
const BATCH = 80; // clauses per /accounts/* call
const CONC = 6;

const STARGATE_NFT = '0x1856c533ac2d94340aaa8544d35a5c1d4a21dee7';
const XAV = '0x89A00Bb0947a30FF95BEeF77a66AEdE3842Fe5B7';
const GM = '0x93B8cD34A7Fc4f53271b9011161F7A2B5fEA9D1F';
const PASSPORT = '0x35a267671d8EDD607B2056A9a13E7ba7CF53c8b3';
const VD_NFT = '0xfc32a9895C78CE00A1047d602Bd81Ea8134CC32b';
const B3TR = '0x5ef79995FE8a89e0812330E4378eB2660ceDe699';
const VOT3 = '0x76Ca782B59C74d088C7D2Cce2f211BC00836c602';
const RESOLVE_UTILS = '0xA11413086e163e41901bb81fdc5617c975Fa5a1A';
const ZERO = '0x0000000000000000000000000000000000000000';

const ABI = parseAbi([
  'function getCurrentTokenId() view returns (uint256)',
  'function xTokensCount() view returns (uint208)',
  'function isXToken(uint256) view returns (bool)',
  'function getTokenLevel(uint256) view returns (uint8)',
  'function currentRoundId() view returns (uint256)',
  'function roundSnapshot(uint256) view returns (uint256)',
  'function roundDeadline(uint256) view returns (uint256)',
  'function hasVoted(uint256 roundId, address user) view returns (bool)',
  'function getSelectedTokenIdAtBlock(address owner, uint48 blockNumber) view returns (uint256)',
  'function levelOf(uint256 tokenId) view returns (uint256)',
  'function getLevelAfterDetachingNodes(uint256 tokenId) view returns (uint256)',
  'function getB3TRdonated(uint256 tokenId) view returns (uint256)',
  'function getNodeIdAttached(uint256 tokenId) view returns (uint256)',
  'function getB3TRtoUpgradeToLevel(uint256 level) view returns (uint256)',
  'function MAX_LEVEL() view returns (uint256)',
  'function userRoundActionCount(address user, uint256 round) view returns (uint256)',
  'function balanceOf(address) view returns (uint256)',
  'function tokenOfOwnerByIndex(address, uint256) view returns (uint256)',
  'function getPoolAddress(uint256) view returns (address)',
  'function getNames(address[] addresses) view returns (string[] names)',
]);
const T_VOTE = toEventSelector('AllocationVoteCast(address,uint256,bytes32[],uint256[])');
const T_TRANSFER = toEventSelector('Transfer(address,address,uint256)');
const T_MGR_ADD = toEventSelector('TokenManagerAdded(uint256,address)');
const T_MGR_REM = toEventSelector('TokenManagerRemoved(uint256,address)');
// Before StargateNFT V3, node managers lived in NodeManagement.
const NODE_MGMT = '0xB0EF9D89C6b49CbA6BBF86Bf2FDf0Eee4968c6AB';
const T_NODE_DELEG = toEventSelector('NodeDelegated(uint256,address,bool)');
const T_ACTION = toEventSelector('RegisteredAction(address,address,bytes32,uint256,uint256)');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let calls = 0;
async function post(p, b) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(NODE + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
      if (r.ok) { calls++; return await r.json(); }
      if (i >= 6) throw new Error(`HTTP ${r.status} ${p}`);
    } catch (e) {
      if (i >= 6) throw e;
    }
    await sleep(1500 * (i + 1));
  }
}
async function get(p) {
  for (let i = 0; ; i++) {
    const r = await fetch(NODE + p);
    if (r.ok) return r.json();
    if (i >= 6) throw new Error(`HTTP ${r.status} ${p}`);
    await sleep(1500 * (i + 1));
  }
}
async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await fn(items[i], i);
    }
  }));
  return out;
}

const enc = (fn, args = []) => encodeFunctionData({ abi: ABI, functionName: fn, args });
const dec = (fn, data) => {
  const f = ABI.find((x) => x.name === fn);
  return decodeAbiParameters(f.outputs, data)[0];
};

// Multi-clause read. A reverted clause stops every clause after it, so the
// remainder is re-sent. Returns hex data per clause, or null if it reverted.
async function callAll(clauses) {
  const out = new Array(clauses.length).fill(undefined);
  const chunks = [];
  for (let i = 0; i < clauses.length; i += BATCH) chunks.push(i);
  await mapLimit(chunks, CONC, async (start) => {
    let i = start;
    const end = Math.min(start + BATCH, clauses.length);
    while (i < end) {
      const res = await post('/accounts/*', { clauses: clauses.slice(i, end).map(([to, data]) => ({ to, value: '0x0', data })) });
      if (!Array.isArray(res) || res.length === 0) { out[i] = null; i++; continue; }
      for (let k = 0; k < res.length; k++) {
        const r = res[k];
        out[i + k] = r.reverted ? null : r.data;
        if (r.reverted) { i = i + k + 1; break; }
        if (k === res.length - 1) i = i + res.length;
      }
    }
  });
  return out;
}
async function call1(to, fn, args = []) {
  const [d] = await callAll([[to, enc(fn, args)]]);
  if (d == null) throw new Error(`${fn} reverted`);
  return dec(fn, d);
}

// Pages by moving the block range forward (a large offset is refused by the
// node); a single block with 1,000+ matches is paged by offset.
async function logs(criteriaSet, from, to) {
  const out = [];
  const seen = new Set();
  const key = (l) => `${l.meta.txID}:${l.meta.logIndex}`;
  let start = from;
  for (;;) {
    const page = await post('/logs/event', { range: { unit: 'block', from: start, to }, options: { offset: 0, limit: 1000, includeIndexes: true }, criteriaSet, order: 'asc' });
    let added = 0;
    for (const l of page) if (!seen.has(key(l))) { seen.add(key(l)); out.push(l); added++; }
    if (page.length < 1000) break;
    const last = page[page.length - 1].meta.blockNumber;
    if (added === 0 || last === start) {
      for (let offset = 1000; ; offset += 1000) {
        const more = await post('/logs/event', { range: { unit: 'block', from: last, to: last }, options: { offset, limit: 1000, includeIndexes: true }, criteriaSet, order: 'asc' });
        for (const l of more) if (!seen.has(key(l))) { seen.add(key(l)); out.push(l); }
        if (more.length < 1000) break;
      }
      start = last + 1;
      if (start > to) break;
      continue;
    }
    start = last;
  }
  return out;
}
const pad32 = (n) => '0x' + BigInt(n).toString(16).padStart(64, '0');
const addrOf = (topic) => ('0x' + topic.slice(26)).toLowerCase();

const best = await get('/blocks/best');
say(`best block ${best.number} (${new Date(best.timestamp * 1000).toISOString()})`);

// ── 1. rounds ──
const cur = Number(await call1(XAV, 'currentRoundId'));
const curDeadline = Number(await call1(XAV, 'roundDeadline', [BigInt(cur)]));
const lastDone = curDeadline < best.number ? cur : cur - 1;
const rounds = [];
for (let r = lastDone - N + 1; r <= lastDone; r++) rounds.push(r);
const snaps = (await callAll(rounds.map((r) => [XAV, enc('roundSnapshot', [BigInt(r)])]))).map((d) => Number(dec('roundSnapshot', d)));
say(`current round ${cur}; scanning ${N} completed rounds ${rounds[0]}–${rounds.at(-1)} (snapshots ${snaps[0]}–${snaps.at(-1)})`);

// ── 2. X-nodes today ──
const maxId = Number(await call1(STARGATE_NFT, 'getCurrentTokenId'));
const xCount = Number(await call1(STARGATE_NFT, 'xTokensCount'));
const ids = Array.from({ length: maxId }, (_, i) => i + 1);
const isX = await callAll(ids.map((id) => [STARGATE_NFT, enc('isXToken', [BigInt(id)])]));
const xIds = ids.filter((_, i) => isX[i] != null && dec('isXToken', isX[i]) === true);
const lv = await callAll(xIds.map((id) => [STARGATE_NFT, enc('getTokenLevel', [BigInt(id)])]));
const levelCount = {};
const nodeLevel = new Map();
xIds.forEach((id, i) => { const l = lv[i] == null ? 'n/a' : Number(dec('getTokenLevel', lv[i])); nodeLevel.set(id, l); levelCount[l] = (levelCount[l] ?? 0) + 1; });
say(`token ids scanned 1–${maxId}; X-nodes found ${xIds.length} (contract xTokensCount says ${xCount}); by StargateNFT level ${JSON.stringify(levelCount)}`);

// ── 3. owner and manager history per X-node ──
const ownerHist = new Map(); // id → [[block, owner]] ascending
const mgrHist = new Map(); // id → [[block, manager|null]]
const groups = [];
for (let i = 0; i < xIds.length; i += 10) groups.push(xIds.slice(i, i + 10));
await mapLimit(groups, CONC, async (g) => {
  const tl = await logs(g.map((id) => ({ address: STARGATE_NFT, topic0: T_TRANSFER, topic3: pad32(id) })), 0, best.number);
  for (const l of tl) {
    const id = Number(BigInt(l.topics[3]));
    if (!ownerHist.has(id)) ownerHist.set(id, []);
    ownerHist.get(id).push([l.meta.blockNumber, addrOf(l.topics[2])]);
  }
  // The node accepts at most 10 criteria per request.
  const ml = [
    ...(await logs(g.map((id) => ({ address: STARGATE_NFT, topic0: T_MGR_ADD, topic1: pad32(id) })), 0, best.number)),
    ...(await logs(g.map((id) => ({ address: STARGATE_NFT, topic0: T_MGR_REM, topic1: pad32(id) })), 0, best.number)),
  ];
  for (const l of ml) {
    const id = Number(BigInt(l.topics[1]));
    if (!mgrHist.has(id)) mgrHist.set(id, []);
    mgrHist.get(id).push([l.meta.blockNumber, l.topics[0] === T_MGR_ADD ? addrOf(l.topics[2]) : null]);
  }
  const nl = await logs(g.map((id) => ({ address: NODE_MGMT, topic0: T_NODE_DELEG, topic1: pad32(id) })), 0, best.number);
  for (const l of nl) {
    const id = Number(BigInt(l.topics[1]));
    const delegated = BigInt(l.data.slice(0, 66)) !== 0n;
    if (!mgrHist.has(id)) mgrHist.set(id, []);
    mgrHist.get(id).push([l.meta.blockNumber, delegated ? addrOf(l.topics[2]) : null]);
  }
});
const at = (hist, block) => {
  let v;
  for (const [b, x] of hist ?? []) { if (b <= block) v = x; else break; }
  return v;
};
for (const h of ownerHist.values()) h.sort((a, b) => a[0] - b[0]);
for (const h of mgrHist.values()) h.sort((a, b) => a[0] - b[0]);
const noTransfer = xIds.filter((id) => !ownerHist.has(id)).length;
say(`ownership history for ${ownerHist.size} X-nodes (${noTransfer} without a Transfer log); ${mgrHist.size} have manager events`);

// ── 4. veDelegate pools owned today, per wallet ──
const allWallets = new Set();
const perRound = rounds.map((r, k) => {
  const S = snaps[k];
  const nodes = [];
  for (const id of xIds) {
    const owner = at(ownerHist.get(id), S);
    if (!owner || owner === ZERO) continue; // not minted yet at S, or burned
    let mgr = at(mgrHist.get(id), S) ?? null;
    if (mgr === owner) mgr = null;
    nodes.push({ id, owner, mgr });
    allWallets.add(owner);
    if (mgr) allWallets.add(mgr);
  }
  return nodes;
});
const wl = [...allWallets];
const vdBal = await callAll(wl.map((w) => [VD_NFT, enc('balanceOf', [w])]));
const poolsOf = new Map();
const vdIdx = [];
wl.forEach((w, i) => { const n = vdBal[i] == null ? 0 : Number(dec('balanceOf', vdBal[i])); for (let j = 0; j < n; j++) vdIdx.push([w, j]); });
const tok = await callAll(vdIdx.map(([w, j]) => [VD_NFT, enc('tokenOfOwnerByIndex', [w, BigInt(j)])]));
const poolCalls = vdIdx.map((_, i) => (tok[i] == null ? null : [VD_NFT, enc('getPoolAddress', [dec('tokenOfOwnerByIndex', tok[i])])]));
const poolRes = await callAll(poolCalls.filter(Boolean));
let pi = 0;
vdIdx.forEach(([w], i) => {
  if (!poolCalls[i]) return;
  const d = poolRes[pi++];
  if (d == null) return;
  const p = dec('getPoolAddress', d).toLowerCase();
  if (p === ZERO) return;
  if (!poolsOf.has(w)) poolsOf.set(w, []);
  poolsOf.get(w).push(p);
});
say(`${wl.length} distinct owner/manager wallets across the window; ${poolsOf.size} own veDelegate pools (${[...poolsOf.values()].flat().length} pools)`);

// ── 4b. actions per wallet per round, from RegisteredAction events ──
const lastDeadline = Number(await call1(XAV, 'roundDeadline', [BigInt(lastDone)]));
const evActions = new Map(); // wallet → Map(round → count)
const wGroups = [];
for (let i = 0; i < wl.length; i += 10) wGroups.push(wl.slice(i, i + 10));
let actionEvents = 0;
await mapLimit(wGroups, CONC, async (g) => {
  const al = await logs(g.map((w) => ({ address: PASSPORT, topic0: T_ACTION, topic1: '0x' + '0'.repeat(24) + w.slice(2) })), snaps[0], lastDeadline);
  for (const l of al) {
    const w = addrOf(l.topics[1]);
    const r = Number(BigInt(l.topics[3]));
    if (!evActions.has(w)) evActions.set(w, new Map());
    const m = evActions.get(w);
    m.set(r, (m.get(r) ?? 0) + 1);
    actionEvents++;
  }
});
say(`RegisteredAction events for these wallets in blocks ${snaps[0]}–${lastDeadline}: ${actionEvents}`);
const evCount = (w, r) => evActions.get(w)?.get(r) ?? 0;

// ── 4c. every allocation voter in the window; contracts credited to owner() ──
const voteLogs = await logs([{ address: XAV, topic0: T_VOTE }], snaps[0], lastDeadline);
const roundSet = new Set(rounds);
const votersByRound = new Map(rounds.map((r) => [r, new Set()]));
for (const l of voteLogs) {
  const voter = addrOf(l.topics[1]);
  const r = Number(l.topics.length > 2 ? BigInt(l.topics[2]) : BigInt('0x' + l.data.slice(2, 66)));
  if (roundSet.has(r)) votersByRound.get(r).add(voter);
}
const allVoters = [...new Set([...votersByRound.values()].flatMap((x) => [...x]))];
const ownRes = await callAll(allVoters.map((a) => [a, '0x8da5cb5b']));
const ownerOfVoter = new Map();
let nEmpty = 0, nReverted = 0;
allVoters.forEach((a, i) => {
  const d = ownRes[i];
  if (d == null) { nReverted++; return; }
  if (!d || d === '0x' || d.length < 66) { nEmpty++; return; }
  const o = ('0x' + d.slice(26, 66)).toLowerCase();
  if (/^0x0+$/.test(o)) { nEmpty++; return; }
  ownerOfVoter.set(a, o);
});
const votersPerOwner = new Map();
for (const [v, o] of ownerOfVoter) votersPerOwner.set(o, (votersPerOwner.get(o) ?? 0) + 1);
const bigOwners = [...votersPerOwner.values()].filter((n) => n > 20);
say(`allocation votes in window: ${voteLogs.length} events, ${allVoters.length} distinct voters; owner() → ${ownerOfVoter.size} owned contracts (${votersPerOwner.size} distinct owners; ${bigOwners.length} owners own >20 voters, ${bigOwners.reduce((a, b) => a + b, 0)} voters between them), ${nReverted} reverted (contract without owner()), ${nEmpty} empty (wallets)`);
const knownPools = new Set([...poolsOf.values()].flat());
const otherOf = new Map(); // X-node wallet → owned voting contracts that are NOT its veDelegate NFT pools
let nOwnedByX = 0, nOwnedByXKnown = 0;
for (const [v, o] of ownerOfVoter) {
  if (!allWallets.has(o)) continue;
  nOwnedByX++;
  if (knownPools.has(v)) { nOwnedByXKnown++; continue; }
  if (!otherOf.has(o)) otherOf.set(o, new Set());
  otherOf.get(o).add(v);
}
const others = [...otherOf.values()].flatMap((x) => [...x]);
say(`voting contracts owned by X-node wallets: ${nOwnedByX} (${nOwnedByXKnown} are their veDelegate NFT pools already counted; ${others.length} OTHER contracts across ${otherOf.size} wallets)`);
// What the other contracts are: .vet name pattern and bytecode family (counts only).
const suffix = (n) => (n ? n.replace(/^\d{6,}\./, '<n>.') : '(no name)');
const nameCount = {}, nameCountPools = {};
async function names(list) {
  const out = [];
  for (let i = 0; i < list.length; i += 40) {
    const part = list.slice(i, i + 40);
    const [d] = await callAll([[RESOLVE_UTILS, enc('getNames', [part])]]);
    const n = d == null ? part.map(() => null) : dec('getNames', d);
    out.push(...n.map((x) => x || null));
  }
  return out;
}
(await names(others)).forEach((n) => { const k = suffix(n); nameCount[k] = (nameCount[k] ?? 0) + 1; });
(await names([...knownPools].slice(0, 200))).forEach((n) => { const k = suffix(n); nameCountPools[k] = (nameCountPools[k] ?? 0) + 1; });
const codeHash = async (a) => { const c = await get(`/accounts/${a}/code`); return createHash('sha256').update(c.code ?? '').digest('hex').slice(0, 12); };
const famOther = {}, famPools = {};
for (const h of await mapLimit(others, CONC, codeHash)) famOther[h] = (famOther[h] ?? 0) + 1;
for (const h of await mapLimit([...knownPools].slice(0, 200), CONC, codeHash)) famPools[h] = (famPools[h] ?? 0) + 1;
const top = (o) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, 12);
say(`OTHER contracts by .vet name pattern: ${JSON.stringify(top(nameCount))}`);
say(`OTHER contracts by bytecode family: ${JSON.stringify(top(famOther))}`);
// ── 4d. money trail: voting contracts an X-node wallet sent B3TR/VOT3 to (or
// got B3TR/VOT3 from), whatever their owner() says. Catches a vault whose
// owner() is the protocol rather than the user. Blocks 0..last deadline.
const bigOwnerSet = new Set([...votersPerOwner].filter(([, n]) => n > 20).map(([o]) => o));
const bigOwned = [...ownerOfVoter].filter(([, o]) => bigOwnerSet.has(o)).map(([v]) => v);
const bigName = {}, bigFam = {};
(await names(bigOwned.slice(0, 300))).forEach((n) => { const k = suffix(n); bigName[k] = (bigName[k] ?? 0) + 1; });
for (const h of await mapLimit(bigOwned.slice(0, 100), CONC, codeHash)) bigFam[h] = (bigFam[h] ?? 0) + 1;
const bigOwnerNames = (await names([...bigOwnerSet])).map(suffix);
say(`owners of >20 voting contracts: name pattern ${JSON.stringify(bigOwnerNames)}; their contracts by name ${JSON.stringify(top(bigName))}, by bytecode family (first 100) ${JSON.stringify(top(bigFam))}`);
const attributed = new Set([...ownerOfVoter].filter(([, o]) => allWallets.has(o)).map(([v]) => v));
const contractVoter = (a) => ownerOfVoter.has(a) && !allWallets.has(a) && !attributed.has(a);
const depIn = new Map(), depOut = new Map(); // contract → Set(X-node wallet)
const addLink = (m, c, w) => { if (!m.has(c)) m.set(c, new Set()); m.get(c).add(w); };
let tokenLogs = 0;
for (const token of [B3TR, VOT3]) {
  await mapLimit(wGroups, CONC, async (g) => {
    const pads = g.map((w) => '0x' + '0'.repeat(24) + w.slice(2));
    const sent = await logs(pads.map((t) => ({ address: token, topic0: T_TRANSFER, topic1: t })), 0, lastDeadline);
    for (const l of sent) { tokenLogs++; const to = addrOf(l.topics[2]); if (contractVoter(to)) addLink(depIn, to, addrOf(l.topics[1])); }
    const got = await logs(pads.map((t) => ({ address: token, topic0: T_TRANSFER, topic2: t })), 0, lastDeadline);
    for (const l of got) { tokenLogs++; const fr = addrOf(l.topics[1]); if (contractVoter(fr)) addLink(depOut, fr, addrOf(l.topics[2])); }
  });
}
const moneyOf = new Map(); // X-node wallet → voting contracts it funded
for (const [c, ws] of depIn) for (const w of ws) { if (!moneyOf.has(w)) moneyOf.set(w, new Set()); moneyOf.get(w).add(c); }
const multi = [...depIn.values()].filter((x) => x.size > 1).length;
const inBig = [...depIn.keys()].filter((c) => bigOwnerSet.has(ownerOfVoter.get(c))).length;
const outOnly = [...depOut.keys()].filter((c) => !depIn.has(c)).length;
const depName = {};
(await names([...depIn.keys()].slice(0, 300))).forEach((n) => { const k = suffix(n); depName[k] = (depName[k] ?? 0) + 1; });
say(`money trail (${tokenLogs} B3TR/VOT3 transfers of X-node wallets): ${depIn.size} other voting contracts were FUNDED by ${moneyOf.size} X-node wallets (${multi} funded by >1 X-node wallet; ${inBig} belong to a >20-contract owner); ${outOnly} more only PAID an X-node wallet (not credited); funded ones by name ${JSON.stringify(top(depName))}`);
say(`(for comparison) veDelegate NFT pools by name pattern: ${JSON.stringify(top(nameCountPools))}; by bytecode family: ${JSON.stringify(top(famPools))}`);

// ── 5. per round: vote → actions → GM ──
const qualRounds = new Map(); // id → rounds qualified
const qualOwnerOnly = new Map();
// ── Scenario 3 (BreakingBallz, Discourse 897 #8/#14): voting 10% / PAID Moon+
// GM 30% / 4+ actions 60%, tier multipliers VeThor X 1.1, Strength X 1.5,
// Thunder X 2.5, Mjolnir X 3.0, pool 66,483 B3TR per round. Voting is treated
// as the gate (a node that did not vote scores 0). "Paid" = the GM's level
// with node boosts removed: getLevelAfterDetachingNodes(token) >= 2, i.e.
// B3TR was donated to reach Moon; cross-checked against getB3TRdonated and
// the upgrade cost table. Levels are read TODAY.
const S3_POOL = 66483, S3_W = { vote: 0.1, paid: 0.3, act: 0.6 };
const S3_MULT = { 4: 1.1, 5: 1.5, 6: 2.5, 7: 3.0 };
const S3_NAME = { 4: 'VeThor X', 5: 'Strength X', 6: 'Thunder X', 7: 'Mjolnir X' };
let maxLv = 10;
try { maxLv = Number(await call1(GM, 'MAX_LEVEL')); } catch {}
const upCost = await callAll(Array.from({ length: maxLv - 1 }, (_, i) => [GM, enc('getB3TRtoUpgradeToLevel', [BigInt(i + 2)])]));
const costs = upCost.map((d) => (d == null ? null : dec('getB3TRtoUpgradeToLevel', d)));
const paidFromDonated = (d) => { if (d == null || costs.some((c) => c == null)) return null; let lvl = 1, cum = 0n; for (let i = 0; i < costs.length; i++) { cum += costs[i]; if (d >= cum) lvl = i + 2; else break; } return lvl; };
say(`GM max level ${maxLv}; upgrade costs (B3TR) ${JSON.stringify(costs.map((c) => (c == null ? null : Number(c / 10n ** 18n))))}`);
const paidLvl = new Map(), paidLvlDon = new Map(), attachedNode = new Map();
const fullPaidRounds = new Map();
const s3Acc = {}; // tier → { full:[sum,n], paidVote:[..], actVote:[..], voteOnly:[..] }
const s3Add = (tierName, cat, v) => { s3Acc[tierName] ??= {}; const a = (s3Acc[tierName][cat] ??= [0, 0]); a[0] += v; a[1]++; };
let paidCheck = { agree: 0, differ: 0, unread: 0 };
const qualRoundsOld = new Map();
const rows = [];
for (let k = 0; k < rounds.length; k++) {
  const r = rounds[k];
  const S = snaps[k];
  const nodes = perRound[k];
  const ws = new Set();
  for (const n of nodes) { ws.add(n.owner); if (n.mgr) ws.add(n.mgr); }
  const wv = [...ws];
  const voteTargets = [];
  for (const w of wv) { voteTargets.push([w, w]); for (const p of poolsOf.get(w) ?? []) voteTargets.push([w, p]); }
  const vr = await callAll(voteTargets.map(([, a]) => [XAV, enc('hasVoted', [BigInt(r), a])]));
  const voted = new Map(); // wallet → { direct, viaPool }
  voteTargets.forEach(([w, a], i) => {
    if (vr[i] == null || !dec('hasVoted', vr[i])) return;
    const v = voted.get(w) ?? { direct: false, pool: false };
    if (a === w) v.direct = true; else v.pool = true;
    voted.set(w, v);
  });
  const vset = votersByRound.get(r);
  let evDirectAgree = 0, evDirectDiffer = 0;
  for (const w of wv) {
    const hv = !!voted.get(w)?.direct;
    if (hv === vset.has(w)) evDirectAgree++; else evDirectDiffer++;
    for (const c of moneyOf.get(w) ?? []) {
      if (!vset.has(c)) continue;
      const v = voted.get(w) ?? { direct: false, pool: false };
      v.money = true;
      voted.set(w, v);
    }
    for (const c of otherOf.get(w) ?? []) {
      if (!vset.has(c)) continue;
      const v = voted.get(w) ?? { direct: false, pool: false };
      v.other = true;
      voted.set(w, v);
    }
  }
  const oldVote = (w) => { const v = voted.get(w); return !!v && (v.direct || v.pool); };
  const noMoney = (w) => { const v = voted.get(w); return !!v && (v.direct || v.pool || v.other); };
  const voters = [...voted.keys()];
  const ac = await callAll(voters.map((w) => [PASSPORT, enc('userRoundActionCount', [w, BigInt(r)])]));
  const actions = new Map();
  let getterAgree = 0, getterDiffer = 0, getterZeroEventsPositive = 0;
  voters.forEach((w, i) => {
    const g = ac[i] == null ? null : Number(dec('userRoundActionCount', ac[i]));
    const e = evCount(w, r);
    actions.set(w, e);
    if (g == null) return;
    if ((g >= 4) === (e >= 4)) getterAgree++; else { getterDiffer++; if (g === 0 && e > 0) getterZeroEventsPositive++; }
  });
  const gmCand = voters;
  const gs = await callAll(gmCand.map((w) => [GM, enc('getSelectedTokenIdAtBlock', [w, S])]));
  const gmTok = new Map();
  gmCand.forEach((w, i) => { const t = gs[i] == null ? 0n : dec('getSelectedTokenIdAtBlock', gs[i]); if (t !== 0n) gmTok.set(w, t); });
  const lvRes = await callAll([...gmTok.values()].map((t) => [GM, enc('levelOf', [t])]));
  const gmLevel = new Map();
  [...gmTok.keys()].forEach((w, i) => gmLevel.set(w, lvRes[i] == null ? null : Number(dec('levelOf', lvRes[i]))));
  const needTok = [...new Set([...gmTok.values()].map(String))].filter((t) => !paidLvl.has(t));
  if (needTok.length) {
    const pr = await callAll(needTok.map((t) => [GM, enc('getLevelAfterDetachingNodes', [BigInt(t)])]));
    const dr = await callAll(needTok.map((t) => [GM, enc('getB3TRdonated', [BigInt(t)])]));
    const nr = await callAll(needTok.map((t) => [GM, enc('getNodeIdAttached', [BigInt(t)])]));
    needTok.forEach((t, i) => {
      const a = pr[i] == null ? null : Number(dec('getLevelAfterDetachingNodes', pr[i]));
      const b = paidFromDonated(dr[i] == null ? null : dec('getB3TRdonated', dr[i]));
      paidLvl.set(t, a ?? b);
      paidLvlDon.set(t, b);
      attachedNode.set(t, nr[i] == null ? null : dec('getNodeIdAttached', nr[i]) !== 0n);
      if (a == null || b == null) paidCheck.unread++; else if ((a >= 2) === (b >= 2)) paidCheck.agree++; else paidCheck.differ++;
    });
  }
  const isPaidMoon = (w) => { const t = gmTok.get(w); if (t == null) return false; const p = paidLvl.get(String(t)); return p != null && p >= 2; };
  const s3 = []; // [nodeId, mult, score, cat]
  let s3Voted = 0, s3Paid = 0, s3Act = 0, s3Full = 0, s3FullOneWallet = 0, qualGiftedOnly = 0, qualEarth = 0, qualAttached = 0;

  let nVoted = 0, nVotedGM = 0, nVoted4 = 0, nQual = 0, nQualOwner = 0, nViaPoolOnly = 0, actionsUnread = 0;
  let nVotedOld = 0, nQualOld = 0, nViaOtherOnly = 0, nVotedNoMoney = 0, nQualNoMoney = 0;
  const qualWallets = new Set();
  const tier = { earth: 0, moonPlus: 0, unknown: 0 };
  for (const n of nodes) {
    const cands = [n.owner, n.mgr].filter(Boolean);
    const vw = cands.filter((w) => voted.has(w));
    if (vw.length) nVoted++;
    if (vw.some((w) => gmTok.has(w))) nVotedGM++;
    if (vw.some((w) => (actions.get(w) ?? 0) >= 4)) nVoted4++;
    void actionsUnread;
    const q = vw.filter((w) => gmTok.has(w) && (actions.get(w) ?? 0) >= 4);
    if (vw.some(oldVote)) nVotedOld++;
    if (q.some(oldVote)) { nQualOld++; qualRoundsOld.set(n.id, (qualRoundsOld.get(n.id) ?? 0) + 1); }
    if (q.length && !q.some(oldVote)) nViaOtherOnly++;
    if (vw.some(noMoney)) nVotedNoMoney++;
    if (q.some(noMoney)) nQualNoMoney++;
    if (vw.length) {
      s3Voted++;
      const pm = vw.some(isPaidMoon), ac = vw.some((w) => (actions.get(w) ?? 0) >= 4);
      if (pm) s3Paid++;
      if (ac) s3Act++;
      if (pm && ac) { s3Full++; fullPaidRounds.set(n.id, (fullPaidRounds.get(n.id) ?? 0) + 1); }
      if (vw.some((w) => isPaidMoon(w) && (actions.get(w) ?? 0) >= 4)) s3FullOneWallet++;
      const m = S3_MULT[nodeLevel.get(n.id)] ?? 1;
      s3.push([n.id, m, S3_W.vote + (pm ? S3_W.paid : 0) + (ac ? S3_W.act : 0), pm && ac ? 'full' : pm ? 'paidVote' : ac ? 'actVote' : 'voteOnly']);
    }
    if (q.length) {
      const wq = q.includes(n.owner) ? n.owner : q[0];
      const t = gmTok.get(wq);
      if ((gmLevel.get(wq) ?? 0) <= 1) qualEarth++; else if (!isPaidMoon(wq)) qualGiftedOnly++;
      if (t != null && attachedNode.get(String(t))) qualAttached++;
    }
    if (q.length) {
      nQual++;
      qualRounds.set(n.id, (qualRounds.get(n.id) ?? 0) + 1);
      const w = q.includes(n.owner) ? n.owner : q[0];
      qualWallets.add(w);
      if (!voted.get(w).direct && voted.get(w).pool) nViaPoolOnly++;
      const l = gmLevel.get(w);
      if (l == null) tier.unknown++; else if (l <= 1) tier.earth++; else tier.moonPlus++;
      if (q.includes(n.owner)) { nQualOwner++; qualOwnerOnly.set(n.id, (qualOwnerOnly.get(n.id) ?? 0) + 1); }
    }
  }
  const W = s3.reduce((a, [, m, sc]) => a + m * sc, 0);
  for (const [id, m, sc, cat] of s3) s3Add(S3_NAME[nodeLevel.get(id)] ?? 'other', cat, W ? (S3_POOL * m * sc) / W : 0);
  const s3row = { voted: s3Voted, votedPaidMoon: s3Paid, voted4: s3Act, fullScore: s3Full, fullScoreOneWallet: s3FullOneWallet, qualifiedButGiftedOnlyGm: qualGiftedOnly, qualifiedEarthOnly: qualEarth, qualifiedGmHasNodeAttached: qualAttached };
  say(`round ${r} SCENARIO3: voted ${s3Voted} | voted+PAID Moon+ ${s3Paid} | voted+4 actions ${s3Act} | FULL SCORE (vote+paid Moon+ +4) ${s3Full} (same wallet ${s3FullOneWallet}) | of the old all-three: Earth only ${qualEarth}, Moon+ only via node gift ${qualGiftedOnly}, GM has a node attached ${qualAttached}`);
  const row = { s3: s3row, round: r, snapshot: S, xNodes: nodes.length, voted: nVoted, votedAndGM: nVotedGM, voted4Actions: nVoted4, qualified: nQual, qualifiedOwnerOnly: nQualOwner, qualifiedUniqueWallets: qualWallets.size, qualifiedVoteOnlyViaPool: nViaPoolOnly, qualifiedGmEarth: tier.earth, qualifiedGmMoonPlus: tier.moonPlus, qualifiedGmLevelUnread: tier.unknown, getterAgree4: getterAgree, getterDiffer4: getterDiffer, getterZeroButEvents: getterZeroEventsPositive, votedOld: nVotedOld, qualifiedOld: nQualOld, qualifiedOnlyViaOtherContract: nViaOtherOnly, votedWithoutMoneyTrail: nVotedNoMoney, qualifiedWithoutMoneyTrail: nQualNoMoney, directVoteEventVsHasVoted: { agree: evDirectAgree, differ: evDirectDiffer } };
  rows.push(row);
  say(`round ${r}: X-nodes ${row.xNodes} | voted ${row.voted} | voted+GM ${row.votedAndGM} | voted+4 actions ${row.voted4Actions} | ALL THREE ${row.qualified} (owner wallet ${row.qualifiedOwnerOnly}; ${row.qualifiedUniqueWallets} unique wallets; vote only via veDelegate ${row.qualifiedVoteOnlyViaPool}) | L2E/other-contract: voted ${row.votedOld}→${row.voted}, all three ${row.qualifiedOld}→${row.qualified} (${row.qualifiedOnlyViaOtherContract} only via other contract; owner() only: voted ${nVotedNoMoney}, all three ${nQualNoMoney}) | vote event vs hasVoted agree ${evDirectAgree} differ ${evDirectDiffer} | GM Earth ${row.qualifiedGmEarth} / Moon+ ${row.qualifiedGmMoonPlus}${row.qualifiedGmLevelUnread ? ' / ?' + row.qualifiedGmLevelUnread : ''} | 4-action check vs passport counter: agree ${row.getterAgree4}, differ ${row.getterDiffer4} (counter 0 but events>0: ${row.getterZeroButEvents})`);
}

// ── 6. across the window ──
const dist = (m) => {
  const v = [...m.values()];
  const ge = (k) => v.filter((x) => x >= k).length;
  return { anyRound: v.length, ge10: ge(10), ge25: ge(25), ge40: ge(40), all: ge(N), histogram: Object.fromEntries(Array.from({ length: N }, (_, i) => [i + 1, v.filter((x) => x === i + 1).length])) };
};
const q = rows.map((x) => x.qualified);
const summary = {
  kind: 'xnodes', at: new Date(best.timestamp * 1000).toISOString(), bestBlock: best.number, rounds: [rounds[0], rounds.at(-1)], xNodesToday: xIds.length, xTokensCount: xCount,
  perRound: rows,
  qualifiedPerRound: { min: Math.min(...q), max: Math.max(...q), mean: +(q.reduce((a, b) => a + b, 0) / q.length).toFixed(1), median: [...q].sort((a, b) => a - b)[Math.floor(q.length / 2)] },
  nodesByRoundsQualified: dist(qualRounds),
  nodesByRoundsQualifiedOwnerOnly: dist(qualOwnerOnly),
  scenario3: { pool: S3_POOL, weights: S3_W, mult: S3_MULT, paidCheck, nodesByRoundsFullScore: dist(fullPaidRounds),
    perRound: (() => { const k = ['voted', 'votedPaidMoon', 'voted4', 'fullScore', 'fullScoreOneWallet', 'qualifiedButGiftedOnlyGm', 'qualifiedEarthOnly']; return Object.fromEntries(k.map((x) => { const v = rows.map((r) => r.s3[x]).sort((a, b) => a - b); return [x, { min: v[0], median: v[Math.floor(v.length / 2)], max: v.at(-1), last20mean: +(rows.slice(-20).reduce((a, r) => a + r.s3[x], 0) / 20).toFixed(1) }]; })); })(),
    avgPayoutPerNodePerRound: Object.fromEntries(Object.entries(s3Acc).map(([t, o]) => [t, Object.fromEntries(Object.entries(o).map(([c, [sum, n]]) => [c, { avg: Math.round(sum / n), nodeRounds: n }]))])) },
  nodesByRoundsQualifiedWithoutOtherContracts: dist(qualRoundsOld),
  moneyTrail: { fundedContracts: depIn.size, fundingWallets: moneyOf.size, fundedByMoreThanOne: multi, inBigOwner: inBig, paidOnly: outOnly, byName: top(depName), bigOwnerNames, bigName: top(bigName), bigFam: top(bigFam) },
  otherContracts: { owned: others.length, wallets: otherOf.size, byName: top(nameCount), byCode: top(famOther), poolsByName: top(nameCountPools), poolsByCode: top(famPools) },
  nodeCalls: calls,
};
say(`ACROSS ${N} ROUNDS: qualified per round min ${summary.qualifiedPerRound.min}, median ${summary.qualifiedPerRound.median}, mean ${summary.qualifiedPerRound.mean}, max ${summary.qualifiedPerRound.max}`);
say(`X-nodes that qualified in ≥1 round ${summary.nodesByRoundsQualified.anyRound}, ≥10 ${summary.nodesByRoundsQualified.ge10}, ≥25 ${summary.nodesByRoundsQualified.ge25}, ≥40 ${summary.nodesByRoundsQualified.ge40}, all ${N} ${summary.nodesByRoundsQualified.all}`);
say(`owner wallet only: ≥1 ${summary.nodesByRoundsQualifiedOwnerOnly.anyRound}, ≥10 ${summary.nodesByRoundsQualifiedOwnerOnly.ge10}, ≥25 ${summary.nodesByRoundsQualifiedOwnerOnly.ge25}, ≥40 ${summary.nodesByRoundsQualifiedOwnerOnly.ge40}, all ${N} ${summary.nodesByRoundsQualifiedOwnerOnly.all}`);
say(`WITHOUT other contracts (previous run's method): ≥1 ${summary.nodesByRoundsQualifiedWithoutOtherContracts.anyRound}, ≥10 ${summary.nodesByRoundsQualifiedWithoutOtherContracts.ge10}, ≥25 ${summary.nodesByRoundsQualifiedWithoutOtherContracts.ge25}, ≥40 ${summary.nodesByRoundsQualifiedWithoutOtherContracts.ge40}, all ${N} ${summary.nodesByRoundsQualifiedWithoutOtherContracts.all}`);
say(`SCENARIO3 ACROSS ${N}: ${JSON.stringify(summary.scenario3.perRound)}`);
say(`SCENARIO3 full-score nodes: ≥1 ${summary.scenario3.nodesByRoundsFullScore.anyRound}, ≥10 ${summary.scenario3.nodesByRoundsFullScore.ge10}, ≥25 ${summary.scenario3.nodesByRoundsFullScore.ge25}, ≥40 ${summary.scenario3.nodesByRoundsFullScore.ge40}, all ${summary.scenario3.nodesByRoundsFullScore.all}; paid-level check (detach vs donated) ${JSON.stringify(paidCheck)}`);
say(`SCENARIO3 avg B3TR per node per round: ${JSON.stringify(summary.scenario3.avgPayoutPerNodePerRound)}`);
say(`histogram (rounds qualified → X-nodes): ${JSON.stringify(summary.nodesByRoundsQualified.histogram)}`);
say(`SUMMARY-JSON ${JSON.stringify(summary)}`);
await mkdir('investigate', { recursive: true });
await writeFile('investigate/out.json', JSON.stringify(summary));
say(`done, ${calls} node calls`);
