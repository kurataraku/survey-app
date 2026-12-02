import fs from 'node:fs/promises';
import { CITY_LANDINGS } from '../lib/regions/city-landing';
import { normalizeAreaName } from '../lib/regions/area-normalize';
import { prefectures } from '../lib/prefectures';
import { getStandingCampusLocationsInPrefecture, normalizeCampusLocations } from '../lib/schools/campusLocations';
import { selectRegionalSchoolReviews, type RegionalReviewExcerptSource } from '../lib/schools/regionalReviewExcerpts';
import { buildRegionalReviewThemes, suggestRegionalReviewSelections, type RegionalReviewSelection } from '../lib/schools/regionalReviewThemes';

type Snapshot = {
  schools: Array<{
    id: string;
    name: string;
    slug: string | null;
    prefecture: string | null;
    prefectures: string[] | null;
    campus_locations: unknown;
  }>;
  reviews: Array<Omit<RegionalReviewExcerptSource, 'answers'> & {
    prefecture: string | null;
    city: string | null;
    attendance: string | null;
    enrollment: string | null;
  }>;
};

async function main() {
  const [snapshotPath, outputPath] = process.argv.slice(2);
  if (!snapshotPath || !outputPath) {
    throw new Error('使い方: tsx scripts/propose-regional-review-selections.ts <公開口コミスナップショット.json> <出力.json>');
  }
  const snapshot: Snapshot = JSON.parse(await fs.readFile(snapshotPath, 'utf8'));
  const sources = snapshot.reviews.map(({ prefecture, city, attendance, enrollment, ...review }) => ({
    ...review,
    answers: { campus_prefecture: prefecture, campus_city: city, attendance_frequency: attendance, enrollment_type: enrollment },
  }));
  const schools = snapshot.schools.map((school) => ({
    ...school,
    campusLocations: normalizeCampusLocations(school.campus_locations),
  }));
  const regions = [
    ...prefectures.map((prefecture) => ({ prefecture, municipality: undefined })),
    ...CITY_LANDINGS.map(({ prefecture, municipality }) => ({ prefecture, municipality })),
  ];
  const picks: Record<string, RegionalReviewSelection[]> = {};
  const representativePicks: Record<string, string[]> = {};
  const coverage = [];
  const examples = [];
  for (const { prefecture, municipality } of regions) {
    const regionalSchools = schools.filter((school) => {
      const campuses = getStandingCampusLocationsInPrefecture(school.campusLocations, prefecture);
      return municipality
        ? campuses.some((campus) => normalizeAreaName(campus.city)?.municipality === municipality)
        : campuses.length > 0 || school.prefecture === prefecture || school.prefectures?.includes(prefecture);
    }).map((school) => ({ ...school, localReviewCount: 0 }));
    const representatives = selectRegionalSchoolReviews({ schools: regionalSchools, reviews: sources, prefecture, municipality });
    const input = { schools: regionalSchools, sources, prefecture, municipality, representatives };
    const selected = suggestRegionalReviewSelections(input);
    const region = [prefecture, municipality].filter(Boolean).join('/');
    if (selected.length) picks[region] = selected;
    if (representatives.size) representativePicks[region] = [...representatives.values()].map(({ id }) => id).sort();
    coverage.push({ region, schools: regionalSchools.length, list: representatives.size, listInPrefecture: [...representatives.values()].filter((r) => r.campusPrefecture === prefecture).length, themes: selected.length });
    if (region === '神奈川県' || region === '神奈川県/横浜市') {
      examples.push({ region, themes: buildRegionalReviewThemes(input, selected).map((theme) => ({
        label: theme.label,
        reviews: theme.reviews.map(({ review, text }) => ({ id: review.id, school: review.schoolName, prefecture: review.campusPrefecture, city: review.campusArea?.city ?? null, attendance: review.attendance, text })),
      })) });
    }
  }
  await fs.writeFile(outputPath, JSON.stringify({ picks, representativePicks, coverage, examples }, null, 2) + '\n');
  console.log(JSON.stringify({
    pages: coverage.length,
    pagesWithExamples: Object.keys(picks).length,
    picks: Object.values(picks).reduce((total, page) => total + page.length, 0),
    examples: coverage.filter(({ region }) => examples.some((example) => example.region === region)),
  }));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
