import { describe, expect, it } from 'vitest';
import { guestIdentifier, hostIdentifier } from './identifiers.ts';

describe('identifiers', () => {
  it('spells the same machine the same way', () => {
    for (const name of ['gitea', 'Gitea', 'gitea.lan', ' GITEA.example.net ']) {
      expect(hostIdentifier(name)).toEqual(['host:gitea']);
    }
    expect(guestIdentifier(102)).toEqual(guestIdentifier('102'));
    expect(guestIdentifier(102)).toEqual(['pve-guest:102']);
  });

  it('makes none of names many machines share, addresses and other text', () => {
    for (const name of ['localhost', 'debian', '10.0.0.2', '', 'my host', 'fd00::1', null, undefined]) {
      expect(hostIdentifier(name)).toEqual([]);
    }
    for (const vmid of ['', 'abc', '99', '0102', null, undefined]) expect(guestIdentifier(vmid)).toEqual([]);
  });
});
