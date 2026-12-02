import { appPath } from '@/lib/base-path';
import { getPrefecturePath, prefectures } from '@/lib/prefectures';
import { CITY_LANDINGS, getCityLandingPath } from '@/lib/regions/city-landing';
import { normalizeAreaName } from '@/lib/regions/area-normalize';
import { isStandingCampus } from '@/lib/schools/campusLocations';
import type { SchoolCampusLocation } from '@/lib/types/schools';

export type RegionalComparisonLink = { href: string; label: string };

export function buildReviewRegionLinks(prefecture?: string | null, municipality?: string | null): RegionalComparisonLink[] {
  if (!prefecture || !prefectures.includes(prefecture)) return [];
  const city = CITY_LANDINGS.find(c => c.prefecture === prefecture && c.municipality === municipality);
  return [
    ...(city ? [{ href: appPath(getCityLandingPath(city)), label: `${city.municipality}の通信制高校を比較する` }] : []),
    { href: appPath(getPrefecturePath(prefecture)), label: `${prefecture}の通信制高校を比較する` },
  ];
}

/** 本校所在地ではなく、登録済みの常設キャンパス所在地から関連する地域を案内する。 */
export function buildSchoolRegionLinks(locations: SchoolCampusLocation[] | null | undefined): RegionalComparisonLink[] {
  const links = new Map<string, RegionalComparisonLink>();
  for (const location of locations ?? []) {
    if (!isStandingCampus(location)) continue;
    const municipality = normalizeAreaName(location.city)?.municipality;
    for (const link of buildReviewRegionLinks(location.prefecture, municipality)) links.set(link.href, link);
  }
  return [...links.values()];
}
