import { MetadataRoute } from 'next';
import { getAppBaseUrl } from '@/lib/env-check';
import { BASE_PATH } from '@/lib/base-path';

export default function robots(): MetadataRoute.Robots {
  const appBaseUrl = getAppBaseUrl().replace(/\/$/, '');

  return {
    rules: [
      {
        userAgent: '*',
        allow: '/',
        disallow: [
          `${BASE_PATH}/admin/`,
          `${BASE_PATH}/api/`,
          `${BASE_PATH}/export`,
          `${BASE_PATH}/survey`, // フォームページはインデックス不要
          // 通常の ?page=2 以降は、過去の口コミを発見する経路としてクロールを許可する。
          // 絞り込みはページ側の noindex で制御し、その指定を取得できるようにする。
          `${BASE_PATH}/schools?`,
          `${BASE_PATH}/contact?`,
          `${BASE_PATH}/simulator?`,
        ],
      },
    ],
    sitemap: `${appBaseUrl}/sitemap.xml`,
  };
}
