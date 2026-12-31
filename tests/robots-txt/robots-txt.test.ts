import { afterEach, describe, expect, it, vi } from 'vitest';
import { extractCoursesFromOfficialSite } from '@/lib/courses/extract';
import {
  createRobotsGuard,
  fetchRespectingRobots,
  isAllowedByRobots,
  loadRobotsPolicy,
  parseRobotsTxt,
  RobotsBlockedError,
} from '@/lib/robots-txt';
import { extractTuitionFromOfficialSite } from '@/lib/tuition/extract';

const allowed = (robots: string, url: string) => isAllowedByRobots(url, parseRobotsTxt(robots));

describe('parseRobotsTxt / isAllowedByRobots', () => {
  it('「Disallow: /*?*」はクエリ付きのURLだけを禁止する（トライ式高等学院の robots.txt）', () => {
    const robots = 'User-agent: *\nAllow: /\n\nDisallow: /*?*\nSitemap: https://www.try-gakuin.com/sitemap.xml\n\nUser-agent: bingbot\nCrawl-delay: 10\n';
    expect(allowed(robots, 'https://www.try-gakuin.com/support_kyoten/tokyo/machida/')).toBe(true);
    expect(allowed(robots, 'https://www.try-gakuin.com/support_kyoten/tokyo/machida/?a=1')).toBe(false);
  });

  it('いちばん長く一致したルールを採用し、同じ長さなら Allow を優先する', () => {
    const robots = 'User-agent: *\nDisallow: /school/\nAllow: /school/course/\nDisallow: /same\nAllow: /same';
    expect(allowed(robots, 'https://example.com/school/course/a')).toBe(true);
    expect(allowed(robots, 'https://example.com/school/access/')).toBe(false);
    expect(allowed(robots, 'https://example.com/same')).toBe(true);
  });

  it('前方一致で判定する。末尾の $ はURLの終わり', () => {
    const robots = 'User-agent: *\nDisallow: /admin\nDisallow: /*.pdf$';
    expect(allowed(robots, 'https://example.com/admin/login')).toBe(false);
    expect(allowed(robots, 'https://example.com/administration')).toBe(false);
    expect(allowed(robots, 'https://example.com/guide/a.pdf')).toBe(false);
    expect(allowed(robots, 'https://example.com/guide/a.pdf?download=1')).toBe(true);
    expect(allowed(robots, 'https://example.com/guide/')).toBe(true);
  });

  it('AI学習用クローラーだけを禁止している場合は、自分には「*」のルールを使う', () => {
    const robots = 'User-agent: ClaudeBot\nUser-agent: GPTBot\nDisallow: /\n\nUser-agent: *\nAllow: /\nDisallow: /private/';
    expect(allowed(robots, 'https://example.com/campus/')).toBe(true);
    expect(allowed(robots, 'https://example.com/private/x')).toBe(false);
  });

  it('自分の名前のグループがあれば「*」より優先する（大文字小文字は区別しない）', () => {
    const robots = 'User-agent: *\nDisallow: /\n\nUser-agent: tsushinkuchikomibot\nDisallow: /members/';
    expect(allowed(robots, 'https://example.com/campus/')).toBe(true);
    expect(allowed(robots, 'https://example.com/members/')).toBe(false);
  });

  it('連続した User-agent 行は1つのグループ。途中の Crawl-delay でグループは切れない', () => {
    const robots = 'User-agent: Foo\nUser-agent: *\nCrawl-delay: 5\nDisallow: /tmp/';
    expect(allowed(robots, 'https://example.com/tmp/a')).toBe(false);
    expect(allowed(robots, 'https://example.com/a')).toBe(true);
  });

  it('空の Disallow・コメント・該当グループ無しは制限なし', () => {
    expect(allowed('User-agent: *\nDisallow: # すべて許可', 'https://example.com/a')).toBe(true);
    expect(allowed('User-agent: Googlebot\nDisallow: /', 'https://example.com/a')).toBe(true);
    expect(allowed('', 'https://example.com/a')).toBe(true);
  });

  it('日本語のパスは、そのままでもURLエンコード（大文字・小文字）でも同じに扱う', () => {
    const robots = 'User-agent: *\nDisallow: /コース/';
    expect(allowed(robots, 'https://example.com/%E3%82%B3%E3%83%BC%E3%82%B9/a')).toBe(false);
    expect(allowed(robots, 'https://example.com/%e3%82%b3%e3%83%bc%e3%82%b9/a')).toBe(false);
    expect(allowed(robots, 'https://example.com/コース/a')).toBe(false);
    expect(allowed(robots, 'https://example.com/campus/')).toBe(true);
  });

  it('robots.txt 自体はいつでも取得できる。URLとして読めないものは不可', () => {
    expect(allowed('User-agent: *\nDisallow: /', 'https://example.com/robots.txt')).toBe(true);
    expect(isAllowedByRobots('not a url', [])).toBe(false);
  });
});

describe('loadRobotsPolicy', () => {
  const respond = (status: number, body = '') => async () => new Response(body, { status });

  it('読めたら、その内容で判定する', async () => {
    const policy = await loadRobotsPolicy('https://example.com', respond(200, 'User-agent: *\nDisallow: /x/'));
    expect(policy.status).toBe('ok');
    expect(isAllowedByRobots('https://example.com/x/1', policy.rules)).toBe(false);
    expect(isAllowedByRobots('https://example.com/y', policy.rules)).toBe(true);
  });

  it('404 は robots.txt が無いので制限なし', async () => {
    const policy = await loadRobotsPolicy('https://example.com', respond(404));
    expect(policy.status).toBe('none');
    expect(isAllowedByRobots('https://example.com/a', policy.rules)).toBe(true);
  });

  it.each([401, 403, 429, 500, 503])('%i のときは全ページ取得しない', async (status) => {
    const policy = await loadRobotsPolicy('https://example.com', respond(status));
    expect(policy.status).toBe('blocked');
    expect(isAllowedByRobots('https://example.com/', policy.rules)).toBe(false);
  });

  it('通信エラーのときも全ページ取得しない', async () => {
    const policy = await loadRobotsPolicy('https://example.com', async () => {
      throw new Error('timeout');
    });
    expect(policy.status).toBe('blocked');
    expect(isAllowedByRobots('https://example.com/a', policy.rules)).toBe(false);
  });
});

/** URL → 応答 の表で動く偽の fetch。呼ばれたURLを記録する */
function fakeSite(routes: Record<string, () => Response>) {
  const calls: string[] = [];
  const fetcher = async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    calls.push(url);
    const route = routes[url];
    return route ? route() : new Response('not found', { status: 404 });
  };
  return { calls, fetcher };
}
const html = (body: string) => () => new Response(body, { status: 200, headers: { 'content-type': 'text/html' } });
const text = (body: string) => () => new Response(body, { status: 200 });
const redirect = (location: string) => () => new Response(null, { status: 301, headers: { location } });

describe('createRobotsGuard', () => {
  it('サイトごとに robots.txt を1回だけ読み、禁止のときは理由を返す', async () => {
    const site = fakeSite({ 'https://a.example/robots.txt': text('User-agent: *\nDisallow: /private/') });
    const guard = createRobotsGuard(site.fetcher);
    expect(await guard.check('https://a.example/')).toBeNull();
    expect(await guard.check('https://a.example/course/')).toBeNull();
    expect(await guard.check('https://a.example/private/x')).toContain('robots.txt で取得が禁止されています');
    expect(site.calls.filter((url) => url.endsWith('/robots.txt'))).toEqual(['https://a.example/robots.txt']);
  });

  it('robots.txt の取得を拒否したサイトは、理由とサイト名を返す', async () => {
    const site = fakeSite({ 'https://b.example/robots.txt': () => new Response('', { status: 403 }) });
    const guard = createRobotsGuard(site.fetcher);
    expect(await guard.check('https://b.example/')).toBe('robots.txt の取得を拒否されました（403）: https://b.example');
    expect(await guard.check('not a url')).toContain('URLの形が正しくありません');
  });
});

describe('fetchRespectingRobots', () => {
  it('許可された転送はたどる（相対パスの転送先も解決する）', async () => {
    const site = fakeSite({
      'https://a.example/robots.txt': text('User-agent: *\nDisallow: /private/'),
      'https://a.example/old': redirect('/new'),
      'https://a.example/new': html('<p>ok</p>'),
    });
    const response = await fetchRespectingRobots('https://a.example/old', createRobotsGuard(site.fetcher), site.fetcher);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('<p>ok</p>');
  });

  it('転送先が禁止なら、転送先には取得しに行かずに止める', async () => {
    const site = fakeSite({
      'https://a.example/robots.txt': text('User-agent: *\nDisallow: /private/'),
      'https://a.example/go': redirect('https://a.example/private/page'),
    });
    await expect(
      fetchRespectingRobots('https://a.example/go', createRobotsGuard(site.fetcher), site.fetcher)
    ).rejects.toBeInstanceOf(RobotsBlockedError);
    expect(site.calls).not.toContain('https://a.example/private/page');
  });

  it('別のサイトへの転送は、転送先の robots.txt で判定する', async () => {
    const site = fakeSite({
      'https://a.example/robots.txt': text('User-agent: *\nAllow: /'),
      'https://a.example/': redirect('https://b.example/'),
      'https://b.example/robots.txt': text('User-agent: *\nDisallow: /'),
    });
    await expect(
      fetchRespectingRobots('https://a.example/', createRobotsGuard(site.fetcher), site.fetcher)
    ).rejects.toThrow('robots.txt で取得が禁止されています: https://b.example/');
    expect(site.calls).toEqual(['https://a.example/robots.txt', 'https://a.example/', 'https://b.example/robots.txt']);
  });

  it('最初のURLが禁止なら1回も取得しない。転送が多すぎるときは止める', async () => {
    const blockedSite = fakeSite({ 'https://a.example/robots.txt': text('User-agent: *\nDisallow: /') });
    await expect(
      fetchRespectingRobots('https://a.example/', createRobotsGuard(blockedSite.fetcher), blockedSite.fetcher)
    ).rejects.toBeInstanceOf(RobotsBlockedError);
    expect(blockedSite.calls).toEqual(['https://a.example/robots.txt']);

    const loopSite = fakeSite({ 'https://a.example/loop': redirect('/loop') });
    await expect(
      fetchRespectingRobots('https://a.example/loop', createRobotsGuard(loopSite.fetcher), loopSite.fetcher)
    ).rejects.toThrow('転送が多すぎる');
  });
});

describe('コース一覧・学費の抽出で robots.txt を守る', () => {
  const originalKey = process.env.OPENAI_API_KEY;
  afterEach(() => {
    vi.unstubAllGlobals();
    if (originalKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = originalKey;
  });

  it.each([
    ['コース一覧', () => extractCoursesFromOfficialSite({ schoolName: 'テスト高校', officialUrl: 'https://school.example/' })],
    ['学費', () => extractTuitionFromOfficialSite({ schoolName: 'テスト高校', officialUrl: 'https://school.example/' })],
  ])('%s: 全ページ禁止のサイトはトップページも取得しない', async (_label, run) => {
    const site = fakeSite({ 'https://school.example/robots.txt': text('User-agent: *\nDisallow: /') });
    vi.stubGlobal('fetch', site.fetcher);
    await expect(run()).rejects.toThrow('robots.txt で取得が禁止されています');
    expect(site.calls).toEqual(['https://school.example/robots.txt']);
  });

  it.each([
    ['コース一覧', '/course/', '/private/course/', () => extractCoursesFromOfficialSite({ schoolName: 'テスト高校', officialUrl: 'https://school.example/' })],
    ['学費', '/tuition/', '/private/tuition/', () => extractTuitionFromOfficialSite({ schoolName: 'テスト高校', officialUrl: 'https://school.example/' })],
  ])('%s: トップから辿るリンクも、禁止されたものは取得しない', async (_label, allowedPath, blockedPath, run) => {
    // OpenAI を呼ぶ手前で止める（ページ取得までを確かめる）
    delete process.env.OPENAI_API_KEY;
    const site = fakeSite({
      'https://school.example/robots.txt': text('User-agent: *\nDisallow: /private/'),
      'https://school.example/': html(
        `<a href="${blockedPath}">コース 学費</a><a href="${allowedPath}">コース 学費</a>`
      ),
      [`https://school.example${allowedPath}`]: html('<p>普通科 学費 350,000円</p>'),
    });
    vi.stubGlobal('fetch', site.fetcher);
    await expect(run()).rejects.toThrow('OPENAI_API_KEY');
    expect(site.calls).toContain(`https://school.example${allowedPath}`);
    expect(site.calls).not.toContain(`https://school.example${blockedPath}`);
  });
});
