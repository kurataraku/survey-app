import { describe, expect, it } from 'vitest';
import { sortPrefecturesNorthToSouth } from '@/lib/prefectures';

describe('sortPrefecturesNorthToSouth', () => {
  it('北海道・千葉県・東京都・沖縄県を北から南に並べる', () => {
    expect(
      sortPrefecturesNorthToSouth(['沖縄県', '千葉県', '北海道', '東京都'])
    ).toEqual(['北海道', '千葉県', '東京都', '沖縄県']);
  });

  it('マスタに無い県名は末尾に、渡した順のまま残す', () => {
    const names = ['海外', '東京都', '不明地域', '北海道'];
    expect(sortPrefecturesNorthToSouth(names)).toEqual([
      '北海道',
      '東京都',
      '海外',
      '不明地域',
    ]);
    expect(names).toEqual(['海外', '東京都', '不明地域', '北海道']);
  });
});
