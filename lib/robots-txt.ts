// robots.txt の読み取りと判定（RFC 9309 に沿う）
//
// - グループ: 連続した User-agent 行と、その後の Allow / Disallow 行。自分の名前（ROBOTS_PRODUCT_TOKEN）の
//   グループがあればそれだけを使い、無ければ「*」のグループを使う
// - パターン: 「*」は任意の文字列、末尾の「$」はURLの終わり。パスとクエリ（?以降）を合わせて照合する
// - 優先順位: いちばん長く一致したルールを採用。同じ長さなら Allow を優先
// - robots.txt が取れないとき: 404 などは制限なし。401・403 はボットを拒否しているとみなして全ページ取得しない
//   （RFC では 4xx は制限なし扱いだが、取得を拒否しているサイトには入らない方を選ぶ）。429・5xx・通信エラーも全ページ取得しない
// - 転送（3xx）: 転送先も取得する前に判定する（fetchRespectingRobots）

/** 取得時の User-Agent（lib/courses/extract.ts・lib/tuition/extract.ts の USER_AGENT）の製品名。robots.txt の User-agent と照合する */
export const ROBOTS_PRODUCT_TOKEN = 'TsushinKuchikomiBot';

/** RFC 9309 で読む必要があるのは先頭 500KiB まで */
const MAX_ROBOTS_BYTES = 500 * 1024;

export interface RobotsRule {
  allow: boolean;
  pattern: string;
}

export interface RobotsPolicy {
  rules: RobotsRule[];
  /** ok: 読めた / none: robots.txt が無い（制限なし） / blocked: 取得を拒否された・読めなかった（全ページ不可） */
  status: 'ok' | 'none' | 'blocked';
  /** blocked のときの理由（警告用） */
  reason?: string;
}

interface Group {
  agents: string[];
  rules: RobotsRule[];
}

/** robots.txt の本文から、userAgentToken に当てはまるルールを取り出す */
export function parseRobotsTxt(body: string, userAgentToken: string = ROBOTS_PRODUCT_TOKEN): RobotsRule[] {
  const groups: Group[] = [];
  let current: Group | null = null;
  let inAgentRun = false;
  for (const raw of body.split(/\r\n|\r|\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const field = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (field === 'user-agent') {
      if (!inAgentRun || !current) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      inAgentRun = true;
      continue;
    }
    inAgentRun = false;
    if ((field === 'allow' || field === 'disallow') && current && value) {
      current.rules.push({ allow: field === 'allow', pattern: value });
    }
  }

  const token = userAgentToken.toLowerCase();
  const matchesToken = (agent: string) => agent === token || agent.split('/')[0].trim() === token;
  const specific = groups.filter((group) => group.agents.some(matchesToken));
  const chosen = specific.length > 0 ? specific : groups.filter((group) => group.agents.includes('*'));
  return chosen.flatMap((group) => group.rules);
}

/** URL エンコードの表記ゆれ（日本語のまま・%e3 と %E3）をそろえる */
function normalizeForRobots(value: string): string {
  let out = '';
  for (const char of value) {
    const code = char.codePointAt(0)!;
    out += code > 0x7e || code <= 0x20 ? encodeURIComponent(char) : char;
  }
  return out.replace(/%[0-9a-f]{2}/gi, (escape) => escape.toUpperCase());
}

function patternToRegExp(pattern: string): RegExp {
  const anchored = pattern.endsWith('$');
  const body = normalizeForRobots(anchored ? pattern.slice(0, -1) : pattern);
  const source = body
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  return new RegExp(`^${source}${anchored ? '$' : ''}`);
}

/** URL が robots.txt のルール上、取得してよいか */
export function isAllowedByRobots(url: string, rules: RobotsRule[]): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.pathname === '/robots.txt') return true;
  const target = normalizeForRobots(parsed.pathname + parsed.search);
  let best: RobotsRule | null = null;
  let bestLength = -1;
  for (const rule of rules) {
    const pattern = rule.pattern.startsWith('/') || rule.pattern.startsWith('*') ? rule.pattern : `/${rule.pattern}`;
    if (!patternToRegExp(pattern).test(target)) continue;
    const length = normalizeForRobots(pattern).length;
    if (length > bestLength || (length === bestLength && rule.allow && best && !best.allow)) {
      best = rule;
      bestLength = length;
    }
  }
  return !best || best.allow;
}

const BLOCK_ALL: RobotsRule[] = [{ allow: false, pattern: '/' }];

/** origin（https://example.com）の robots.txt を取得して判定用のルールにする */
export async function loadRobotsPolicy(
  origin: string,
  fetcher: (url: string) => Promise<Response>,
  userAgentToken: string = ROBOTS_PRODUCT_TOKEN
): Promise<RobotsPolicy> {
  let response: Response;
  try {
    response = await fetcher(`${origin}/robots.txt`);
  } catch {
    return { rules: BLOCK_ALL, status: 'blocked', reason: 'robots.txt を取得できませんでした（通信エラー）' };
  }
  if (response.ok) {
    const body = (await response.text()).slice(0, MAX_ROBOTS_BYTES);
    return { rules: parseRobotsTxt(body, userAgentToken), status: 'ok' };
  }
  if (response.status === 401 || response.status === 403) {
    return { rules: BLOCK_ALL, status: 'blocked', reason: `robots.txt の取得を拒否されました（${response.status}）` };
  }
  if (response.status === 429 || response.status >= 500) {
    return { rules: BLOCK_ALL, status: 'blocked', reason: `robots.txt を取得できませんでした（${response.status}）` };
  }
  return { rules: [], status: 'none' };
}

export interface RobotsGuard {
  /** 取得してよければ null、取得しないときはその理由（警告用） */
  check(url: string): Promise<string | null>;
}

/**
 * サイトごとの robots.txt を1回だけ読み、URL ごとに取得してよいかを答える。
 * 1回の抽出（1校分）ごとに作る。fetcher は転送をたどる取得（robots.txt 自体の取得に使う）。
 */
export function createRobotsGuard(
  fetcher: (url: string) => Promise<Response>,
  userAgentToken: string = ROBOTS_PRODUCT_TOKEN
): RobotsGuard {
  const policies = new Map<string, Promise<RobotsPolicy>>();
  return {
    async check(url: string): Promise<string | null> {
      let origin: string;
      try {
        origin = new URL(url).origin;
      } catch {
        return `URLの形が正しくありません: ${url}`;
      }
      let policy = policies.get(origin);
      if (!policy) {
        policy = loadRobotsPolicy(origin, fetcher, userAgentToken);
        policies.set(origin, policy);
      }
      const resolved = await policy;
      if (resolved.status === 'blocked') return `${resolved.reason}: ${origin}`;
      return isAllowedByRobots(url, resolved.rules) ? null : `robots.txt で取得が禁止されています: ${url}`;
    },
  };
}

export class RobotsBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RobotsBlockedError';
  }
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 5;

/**
 * robots.txt を確かめてから取得する。転送（3xx）は自分でたどり、転送先も取得する前に1つずつ確かめる。
 * fetchOnce には転送をたどらない取得（redirect: 'manual'）を渡す。返る Response の url は最後に取得したURL。
 * 禁止されていれば RobotsBlockedError を投げる（禁止されたURLには1回も取得しに行かない）。
 */
export async function fetchRespectingRobots(
  url: string,
  guard: RobotsGuard,
  fetchOnce: (url: string) => Promise<Response>
): Promise<Response> {
  let current = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const reason = await guard.check(current);
    if (reason) throw new RobotsBlockedError(reason);
    const response = await fetchOnce(current);
    const location = response.headers.get('location');
    if (!REDIRECT_STATUSES.has(response.status) || !location) return response;
    await response.body?.cancel().catch(() => undefined);
    current = new URL(location, current).href;
  }
  throw new Error(`転送が多すぎるため取得をやめました: ${url}`);
}
