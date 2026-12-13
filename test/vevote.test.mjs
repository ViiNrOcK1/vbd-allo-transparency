import { describe, it, expect } from 'vitest';
import { decodeVote, decodeProposal, tallyVotes } from '../site/vevote.js';

// Real mainnet logs (VeVote 0x7d81…4c), read 2026-12-13.
const voteLog = {
  topics: [
    '0xcecbe388b168cee1f8f12661f8f5a5a93f0e8891f277468bf19c093c656fe862',
    '0x0000000000000000000000006f54d4a2839d315fa0c5a024a94fc33d52cb8831',
    '0x5c11c286b0511250143b59eacfa9250191602ad120b09f0cb3d094708c4c5839',
  ],
  data:
    '0x' +
    [
      '0000000000000000000000000000000000000000000000000000000000000001',
      '0000000000000000000000000000000000000000000000000000000000005dc0',
      '00000000000000000000000000000000000000000000000000000000000000a0',
      '00000000000000000000000000000000000000000000000000000000000000c0',
      '0000000000000000000000000000000000000000000000000000000000000000',
      '0000000000000000000000000000000000000000000000000000000000000000',
      '0000000000000000000000000000000000000000000000000000000000000001',
      '0000000000000000000000000000000000000000000000000000000000000010',
    ].join(''),
  meta: { txOrigin: '0x55f35c8030bc209796f7a4926afc3fcfa0da1377', blockTimestamp: 1, blockNumber: 2, txID: '0x7b20' },
};
const propLog = {
  topics: [
    '0xb27d94dfc56ec5753b757fa745803ecbf15fab4b5c2a712e0fa971adc70bc4d4',
    '0x5c11c286b0511250143b59eacfa9250191602ad120b09f0cb3d094708c4c5839',
    '0x000000000000000000000000d9e1d959fe89cf7c1f08ea7c90aad9b6f3bfa080',
  ],
  data:
    '0x' +
    [
      '0000000000000000000000000000000000000000000000000000000000000060',
      '0000000000000000000000000000000000000000000000000000000001864d43',
      '000000000000000000000000000000000000000000000000000000000000ec40',
      '000000000000000000000000000000000000000000000000000000000000003b',
      '6261666b726569666b766f32366d696f717277736b376572356a6d6236776735',
      '766e67756b376964746d706f7572733234367a656c3671697067710000000000',
    ].join(''),
  meta: { blockTimestamp: 3 },
};

describe('VeVote decoding', () => {
  it('decodes a node holder vote: Strength X = 240 units, For, token 16', () => {
    const v = decodeVote(voteLog);
    expect(v.voter).toBe('0x6f54d4a2839d315fa0c5a024a94fc33d52cb8831');
    expect(v.support).toBe(1);
    expect(v.weight).toBe(240);
    expect(v.tokens).toEqual([16]);
    expect(v.validator).toBe(false);
  });
  it('decodes a proposal: IPFS CID and a 7-day window', () => {
    const p = decodeProposal(propLog);
    expect(p.cid).toBe('bafkreifkvo26mioqrwsk7er5jmb6wg5vnguk7idtmpours246zel6qipgq');
    expect(p.cid.startsWith('bafkrei')).toBe(true);
    expect(p.endBlock - p.startBlock).toBe(60480);
  });
  it('tallies by support, voter type and validator cluster', () => {
    const votes = [
      { voter: '0xa', support: 1, weight: 5000, validator: true },
      { voter: '0xb', support: 0, weight: 5000, validator: true },
      { voter: '0xc', support: 1, weight: 240, validator: false },
    ];
    const t = tallyVotes(votes, { '0xa': { cluster: 'C1' } });
    expect(t.by).toEqual([5000, 5240, 0]);
    expect(t.validators.weight).toBe(10000);
    expect(t.nodes.n).toBe(1);
    expect(t.clusters.C1.by[1]).toBe(5000);
    expect(t.clusters.unclustered.by[0]).toBe(5000);
  });
});
