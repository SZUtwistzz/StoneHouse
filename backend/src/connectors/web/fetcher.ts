import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { isIP } from 'node:net';
import { Agent, fetch as undiciFetch } from 'undici';

export interface FetchedPage {
  requestedUrl: string;
  finalUrl: string;
  status: number;
  contentType: string;
  /** Decoded body for HTML responses; null for other types or failures. */
  html: string | null;
}

export class FetchBlockedError extends Error {
  constructor(readonly code: 'BLOCKED_ADDRESS' | 'BLOCKED_SCHEME' | 'BLOCKED_PORT' | 'TOO_MANY_REDIRECTS' | 'TOO_LARGE' | 'TIMEOUT' | 'NETWORK', message: string) {
    super(message);
  }
}

export interface PageRequest { signal?: AbortSignal; allowUrl?: (url:string)=>boolean }

export interface ContentFetcher {
  fetchPage(url: string, request?:PageRequest): Promise<FetchedPage>;
}

/** Parses an IPv6 address (with optional %zone) into eight 16-bit groups, or null if invalid. */
function parseIpv6Groups(raw: string): number[] | null {
  const ip = raw.split('%')[0]!.toLowerCase();
  let work = ip;
  const lastColon = work.lastIndexOf(':');
  if (lastColon !== -1 && work.includes('.')) {
    const v4 = work.slice(lastColon + 1).split('.').map(Number);
    if (v4.length !== 4 || v4.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
    const hi = ((v4[0]! << 8) | v4[1]!).toString(16);
    const lo = ((v4[2]! << 8) | v4[3]!).toString(16);
    work = `${work.slice(0, lastColon)}:${hi}:${lo}`;
  }
  const halves = work.split('::');
  if (halves.length > 2) return null;
  const parsePart = (part: string): number[] | null => {
    if (!part) return [];
    const nums = part.split(':').map((h) => (/^[0-9a-f]{1,4}$/.test(h) ? parseInt(h, 16) : NaN));
    return nums.some((n) => Number.isNaN(n)) ? null : nums;
  };
  const left = parsePart(halves[0]!);
  const right = halves.length === 2 ? parsePart(halves[1]!) : [];
  if (!left || !right) return null;
  if (halves.length === 1) return left.length === 8 ? left : null;
  const missing = 8 - left.length - right.length;
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function groupsToIpv4(hi: number, lo: number): string {
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

/** True for addresses a server on the public internet must never be tricked into calling. */
export function isForbiddenAddress(ip: string, opts: { allowFakeIp?: boolean } = {}): boolean {
  const cleanIp = ip.replace(/^\[|\]$/g, '').split('%')[0]!;
  if (isIP(cleanIp) === 6) {
    const g = parseIpv6Groups(cleanIp);
    if (!g) return true;
    const [g0, g1, g2, g3, g4, g5, g6, g7] = g as [number, number, number, number, number, number, number, number];
    const zeroPrefix6 = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0;
    // :: (unspecified) and ::1 (loopback)
    if (zeroPrefix6 && g6 === 0 && (g7 === 0 || g7 === 1)) return true;
    // Deprecated IPv4-compatible ::/96
    if (zeroPrefix6) return isForbiddenAddress(groupsToIpv4(g6, g7), opts);
    // IPv4-mapped ::ffff:0:0/96
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
      return isForbiddenAddress(groupsToIpv4(g6, g7), opts);
    }
    // IPv4-translated ::ffff:0:0:0/96
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0xffff && g5 === 0) {
      return isForbiddenAddress(groupsToIpv4(g6, g7), opts);
    }
    // Well-known NAT64 64:ff9b::/96 -> inspect embedded IPv4
    if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
      return isForbiddenAddress(groupsToIpv4(g6, g7), opts);
    }
    // Local-use NAT64 64:ff9b:1::/48
    if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0x0001) return true;
    // ULA fc00::/7, link-local fe80::/10, deprecated site-local fec0::/10, multicast ff00::/8
    if ((g0 & 0xfe00) === 0xfc00 || (g0 & 0xffc0) === 0xfe80 || (g0 & 0xffc0) === 0xfec0 || (g0 & 0xff00) === 0xff00) return true;
    // Discard 100::/64, documentation 2001:db8::/32
    if ((g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) || (g0 === 0x2001 && g1 === 0x0db8)) return true;
    return false;
  }
  const p = cleanIp.split('.').map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = p as [number, number, number, number];
  return (
    a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) || // CGNAT — also Tailscale's address space
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0) ||
    // 198.18.0.0/15 — also what local proxies in fake-IP mode answer for every domain (dev only).
    (a === 198 && (b === 18 || b === 19) && !opts.allowFakeIp)
  );
}

function findBlockedCause(err: unknown): FetchBlockedError | null {
  let cur: unknown = err;
  for (let depth = 0; depth < 5 && cur; depth++) {
    if (cur instanceof FetchBlockedError) return cur;
    cur = typeof cur === 'object' && 'cause' in cur ? (cur as { cause?: unknown }).cause : null;
  }
  return null;
}

function isTimeoutError(err: unknown): boolean {
  let cur: unknown = err;
  for (let depth = 0; depth < 5 && cur; depth++) {
    const name = typeof cur === 'object' && 'name' in cur ? (cur as { name?: unknown }).name : null;
    if (name === 'TimeoutError' || name === 'AbortError') return true;
    cur = typeof cur === 'object' && 'cause' in cur ? (cur as { cause?: unknown }).cause : null;
  }
  return false;
}

export interface HttpContentFetcherOptions {
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  userAgent?: string;
  allowFakeIp?: boolean;
  /** Test seam: override DNS lookup while keeping connect-time SSRF validation intact. */
  lookup?: typeof dnsLookup;
  /** Test seam: override undici fetch call (still receives every validated hop & timeout signal). */
  fetch?: typeof undiciFetch;
}

/**
 * Fetches public web pages for the native reader.
 *
 * SSRF defence for a server on the public internet: only http(s) on 80/443, every redirect hop
 * re-validated, and the *connect-time* DNS answer is checked (so DNS rebinding between a check
 * and the connection cannot reach 127.0.0.1, the VPS metadata service or the tailnet).
 * Bodies are capped and requests time out.
 */
export class HttpContentFetcher implements ContentFetcher {
  private readonly agent: Agent;

  constructor(private readonly opts: HttpContentFetcherOptions = {}) {
    const resolver = opts.lookup ?? dnsLookup;
    this.agent = new Agent({
      connect: {
        lookup: (hostname, options, cb) => {
          resolver(hostname, { ...options, all: true }, (err, addresses) => {
            if (err) return cb(err, '', 4);
            const list = (Array.isArray(addresses) ? addresses : [addresses]) as unknown as LookupAddress[];
            const bad = list.find((a) => isForbiddenAddress(a.address, { allowFakeIp: this.opts.allowFakeIp }));
            if (bad || !list.length) return cb(new FetchBlockedError('BLOCKED_ADDRESS', `refusing to connect to ${hostname}`), '', 4);
            if ((options as { all?: boolean }).all) return (cb as unknown as (e: null, a: LookupAddress[]) => void)(null, list);
            cb(null, list[0]!.address, list[0]!.family);
          });
        },
      },
    });
  }

  async close(): Promise<void> {
    await this.agent.close();
  }

  async fetchPage(url: string, request:PageRequest={}): Promise<FetchedPage> {
    const timeout = AbortSignal.timeout(this.opts.timeoutMs ?? 10_000);
    const signal = request.signal ? AbortSignal.any([request.signal,timeout]) : timeout;
    const maxRedirects = this.opts.maxRedirects ?? 5;
    const maxBytes = this.opts.maxBytes ?? 3 * 1024 * 1024;
    const fetchFn = this.opts.fetch ?? undiciFetch;
    let current = url;
    for (let hop = 0; hop <= maxRedirects; hop++) {
      if (request.allowUrl && !request.allowUrl(current)) throw new FetchBlockedError('BLOCKED_ADDRESS','page is outside the allowed scope');
      let u: URL;
      try {
        u = new URL(current);
      } catch {
        throw new FetchBlockedError('BLOCKED_SCHEME', 'invalid url');
      }
      if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new FetchBlockedError('BLOCKED_SCHEME', 'only http(s) is allowed');
      if (u.port && u.port !== '80' && u.port !== '443') throw new FetchBlockedError('BLOCKED_PORT', 'only ports 80/443 are allowed');
      const host = u.hostname.replace(/^\[|\]$/g, '');
      if (isIP(host) && isForbiddenAddress(host, { allowFakeIp: this.opts.allowFakeIp })) {
        throw new FetchBlockedError('BLOCKED_ADDRESS', 'private address');
      }
      let res;
      try {
        res = await fetchFn(u, {
          dispatcher: this.agent,
          redirect: 'manual',
          signal,
          headers: {
            'user-agent': this.opts.userAgent ?? 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15 StoneHouseReader/0.1',
            accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5',
            'accept-language': 'zh-CN,zh;q=0.9,en;q=0.6',
          },
        });
      } catch (err) {
        const blocked = findBlockedCause(err);
        if (blocked) throw blocked;
        if (isTimeoutError(err)) throw new FetchBlockedError('TIMEOUT', 'request timed out');
        throw new FetchBlockedError('NETWORK', (err as Error).message);
      }
      if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
        const location = res.headers.get('location')!;
        await res.body?.cancel();
        try {
          current = new URL(location, u).toString();
        } catch {
          throw new FetchBlockedError('BLOCKED_SCHEME', 'invalid redirect location');
        }
        continue;
      }
      const contentType = res.headers.get('content-type') ?? '';
      if (!/text\/html|application\/xhtml/i.test(contentType)) {
        await res.body?.cancel();
        return { requestedUrl: url, finalUrl: current, status: res.status, contentType, html: null };
      }
      const declaredLength = Number(res.headers.get('content-length'));
      if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
        await res.body?.cancel();
        throw new FetchBlockedError('TOO_LARGE', 'page is too large');
      }
      if (!res.body) {
        return { requestedUrl: url, finalUrl: current, status: res.status, contentType, html: '' };
      }
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        for await (const chunk of res.body as AsyncIterable<Uint8Array>) {
          size += chunk.byteLength;
          if (size > maxBytes) {
            throw new FetchBlockedError('TOO_LARGE', 'page is too large');
          }
          chunks.push(chunk);
        }
      } catch (err) {
        const blocked = findBlockedCause(err);
        if (blocked) throw blocked;
        if (isTimeoutError(err)) throw new FetchBlockedError('TIMEOUT', 'request timed out');
        throw new FetchBlockedError('NETWORK', (err as Error).message);
      }
      const buf = Buffer.concat(chunks);
      const charset = /charset=([\w-]+)/i.exec(contentType)?.[1] ?? /<meta[^>]+charset=["']?([\w-]+)/i.exec(buf.subarray(0, 2048).toString('latin1'))?.[1] ?? 'utf-8';
      let html: string;
      try {
        html = new TextDecoder(charset.toLowerCase()).decode(buf);
      } catch {
        html = buf.toString('utf8');
      }
      return { requestedUrl: url, finalUrl: current, status: res.status, contentType, html };
    }
    throw new FetchBlockedError('TOO_MANY_REDIRECTS', 'too many redirects');
  }
}

/** Deterministic fetcher for tests and the offline demo. */
export class StaticContentFetcher implements ContentFetcher {
  readonly calls: string[] = [];
  constructor(private readonly pages: Record<string, Partial<FetchedPage> & { html?: string | null }> = {}) {}
  set(url: string, page: Partial<FetchedPage>): void {
    this.pages[url] = page;
  }
  async fetchPage(url: string, request:PageRequest={}): Promise<FetchedPage> {
    request.signal?.throwIfAborted();
    if (request.allowUrl && !request.allowUrl(url)) throw new FetchBlockedError('BLOCKED_ADDRESS','page is outside the allowed scope');
    this.calls.push(url);
    const p = this.pages[url];
    if (!p) throw new FetchBlockedError('NETWORK', 'offline demo: page not available');
    return { requestedUrl: url, finalUrl: p.finalUrl ?? url, status: p.status ?? 200, contentType: p.contentType ?? 'text/html; charset=utf-8', html: p.html ?? null };
  }
}
