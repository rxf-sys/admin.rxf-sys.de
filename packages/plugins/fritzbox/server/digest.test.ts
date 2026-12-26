import { describe, expect, it } from 'vitest';
import { authorization, parseChallenge } from './digest.ts';

/** Example of RFC 7616, section 3.9.1. */
const RFC =
  'Digest realm="http-auth@example.org", qop="auth, auth-int", algorithm=SHA-256, nonce="7ypf/xlj9XXwfDPEoM4URrv/xwf94BcCAzFZH4GiTo0v", opaque="FQhe/qaU925kfnzjCev0ciny7QMkPqMAFRtzCUYo5tdS", ' +
  'Digest realm="http-auth@example.org", qop="auth, auth-int", algorithm=MD5, nonce="7ypf/xlj9XXwfDPEoM4URrv/xwf94BcCAzFZH4GiTo0v", opaque="FQhe/qaU925kfnzjCev0ciny7QMkPqMAFRtzCUYo5tdS"';
const request = {
  method: 'GET',
  uri: '/dir/index.html',
  username: 'Mufasa',
  password: 'Circle of Life',
  count: 1,
  cnonce: 'f2/wE4q74E6zIJEtWaHKaf5wv/H5QzzpXusqGemxURZJ',
};

describe('digest', () => {
  it('answers like the examples of RFC 7616 and RFC 2069', () => {
    const challenge = parseChallenge(RFC);
    if (!challenge) throw new Error('no challenge');
    expect(challenge).toMatchObject({ algorithm: 'SHA-256', qop: 'auth', stale: false });
    expect(authorization(challenge, request)).toContain(
      'response="753927fa0e85d155564e2e272a28d1802ca10daf4496794697cf8db5856cb6c1"',
    );
    const md5 = authorization({ ...challenge, algorithm: 'MD5' }, request);
    expect(md5).toContain('response="8ca523f5e9506fed4657c9700eebdbec"');
    expect(md5).toContain('qop=auth, nc=00000001, cnonce="f2/');
    expect(md5).toContain('opaque="FQhe/');

    const old = parseChallenge('Digest realm="testrealm@host.com",nonce="dcd98b7102dd2f0e8b11d0f600bfb0c093"');
    if (!old) throw new Error('no challenge');
    const header = authorization(old, { ...request, password: 'Circle Of Life' });
    // md5(md5(Mufasa:testrealm@host.com:Circle Of Life):nonce:md5(GET:/dir/index.html))
    expect(header).toContain('response="670fd8c2df070c60b045671b8b24ff02"');
    expect(header).not.toMatch(/qop|cnonce|opaque/);
  });

  it('reads what a FRITZ!Box sends, also when the nonce ran out', () => {
    const header = 'Digest realm="F!Box SOAP-Auth", nonce="0F00BA12", algorithm=MD5, qop="auth"';
    expect(parseChallenge(header)).toEqual({
      realm: 'F!Box SOAP-Auth',
      nonce: '0F00BA12',
      opaque: null,
      algorithm: 'MD5',
      qop: 'auth',
      stale: false,
    });
    expect(parseChallenge(`${header}, stale=TRUE`)?.stale).toBe(true);
  });

  it('refuses challenges it cannot answer or that would break out of the header', () => {
    for (const header of [
      undefined,
      '',
      'Basic realm="x"',
      'Digest realm="x"',
      'Digest realm="x", nonce="n", algorithm=MD5-sess',
      'Digest realm="x", nonce="n", qop="auth-int"',
      'Digest realm="x\\"y", nonce="n"',
      'Digest realm="x", nonce="n\r\nx: y"',
      `Digest realm="x", nonce="${'n'.repeat(2_000)}"`,
    ]) {
      expect(parseChallenge(header), header).toBeNull();
    }
  });
});
