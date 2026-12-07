import { describe, expect, it } from 'vitest';
import { campusAreaAnchorId } from '@/lib/campus-courses/view';

describe('campusAreaAnchorId', () => {
  it('都道府県スラッグで県見出しの id を作る', () => {
    expect(campusAreaAnchorId('北海道')).toBe('campus-area-hokkaido');
    expect(campusAreaAnchorId('千葉県')).toBe('campus-area-chiba');
    expect(campusAreaAnchorId('東京都')).toBe('campus-area-tokyo');
    expect(campusAreaAnchorId('沖縄県')).toBe('campus-area-okinawa');
  });

  it('個別キャンパスの #campus-<key> とは別の接頭辞にする', () => {
    expect(campusAreaAnchorId('東京都').startsWith('campus-area-')).toBe(true);
  });
});
