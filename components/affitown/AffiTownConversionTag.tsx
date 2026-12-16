'use client';

import { useEffect, useRef } from 'react';

declare global {
  interface Window {
    fpcAction?: new (scriptId: string) => {
      groupAction: (
        gid: string,
        af: string,
        uid: Record<string, string>,
        pid: string,
        amount: string,
        uqid: string
      ) => void;
    };
  }
}

type Props = {
  /** survey_responses.id（アフィタウン成果の uid1） */
  uid: string;
};

/**
 * アフィタウン成果タグ。サンクス（投稿完了）表示時に1回だけ発火する。
 */
export default function AffiTownConversionTag({ uid }: Props) {
  const firedRef = useRef(false);

  useEffect(() => {
    if (firedRef.current || !uid) return;

    const uqid = process.env.NEXT_PUBLIC_AFFITOWN_UQID?.trim();
    const gid = process.env.NEXT_PUBLIC_AFFITOWN_GID?.trim();
    if (!uqid || !gid) return;

    firedRef.current = true;

    const uidPayload = {
      uid1: uid,
      uid2: '',
      uid3: '',
      uid4: '',
      uid5: '',
    };
    const af = '';
    const pid = '';
    const amount = '';

    const a = document.createElement('script');
    a.src = '//ac.affitown.jp/ac/action_js.php';
    a.id = `afadaction-${Date.now()}`;
    a.async = true;
    a.addEventListener('load', () => {
      try {
        if (typeof window.fpcAction === 'function') {
          new window.fpcAction(a.id).groupAction(gid, af, uidPayload, pid, amount, uqid);
        }
      } catch (e) {
        console.error('[affitown] conversion tag failed:', e);
      }
    });
    document.body.appendChild(a);
  }, [uid]);

  return null;
}
