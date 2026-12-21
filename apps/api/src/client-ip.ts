// The real client IP of a request (docs/specs/S1-08-admin-rate-limit-audit.md BR-A20, BR-A21; gateway
// spec S1-10 BR-G20, BR-G22; TL decisions D17, D24). The TCP peer is the client, unless the peer is a
// trusted proxy (TRUSTED_PROXY_CIDRS: Caddy). Only then is one header read, the one of the environment
// (CLIENT_IP_HEADER):
//   x-forwarded-for            local and Compose: Caddy drops the client's value and sets the address
//                              it saw, so the right-most untrusted entry is the client
//   cloudfront-viewer-address  staging: Caddy only sees CloudFront, which puts "viewer-ip:port" here
// Each environment reads a single header, so a client cannot choose its IP by sending the other one.
import { BlockList, isIP } from 'node:net';
import type { IncomingHttpHeaders, IncomingMessage } from 'node:http';

export const CLIENT_IP_HEADERS = ['x-forwarded-for', 'cloudfront-viewer-address'] as const;
export type ClientIpHeader = (typeof CLIENT_IP_HEADERS)[number];

/** Loopback over IPv4 and IPv6: Caddy on the same machine (local development). */
export const DEFAULT_TRUSTED_PROXY_CIDRS = '127.0.0.1/32,::1/128';

/** Key part used when the socket has no address any more (the client already went away). */
export const UNKNOWN_IP = 'unknown';

export interface Cidr {
  address: string;
  prefix: number;
  family: 'ipv4' | 'ipv6';
}

/** `10.89.0.10/32,::1/128` as a list, or undefined when the list is empty or an entry is no CIDR. */
export function parseCidrList(text: string): Cidr[] | undefined {
  const entries = text
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '');
  if (entries.length === 0) return undefined;
  const cidrs: Cidr[] = [];
  for (const entry of entries) {
    const match = /^([0-9A-Fa-f.:]+)\/(\d{1,3})$/.exec(entry);
    if (match === null) return undefined;
    const address = match[1] ?? '';
    const prefix = Number(match[2]);
    const version = isIP(address);
    if (version === 4 && prefix <= 32) cidrs.push({ address, prefix, family: 'ipv4' });
    else if (version === 6 && prefix <= 128) cidrs.push({ address, prefix, family: 'ipv6' });
    else return undefined;
  }
  return cidrs;
}

/** `::ffff:10.0.0.1` (an IPv4 client of a dual-stack socket) becomes `10.0.0.1`; IPv6 is lower-cased. */
export function normalizeIp(address: string): string {
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(address);
  return mapped?.[1] ?? address.toLowerCase();
}

/** The viewer IP of `CloudFront-Viewer-Address` (`ip:port`, IPv6 maybe in brackets), if valid. */
function viewerAddress(value: string): string | undefined {
  const text = value.trim();
  const colon = text.lastIndexOf(':');
  if (colon <= 0) return undefined;
  let host = text.slice(0, colon).trim();
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  const ip = normalizeIp(host);
  return isIP(ip) === 0 ? undefined : ip;
}

export class ClientIpResolver {
  readonly #trusted = new BlockList();
  readonly #header: ClientIpHeader;

  constructor(trustedProxies: readonly Cidr[], header: ClientIpHeader) {
    for (const cidr of trustedProxies)
      this.#trusted.addSubnet(cidr.address, cidr.prefix, cidr.family);
    this.#header = header;
  }

  isTrusted(ip: string): boolean {
    const version = isIP(ip);
    return version !== 0 && this.#trusted.check(ip, version === 4 ? 'ipv4' : 'ipv6');
  }

  /** BR-A20 for a connection from `peer` with these request headers. */
  resolve(peer: string | undefined, headers: IncomingHttpHeaders): string {
    const peerIp = peer === undefined ? UNKNOWN_IP : normalizeIp(peer);
    if (!this.isTrusted(peerIp)) return peerIp;
    const raw = headers[this.#header];
    // Node.js joins repeated headers with ", "; an array only comes from hand-built header objects.
    const value = Array.isArray(raw) ? raw.join(',') : raw;
    if (value === undefined) return peerIp;
    if (this.#header === 'cloudfront-viewer-address') return viewerAddress(value) ?? peerIp;

    // X-Forwarded-For from right to left: skip trusted proxies, stop at the first other address.
    // A value that is no IP ends the walk with the last valid address (at first, the peer).
    let candidate = peerIp;
    const entries = value.split(',');
    for (let index = entries.length - 1; index >= 0; index -= 1) {
      const ip = normalizeIp((entries[index] ?? '').trim());
      if (isIP(ip) === 0) return candidate;
      if (!this.isTrusted(ip)) return ip;
      candidate = ip;
    }
    // Every entry is a trusted proxy: the left-most one is the closest to the client.
    return candidate;
  }

  forRequest(req: IncomingMessage): string {
    return this.resolve(req.socket.remoteAddress, req.headers);
  }
}
