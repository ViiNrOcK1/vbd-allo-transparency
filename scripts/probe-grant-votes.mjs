// One-off probe (Vinny, 2026-12-05): did the wallet that received B3TR
// Beach's grant vote in weekly allocation rounds, when, and for which apps?
// Checks VeBetter app rulebook Rule 7 (Capital Integrity: no allocation or
// grant funding used to vote in weekly allocation rounds; proposal voting
// is exempt). Read-only. Addresses are printed shortened (public log).

import { decodeAbiParameters, encodeFunctionData, parseAbi, toEventSelector } from 'viem';
import { createThor } from '../src/thor.mjs';
import { MAINNET, TOPIC } from '../src/abi.mjs';

const thor = createThor({ log: () => {} });
const B3TR_BEACH = '0x1c5140f93ee9e727f5124e810e537b9cd23b8f9003c7dd5f8317e0e26517d4e7';
const VEDELEGATE_NFT = '0xfc32a9895C78CE00A1047d602Bd81Ea8134CC32b';
const E18 = 10n ** 18n;
const short = (a) => a.slice(0, 6) + '…' + a.slice(-4);
const pad = (a) => '0x' + '0'.repeat(24) + a.slice(2).toLowerCase();
const addr = (t) => '0x' + t.slice(26);
const day = (ts) => new Date(ts * 1000).toISOString().slice(0, 10);
const b = (x) => (x / E18).toLocaleString('en-US');

const best = await thor.bestBlock();
const FROM = 0;

// Who other than the receiver appears is labeled by role, never by name.
const appNames = new Map();
try {
  const r = await thor.call(MAINNET.x2EarnApps, encodeFunctionData({ abi: parseAbi(['function apps() view returns ((bytes32 id, address teamWalletAddress, string name, string metadataURI, uint256 createdAtTimestamp, bool appAvailableForAllocationVoting)[])']), functionName: 'apps' }));
  const [apps] = decodeAbiParameters([{ type: 'tuple[]', components: [{ name: 'id', type: 'bytes32' }, { name: 't', type: 'address' }, { name: 'name', type: 'string' }, { name: 'm', type: 'string' }, { name: 'c', type: 'uint256' }, { name: 'a', type: 'bool' }] }], r);
  for (const a of apps) appNames.set(a.id.toLowerCase(), a.name);
} catch (e) { console.log('app names unavailable:', e.message); }
const appName = (id) => appNames.get(id.toLowerCase()) ?? id.slice(0, 10);

// 1. The grant receiver: B3TR sent by GrantsManager in a ~460,645 transfer.
const gm = await thor.logs([{ address: MAINNET.b3tr, topic0: TOPIC.transfer, topic1: pad(MAINNET.grantsManager) }], FROM, best.number);
const grantTx = gm.filter((l) => { const v = BigInt(l.data); return v >= 460_000n * E18 && v <= 461_000n * E18; });
const receivers = [...new Set(grantTx.map((l) => addr(l.topics[2]).toLowerCase()))];
for (const l of grantTx) console.log(`grant: ${b(BigInt(l.data))} B3TR → ${short(addr(l.topics[2]))} on ${day(l.meta.blockTimestamp)} (block ${l.meta.blockNumber})`);
if (!receivers.length) { console.log('no ~460,645 GrantsManager transfer found'); process.exit(0); }

for (const R of receivers) {
  console.log(`\n=== receiver ${short(R)} ===`);

  // 2. VOT3 minted to the receiver (B3TR converted to VOT3 = voting power).
  const vot3In = await thor.logs([{ address: MAINNET.vot3, topic0: TOPIC.transfer, topic1: pad('0x' + '0'.repeat(40)), topic2: pad(R) }], FROM, best.number);
  for (const l of vot3In) console.log(`B3TR→VOT3 conversion: ${b(BigInt(l.data))} on ${day(l.meta.blockTimestamp)}`);
  const vot3Out = await thor.logs([{ address: MAINNET.vot3, topic0: TOPIC.transfer, topic1: pad(R) }], FROM, best.number);
  for (const l of vot3Out) console.log(`VOT3 out: ${b(BigInt(l.data))} → ${short(addr(l.topics[2]))} on ${day(l.meta.blockTimestamp)}`);
  const b3trOut = await thor.logs([{ address: MAINNET.b3tr, topic0: TOPIC.transfer, topic1: pad(R) }], FROM, best.number);
  for (const l of b3trOut.filter((l) => BigInt(l.data) >= 1000n * E18)) console.log(`B3TR out: ${b(BigInt(l.data))} → ${short(addr(l.topics[2]))} on ${day(l.meta.blockTimestamp)}`);

  // 3. veDelegate pools owned by the receiver.
  const nftAbi = parseAbi(['function balanceOf(address) view returns (uint256)', 'function tokenOfOwnerByIndex(address,uint256) view returns (uint256)', 'function getPoolAddress(uint256) view returns (address)']);
  const pools = [];
  try {
    const n = BigInt((await thor.call(VEDELEGATE_NFT, encodeFunctionData({ abi: nftAbi, functionName: 'balanceOf', args: [R] }))) ?? '0x0');
    for (let i = 0n; i < n; i++) {
      const id = BigInt(await thor.call(VEDELEGATE_NFT, encodeFunctionData({ abi: nftAbi, functionName: 'tokenOfOwnerByIndex', args: [R, i] })));
      const p = await thor.call(VEDELEGATE_NFT, encodeFunctionData({ abi: nftAbi, functionName: 'getPoolAddress', args: [id] }));
      if (p) pools.push('0x' + p.slice(26).toLowerCase());
    }
  } catch (e) { console.log('veDelegate NFT read failed:', e.message); }
  // Pools that hold a NFT now miss a pool closed since; VOT3 sent out above shows those.
  console.log(`veDelegate pools owned now: ${pools.map(short).join(', ') || 'none'}`);

  // 4. Every vote cast by the receiver or its pools.
  for (const V of [R, ...pools]) {
    const who = V === R ? 'receiver' : `pool ${short(V)}`;
    const xav = await thor.logs([{ address: MAINNET.xAllocationVoting, topic1: pad(V) }], FROM, best.number);
    const byTopic = {};
    for (const l of xav) byTopic[l.topics[0].slice(0, 10)] = (byTopic[l.topics[0].slice(0, 10)] ?? 0) + 1;
    console.log(`\n${who}: XAllocationVoting events by type ${JSON.stringify(byTopic)}`);
    let toUs = 0n, all = 0n, roundsForUs = 0;
    for (const l of xav.filter((l) => l.topics[0] === TOPIC.allocationVoteCast)) {
      const round = BigInt(l.topics[2]);
      const [ids, ws] = decodeAbiParameters([{ type: 'bytes32[]' }, { type: 'uint256[]' }], l.data);
      const tot = ws.reduce((x, y) => x + y, 0n);
      const us = ids.reduce((x, id, i) => (id.toLowerCase() === B3TR_BEACH ? x + ws[i] : x), 0n);
      toUs += us; all += tot; if (us > 0n) roundsForUs++;
      console.log(`  round ${round} ${day(l.meta.blockTimestamp)}: ${b(tot)} VOT3 · B3TR BEACH ${b(us)} (${tot ? Number((us * 1000n) / tot) / 10 : 0}%) · ${ids.map((id, i) => `${appName(id)} ${b(ws[i])}`).join(', ')}`);
    }
    console.log(`  total: ${b(all)} VOT3 voted, ${b(toUs)} to B3TR BEACH, in ${roundsForUs} rounds`);
    const gov = await thor.logs([{ address: MAINNET.b3trGovernor, topic1: pad(V) }], FROM, best.number);
    for (const l of gov) console.log(`  governance event ${l.topics[0].slice(0, 10)} on ${day(l.meta.blockTimestamp)}`);
    const vr = await thor.logs([{ address: MAINNET.b3tr, topic0: TOPIC.transfer, topic1: pad(MAINNET.voterRewards), topic2: pad(V) }], FROM, best.number);
    console.log(`  voter rewards claimed: ${b(vr.reduce((x, l) => x + BigInt(l.data), 0n))} B3TR in ${vr.length} claims${vr.length ? `, ${day(vr[0].meta.blockTimestamp)} – ${day(vr[vr.length - 1].meta.blockTimestamp)}` : ''}`);
  }
}
console.log(`\nread at block ${best.number} (${day(best.timestamp)})`);
console.log('AutoVoteCast topic for reference:', toEventSelector('AllocationAutoVoteCast(address,uint256,bytes32[],uint256[])').slice(0, 10));
