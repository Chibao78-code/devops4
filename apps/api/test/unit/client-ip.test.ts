import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ClientIpResolver,
  DEFAULT_TRUSTED_PROXY_CIDRS,
  normalizeIp,
  parseCidrList,
  UNKNOWN_IP,
  type ClientIpHeader,
} from '../../src/client-ip.ts';

function resolver(cidrs = DEFAULT_TRUSTED_PROXY_CIDRS, header: ClientIpHeader = 'x-forwarded-for') {
  const trusted = parseCidrList(cidrs);
  assert.ok(trusted, cidrs);
  return new ClientIpResolver(trusted, header);
}

describe('parseCidrList (TRUSTED_PROXY_CIDRS)', () => {
  it('reads IPv4 and IPv6 CIDRs separated by commas', () => {
    assert.deepEqual(parseCidrList(' 10.89.0.10/32, ::1/128 ,192.168.0.0/16'), [
      { address: '10.89.0.10', prefix: 32, family: 'ipv4' },
      { address: '::1', prefix: 128, family: 'ipv6' },
      { address: '192.168.0.0', prefix: 16, family: 'ipv4' },
    ]);
  });

  it('refuses empty lists, bare addresses, bad prefixes and names', () => {
    for (const text of [
      '',
      ',',
      '10.89.0.10',
      '10.89.0.10/33',
      '::1/129',
      '10.89.0/24',
      'caddy/32',
      '10.89.0.10/32,nope',
      'fe80::1%eth0/64',
    ]) {
      assert.equal(parseCidrList(text), undefined, text);
    }
  });
});

describe('normalizeIp', () => {
  it('turns an IPv4-mapped IPv6 address into IPv4 and lower-cases IPv6', () => {
    assert.equal(normalizeIp('::ffff:127.0.0.1'), '127.0.0.1');
    assert.equal(normalizeIp('::FFFF:10.0.0.1'), '10.0.0.1');
    assert.equal(normalizeIp('2001:DB8::1'), '2001:db8::1');
    assert.equal(normalizeIp('198.51.100.7'), '198.51.100.7');
  });
});

describe('ClientIpResolver (BR-A20, BR-A21)', () => {
  it('uses the peer and ignores every header when the peer is not a trusted proxy', () => {
    const ips = resolver('192.0.2.1/32');
    const headers = {
      'x-forwarded-for': '198.51.100.7',
      'cloudfront-viewer-address': '203.0.113.9:4431',
    };
    assert.equal(ips.resolve('127.0.0.1', headers), '127.0.0.1');
    assert.equal(ips.resolve('::ffff:10.1.2.3', headers), '10.1.2.3');
  });

  it('uses the peer when a trusted proxy sends no header', () => {
    assert.equal(resolver().resolve('127.0.0.1', {}), '127.0.0.1');
    assert.equal(resolver().resolve('::1', {}), '::1');
    assert.equal(resolver().resolve(undefined, {}), UNKNOWN_IP);
  });

  it('takes the right-most untrusted X-Forwarded-For entry behind a trusted proxy', () => {
    const ips = resolver('127.0.0.1/32,10.89.0.0/24');
    assert.equal(ips.resolve('127.0.0.1', { 'x-forwarded-for': '198.51.100.7' }), '198.51.100.7');
    // A client-supplied left part never wins over what the proxies appended.
    assert.equal(
      ips.resolve('127.0.0.1', { 'x-forwarded-for': '1.2.3.4, 198.51.100.7, 10.89.0.5' }),
      '198.51.100.7',
    );
    assert.equal(
      ips.resolve('127.0.0.1', { 'x-forwarded-for': '::ffff:198.51.100.8' }),
      '198.51.100.8',
    );
  });

  it('stops at a value that is no IP and keeps the last valid address', () => {
    const ips = resolver('127.0.0.1/32,10.89.0.0/24');
    assert.equal(ips.resolve('127.0.0.1', { 'x-forwarded-for': 'garbage' }), '127.0.0.1');
    assert.equal(ips.resolve('127.0.0.1', { 'x-forwarded-for': '' }), '127.0.0.1');
    assert.equal(
      ips.resolve('127.0.0.1', { 'x-forwarded-for': '198.51.100.7, unknown, 10.89.0.5' }),
      '10.89.0.5',
    );
    assert.equal(ips.resolve('127.0.0.1', { 'x-forwarded-for': '198.51.100.7:1234' }), '127.0.0.1');
  });

  it('takes the left-most entry when every X-Forwarded-For entry is a trusted proxy', () => {
    const ips = resolver('127.0.0.1/32,10.89.0.0/24');
    assert.equal(
      ips.resolve('127.0.0.1', { 'x-forwarded-for': '10.89.0.7, 10.89.0.5' }),
      '10.89.0.7',
    );
  });

  it('reads only CloudFront-Viewer-Address in cloudfront mode, whatever X-Forwarded-For says', () => {
    const ips = resolver(DEFAULT_TRUSTED_PROXY_CIDRS, 'cloudfront-viewer-address');
    const forwarded = { 'x-forwarded-for': '198.51.100.7' };
    assert.equal(
      ips.resolve('127.0.0.1', { ...forwarded, 'cloudfront-viewer-address': '203.0.113.9:4431' }),
      '203.0.113.9',
    );
    assert.equal(
      ips.resolve('127.0.0.1', { 'cloudfront-viewer-address': '[2001:DB8::7]:443' }),
      '2001:db8::7',
    );
    assert.equal(
      ips.resolve('127.0.0.1', { 'cloudfront-viewer-address': '2001:db8::7:443' }),
      '2001:db8::7',
    );
    // Missing or malformed: the peer, never X-Forwarded-For.
    assert.equal(ips.resolve('127.0.0.1', forwarded), '127.0.0.1');
    assert.equal(
      ips.resolve('127.0.0.1', { ...forwarded, 'cloudfront-viewer-address': '203.0.113.9' }),
      '127.0.0.1',
    );
    assert.equal(
      ips.resolve('127.0.0.1', { 'cloudfront-viewer-address': 'viewer:4431' }),
      '127.0.0.1',
    );
  });

  it('ignores CloudFront-Viewer-Address in x-forwarded-for mode (a client cannot pick its IP)', () => {
    assert.equal(
      resolver().resolve('127.0.0.1', { 'cloudfront-viewer-address': '203.0.113.9:4431' }),
      '127.0.0.1',
    );
  });
});
