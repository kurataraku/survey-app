import { normalizeAreaName } from '@/lib/regions/area-normalize';
import { getStandingCampusLocationsInPrefecture } from '@/lib/schools/campusLocations';
import type { SchoolCampusLocation } from '@/lib/types/schools';

/** フォームには市区町村だけを提示し、住所・本校所在地から回答を自動補完しない。 */
export function getCampusCityOptions(locations: SchoolCampusLocation[] | null | undefined, prefecture: string): string[] {
  return [...new Set(getStandingCampusLocationsInPrefecture(locations, prefecture)
    .map(location => normalizeAreaName(location.city)?.city)
    .filter((city): city is string => Boolean(city && /(市|区|町|村)$/.test(city))))]
    .sort((a, b) => a.localeCompare(b, 'ja'));
}
