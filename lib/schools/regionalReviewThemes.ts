import { createHash } from 'node:crypto';
import selections from './regionalReviewSelections.json';
import schoolSelections from './regionalSchoolReviewSelections.json';
import {
  getRegionalReviewExcerpt,
  type ExcerptSourceSchool,
  type RegionalReviewExcerpt,
  type RegionalReviewExcerptSource,
} from './regionalReviewExcerpts';

const THEMES = [
  { key: 'attendance', label: '通い始めとペース調整', pattern: /登校日数|通学頻度|週[０-９0-9一二三四五]|週に[０-９0-9一二三四五]|通学日|毎日.{0,5}(?:登校|通学)|(?:通い|登校し)始め|ペース.{0,12}(?:登校|通学)|(?:オンライン|自宅).{0,8}切り替|コース.{0,5}(?:変更|移っ)|月に.{0,5}(?:登校|通学)/g },
  { key: 'absence', label: '休んだ日や不調時の対応', pattern: /(?:欠席|休ん|行けな|通えな|登校できな|体調|不調).{0,44}(?:連絡|電話|メール|録画|オンデマンド|見守|対応|配慮|振替|振り替え|補講|個室|面談|フォロー|自宅|オンライン|相談)|(?:録画|オンデマンド|見守|配慮|振替).{0,26}(?:欠席|休|体調)/g },
  { key: 'home', label: '自宅学習と課題の進め方', pattern: /(?:レポート|課題|提出|締[め切]|〆切|自習|進捗|自己管理).{0,26}(?:質問|サポート|教え|先生|指導|管理|計画|相談|手伝|難し|大変|締切|期限|自分|遅れ)|(?:自宅|オンライン).{0,21}(?:学習|レポート|課題|進捗|先生)|(?:先生|担任).{0,24}(?:レポート|課題)|自分で学習計画|授業時間外.{0,21}(?:連絡|やり取り)/g },
  { key: 'relationships', label: '教室での過ごし方と人間関係', pattern: /(?:少人数|個室|別室|保健室|教室|人間関係|友達|友人|周囲|集団|距離感).{0,28}(?:過ご|落ち着|緊張|話|関わ|関わり|居心地|苦手|負担|安心|見守|声|選べ|配慮|出来|でき)|(?:話しかけ|声をかけ|個室対応|少人数制)/g },
] as const;

export type RegionalReviewThemeKey = typeof THEMES[number]['key'];
export type RegionalReviewSelection = { id: string; theme: RegionalReviewThemeKey; excerptKey: string };
export type RegionalReviewTheme = {
  key: RegionalReviewThemeKey;
  label: string;
  reviews: Array<{ review: RegionalReviewExcerpt; text: string }>;
};

function reviewSentences(source: RegionalReviewExcerptSource): string[] {
  return [source.good_comment, source.bad_comment].flatMap((comment) =>
    (comment ?? '').split(/(?<=[。！？])\s*|(?:\r?\n)+/u).map((sentence) => sentence.replace(/\s+/g, ' ').trim())
  );
}

function excerptKey(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 24);
}

function themeSnippet(source: RegionalReviewExcerptSource, theme: typeof THEMES[number]) {
  let best: { score: number; text: string } | null = null;
  for (const sentence of reviewSentences(source)) {
    if (sentence.length < 18 || sentence.length > 210 || /発達障害|自傷|病名|診断を/.test(sentence)) continue;
    const matches = [...sentence.matchAll(theme.pattern)];
    if (!matches.length) continue;
    const score = Math.min(matches.length, 3) * 12 + Math.min(sentence.length, 110) / 10;
    if (!best || score > best.score) best = { text: sentence, score };
  }
  return best;
}

type ThemeInput = {
  schools: ExcerptSourceSchool[];
  sources: RegionalReviewExcerptSource[];
  prefecture: string;
  municipality?: string;
  representatives: Map<string, RegionalReviewExcerpt>;
};

function regionalSelectionKey(prefecture: string, municipality?: string): string {
  return municipality ? `${prefecture}/${municipality}` : prefecture;
}

export function getRegionalSchoolReviewSelections(prefecture: string, municipality?: string): string[] {
  return (schoolSelections as Record<string, string[]>)[regionalSelectionKey(prefecture, municipality)] ?? [];
}

function localThemeSources(input: ThemeInput) {
  const schools = new Map(input.schools.map((school) => [school.id, school]));
  const used = new Set([...input.representatives.values()].map((review) => review.id));
  return input.sources.flatMap((source) => {
    const school = schools.get(source.school_id);
    if (!school || used.has(source.id)) return [];
    const review = getRegionalReviewExcerpt(source, school, input.municipality);
    return review?.campusPrefecture === input.prefecture ? [{ review, source }] : [];
  });
}

/** AIによる初回選定と見直しで使う、根拠のある抜粋候補。公開表示は採用IDを使う。 */
export function suggestRegionalReviewSelections(input: ThemeInput): RegionalReviewSelection[] {
  const candidates = localThemeSources(input);
  const usedIds = new Set<string>();
  const schoolCounts = new Map<string, number>();
  const selected: RegionalReviewSelection[] = [];
  for (const theme of THEMES) {
    const ranked = candidates.flatMap(({ source, review }) => {
      const snippet = themeSnippet(source, theme);
      return snippet ? [{ review, excerptKey: excerptKey(snippet.text), score: snippet.score + (review.isCityCampus ? 10 : 0) }] : [];
    }).sort((a, b) => b.score - a.score || a.review.id.localeCompare(b.review.id));
    const attendance = new Set<string>();
    const themeSchools = new Set<string>();
    let count = 0;
    while (count < 6) {
      const next = ranked
        .filter(({ review }) => !usedIds.has(review.id) && (schoolCounts.get(review.schoolId) ?? 0) < 5)
        .map(({ review, excerptKey, score }) => ({
          review, excerptKey,
          score: score + (themeSchools.has(review.schoolId) ? 0 : 9) +
            (review.attendance && !attendance.has(review.attendance) ? 5 : 0) -
            (schoolCounts.get(review.schoolId) ?? 0) * 3,
        }))
        .sort((a, b) => b.score - a.score)[0];
      if (!next) break;
      const { review } = next;
      selected.push({ id: review.id, theme: theme.key, excerptKey: next.excerptKey });
      usedIds.add(review.id);
      themeSchools.add(review.schoolId);
      if (review.attendance) attendance.add(review.attendance);
      schoolCounts.set(review.schoolId, (schoolCounts.get(review.schoolId) ?? 0) + 1);
      count += 1;
    }
  }
  return selected;
}

export function buildRegionalReviewThemes(
  input: ThemeInput,
  picks: RegionalReviewSelection[] = (selections as Record<string, RegionalReviewSelection[]>)[
    regionalSelectionKey(input.prefecture, input.municipality)
  ] ?? []
): RegionalReviewTheme[] {
  const byId = new Map(localThemeSources(input).map((entry) => [entry.review.id, entry]));
  const used = new Set<string>();
  return THEMES.flatMap((theme) => {
    const reviews = picks.flatMap((pick) => {
      if (pick.theme !== theme.key || used.has(pick.id)) return [];
      const entry = byId.get(pick.id);
      if (!entry) return [];
      const text = reviewSentences(entry.source).find((sentence) => excerptKey(sentence) === pick.excerptKey);
      if (!text) return [];
      used.add(pick.id);
      return [{ review: entry.review, text }];
    });
    return reviews.length ? [{ key: theme.key, label: theme.label, reviews }] : [];
  });
}
