'use client';

import { useEffect } from 'react';

const SCRIPT_ID = 'affitown-lp-track';

/**
 * アフィタウン LP タグ。/survey の body 内に置く。
 * 公式スニペットは head に append するが、案内どおりページ body 側から起動する。
 */
export default function AffiTownLpTag() {
  useEffect(() => {
    const uqid = process.env.NEXT_PUBLIC_AFFITOWN_UQID?.trim();
    const gid = process.env.NEXT_PUBLIC_AFFITOWN_GID?.trim();
    if (!uqid || !gid) return;
    if (document.getElementById(SCRIPT_ID)) return;

    const a = document.createElement('script');
    a.id = SCRIPT_ID;
    a.dataset.uqid = uqid;
    a.dataset.gid = gid;
    a.src = '//ac.affitown.jp/fpc/track.min.js';
    a.async = true;
    document.body.appendChild(a);
  }, []);

  return null;
}
