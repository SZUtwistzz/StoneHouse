import { lookup } from 'node:dns/promises';
import { isForbiddenAddress } from '../web/fetcher.js';

export interface CalendsMoney {
  amount: number | null;
  currency: string;
  converted: number | null;
  convertedCurrency: string;
  known_total?: number;
}

export interface CalendsSubscriptionRow {
  id: string;
  name: string;
  account?: string | null;
  category?: string | null;
  tags?: string[];
  status: string;
  kind: 'mine' | 'share_owner' | 'share_member' | 'proxy' | string;
  price?: CalendsMoney | null;
  cycle?: string | null;
  monthly?: CalendsMoney | null;
  my_share_factor?: number | null;
  next_charge?: string | null;
  service_expires?: string | null;
  cancel_by?: string | null;
  last_charge?: string | null;
  method?: string | null;
  region?: string | null;
  start?: string | null;
  end?: string | null;
}

export interface CalendsVerifyResult {
  endpointUrl: string;
  baseUrl: string;
  serverName: string;
  serverVersion: string;
  protocolVersion: string;
}

export class CalendsError extends Error {
  constructor(
    public readonly code:
      | 'CALENDS_INVALID_URL'
      | 'CALENDS_BLOCKED_ADDRESS'
      | 'CALENDS_AUTH_FAILED'
      | 'CALENDS_UNREACHABLE'
      | 'CALENDS_INVALID_RESPONSE',
    message: string,
    public readonly statusCode = 502,
  ) {
    super(message);
    this.name = 'CalendsError';
  }
}

export interface CalendsClientOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  allowedOrigins?: string[];
  resolveHost?: (host: string) => Promise<string[]>;
}

const DEFAULT_LOOPBACK_ORIGINS = new Set(['http://127.0.0.1:8787', 'http://localhost:8787', 'http://[::1]:8787']);
const MCP_PROTOCOL_VERSION = '2025-06-18';
const MAX_BODY_BYTES = 2 * 1024 * 1024;

export function normalizeCalendsUrl(raw: string): { endpointUrl: string; baseUrl: string; origin: string; hostLabel: string } {
  const trimmed = raw.trim();
  if (!trimmed) throw new CalendsError('CALENDS_INVALID_URL', '请填写 Calends 服务地址', 400);
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new CalendsError('CALENDS_INVALID_URL', 'Calends 服务地址格式无效', 400);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new CalendsError('CALENDS_INVALID_URL', 'Calends 仅支持 http:// 或 https:// 地址', 400);
  }
  if (url.username || url.password) {
    throw new CalendsError('CALENDS_INVALID_URL', 'Calends 地址不能包含内嵌账号密码', 400);
  }
  url.hash = '';
  url.search = '';
  const cleanPath = url.pathname.replace(/\/+$/, '');
  const basePath = cleanPath.endsWith('/mcp') ? cleanPath.slice(0, -4) : cleanPath;
  const baseUrl = `${url.origin}${basePath}`;
  const endpointUrl = `${baseUrl}/mcp`;
  return { endpointUrl, baseUrl, origin: url.origin.toLowerCase(), hostLabel: url.host };
}

function parseAllowedOrigins(extra?: string[]): Set<string> {
  const out = new Set(DEFAULT_LOOPBACK_ORIGINS);
  const envRaw = process.env.STONE_CALENDS_ALLOWED_ORIGINS ?? '';
  for (const entry of [...envRaw.split(','), ...(extra ?? [])]) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    try {
      out.add(new URL(trimmed).origin.toLowerCase());
    } catch {
      // Ignore malformed env entries rather than crashing startup.
    }
  }
  return out;
}

async function assertUrlAllowed(urlStr: string, allowedOrigins: Set<string>, resolveHost: (host: string) => Promise<string[]>): Promise<void> {
  const u = new URL(urlStr);
  const origin = u.origin.toLowerCase();
  if (allowedOrigins.has(origin)) return;
  if (u.protocol !== 'https:') {
    throw new CalendsError('CALENDS_INVALID_URL', '非本机白名单地址必须使用 HTTPS', 400);
  }
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (isForbiddenAddress(host)) {
    throw new CalendsError('CALENDS_BLOCKED_ADDRESS', '该地址属于受限内网地址，请使用 HTTPS 公网地址或已放行的新加坡本机 Calends 地址', 400);
  }
  let addresses: string[];
  try {
    addresses = await resolveHost(host);
  } catch {
    throw new CalendsError('CALENDS_UNREACHABLE', '无法解析 Calends 域名', 502);
  }
  if (!addresses.length || addresses.some((addr) => isForbiddenAddress(addr))) {
    throw new CalendsError('CALENDS_BLOCKED_ADDRESS', 'Calends 域名解析到了受限内网地址', 400);
  }
}

async function defaultResolveHost(host: string): Promise<string[]> {
  const rows = await lookup(host, { all: true, verbatim: true });
  return rows.map((r) => r.address);
}

async function readBoundedText(res: Response, maxBytes: number): Promise<string> {
  const cl = Number(res.headers.get('content-length') ?? '');
  if (Number.isFinite(cl) && cl > maxBytes) {
    throw new CalendsError('CALENDS_INVALID_RESPONSE', 'Calends 返回内容过大', 502);
  }
  const text = await res.text();
  if (Buffer.byteLength(text, 'utf8') > maxBytes) {
    throw new CalendsError('CALENDS_INVALID_RESPONSE', 'Calends 返回内容过大', 502);
  }
  return text;
}

export class CalendsMcpClient {
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly allowedOrigins: Set<string>;
  private readonly resolveHost: (host: string) => Promise<string[]>;

  constructor(opts: CalendsClientOptions = {}) {
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? 12_000;
    this.allowedOrigins = parseAllowedOrigins(opts.allowedOrigins);
    this.resolveHost = opts.resolveHost ?? defaultResolveHost;
  }

  private async rpc<T>(rawUrl: string, token: string, method: string, params: Record<string, unknown>, id: number): Promise<T> {
    const { endpointUrl } = normalizeCalendsUrl(rawUrl);
    if (!optsHasCustomFetch(this.fetchImpl)) {
      await assertUrlAllowed(endpointUrl, this.allowedOrigins, this.resolveHost);
    } else {
      // Even with injected fetch in tests, still enforce URL syntax & SSRF guard unless explicitly allowed.
      await assertUrlAllowed(endpointUrl, this.allowedOrigins, this.resolveHost);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let res: Response;
    try {
      res = await this.fetchImpl(endpointUrl, {
        method: 'POST',
        redirect: 'error',
        signal: controller.signal,
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          authorization: `Bearer ${token.trim()}`,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
      });
    } catch (err) {
      const msg = err instanceof Error && err.name === 'AbortError' ? '连接 Calends 超时' : '无法连接到 Calends 服务';
      throw new CalendsError('CALENDS_UNREACHABLE', msg, 502);
    } finally {
      clearTimeout(timer);
    }

    if (res.status === 401 || res.status === 403) {
      throw new CalendsError('CALENDS_AUTH_FAILED', 'Calends 只读令牌无效、已撤销或权限不足', 401);
    }
    if (res.status < 200 || res.status >= 300) {
      throw new CalendsError('CALENDS_UNREACHABLE', `Calends 服务返回 HTTP ${res.status}`, 502);
    }

    const bodyText = await readBoundedText(res, MAX_BODY_BYTES);
    let parsed: { result?: T; error?: { code?: number; message?: string } };
    try {
      parsed = JSON.parse(bodyText) as typeof parsed;
    } catch {
      throw new CalendsError('CALENDS_INVALID_RESPONSE', 'Calends 返回的不是有效的 JSON-RPC 响应', 502);
    }
    if (parsed.error) {
      const code = parsed.error.code;
      if (code === -32001 || code === 401 || code === 403) {
        throw new CalendsError('CALENDS_AUTH_FAILED', 'Calends 拒绝了当前只读令牌', 401);
      }
      throw new CalendsError('CALENDS_INVALID_RESPONSE', 'Calends MCP 调用失败', 502);
    }
    if (parsed.result === undefined) {
      throw new CalendsError('CALENDS_INVALID_RESPONSE', 'Calends MCP 响应缺少 result 字段', 502);
    }
    return parsed.result;
  }

  async verify(rawUrl: string, token: string): Promise<CalendsVerifyResult> {
    const { endpointUrl, baseUrl } = normalizeCalendsUrl(rawUrl);
    const result = await this.rpc<{
      protocolVersion?: string;
      serverInfo?: { name?: string; version?: string };
    }>(
      endpointUrl,
      token,
      'initialize',
      {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'stone-house', version: '0.1.0' },
      },
      1,
    );
    const serverName = result.serverInfo?.name ?? '';
    if (serverName !== 'calends') {
      throw new CalendsError('CALENDS_INVALID_RESPONSE', '目标地址不是 Calends MCP 服务', 400);
    }
    return {
      endpointUrl,
      baseUrl,
      serverName,
      serverVersion: result.serverInfo?.version ?? '1.0.0',
      protocolVersion: result.protocolVersion ?? MCP_PROTOCOL_VERSION,
    };
  }

  async listSubscriptions(rawUrl: string, token: string, currencyOut = 'CNY'): Promise<CalendsSubscriptionRow[]> {
    const result = await this.rpc<{
      isError?: boolean;
      structuredContent?: unknown;
      content?: Array<{ type?: string; text?: string }>;
    }>(
      rawUrl,
      token,
      'tools/call',
      {
        name: 'list_subscriptions',
        arguments: { status: 'all', kind: 'all', currency_out: currencyOut, limit: 500 },
      },
      2,
    );
    if (result.isError) {
      throw new CalendsError('CALENDS_INVALID_RESPONSE', 'Calends list_subscriptions 返回错误', 502);
    }

    let payload: unknown = result.structuredContent;
    if (payload === undefined) {
      const textBlock = result.content?.find((c) => c.type === 'text' && typeof c.text === 'string')?.text;
      if (!textBlock) {
        throw new CalendsError('CALENDS_INVALID_RESPONSE', 'Calends list_subscriptions 响应缺少文本数据', 502);
      }
      try {
        payload = JSON.parse(textBlock);
      } catch {
        throw new CalendsError('CALENDS_INVALID_RESPONSE', 'Calends 订阅列表 JSON 解析失败', 502);
      }
    }

    const list = Array.isArray(payload)
      ? payload
      : payload && typeof payload === 'object' && Array.isArray((payload as { items?: unknown }).items)
        ? (payload as { items: unknown[] }).items
        : payload && typeof payload === 'object' && Array.isArray((payload as { subscriptions?: unknown }).subscriptions)
          ? (payload as { subscriptions: unknown[] }).subscriptions
          : null;

    if (!list) {
      throw new CalendsError('CALENDS_INVALID_RESPONSE', 'Calends 订阅列表格式无法识别', 502);
    }

    return list.filter((item): item is CalendsSubscriptionRow => {
      if (!item || typeof item !== 'object') return false;
      const r = item as Record<string, unknown>;
      return typeof r.id === 'string' && r.id.trim().length > 0 && typeof r.name === 'string' && r.name.trim().length > 0;
    });
  }
}

function optsHasCustomFetch(fn: typeof fetch): boolean {
  return fn !== fetch;
}
