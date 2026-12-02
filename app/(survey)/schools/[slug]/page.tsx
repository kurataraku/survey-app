import { notFound, permanentRedirect } from 'next/navigation';
import Link from 'next/link';
import { getSchoolWithStats } from '@/lib/schools/getSchoolWithStats';
import { getSchoolSlugs } from '@/lib/schools/getSchoolSlugs';
import SchoolDetailClient from '@/components/SchoolDetailClient';
import { getPublicPartnership } from '@/lib/partnerships/server';
import SchoolFeaturedReviewsServer from '@/components/SchoolFeaturedReviewsServer';
import type { Metadata } from 'next';
import { getAppBaseUrl } from '@/lib/env-check';
import { appPath } from '@/lib/base-path';
import StructuredData from '@/components/StructuredData';
import SchoolPageBreadcrumbs from '@/components/SchoolPageBreadcrumbs';
import SchoolEducationalOrganizationJsonLd from '@/components/SchoolEducationalOrganizationJsonLd';
import SchoolRelatedArticlesServer from '@/components/SchoolRelatedArticlesServer';
import SchoolRelatedSchoolsServer from '@/components/SchoolRelatedSchoolsServer';
import { FAQ_OLD_TO_NEW, FAQ_DISPLAY_ORDER } from '@/lib/seo-sections';
import { parseAiSummarySections } from '@/lib/schools/parseAiSummarySections';
import { buildTuitionAttendStatsHint } from '@/lib/schools/school-decision-hints';
import { MIN_REVIEW_COUNT_FOR_TUITION_COMMUTE_TREND } from '@/lib/schools/review-display-thresholds';
import SchoolDetailViewTracker from '@/components/SchoolDetailViewTracker';
import { getDecliningSchoolMetaOverride } from '@/lib/schools/declining-school-meta';
import { getGscPrioritySchoolMetaOverride } from '@/lib/seo/gsc-priority-school-meta';
import { normalizeSchoolMetaDescription } from '@/lib/schools/normalizeSchoolMetaDescription';
import { normalizeSchoolMetaTitle } from '@/lib/schools/normalizeSchoolMetaTitle';
import { isThinSchoolPage } from '@/lib/seo/thin-school-page';
import { resolveLegacySchoolSlug } from '@/lib/schools/resolveLegacySchoolSlug';
import RegionalComparisonLinks from '@/components/RegionalComparisonLinks';
import { buildSchoolRegionLinks } from '@/lib/regions/regional-links';

// ISR: 60秒ごとに再検証（LCP改善のためキャッシュを活用）
export const revalidate = 60;

/** ビルド時に学校個別ページを静的生成し、初期HTMLに本文を含める */
export async function generateStaticParams() {
  const slugs = await getSchoolSlugs();
  return slugs;
}

interface PageProps {
  params: Promise<{ slug: string }> | { slug: string };
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const resolvedParams = params instanceof Promise ? await params : params;
  const encodedSlug = resolvedParams.slug;
  let decodedSlug = encodedSlug;
  if (encodedSlug.includes('%')) {
    try {
      decodedSlug = decodeURIComponent(encodedSlug);
    } catch (e) {
      // デコードに失敗した場合はそのまま使用
    }
  }

  const school = await getSchoolWithStats(decodedSlug);

  if (!school) {
    const resolvedLegacy = await resolveLegacySchoolSlug(decodedSlug);
    if (resolvedLegacy) {
      permanentRedirect(appPath(`/schools/${encodeURIComponent(resolvedLegacy.slug)}`));
    }

    return {
      title: '学校が見つかりません',
    };
  }

  const decliningMeta = getDecliningSchoolMetaOverride(decodedSlug);
  const gscMeta = getGscPrioritySchoolMetaOverride(decodedSlug);
  const metaOverride = decliningMeta ?? gscMeta;
  const title =
    metaOverride?.title ??
    normalizeSchoolMetaTitle(school.name, school.ai_summary?.meta_title, school.review_count);
  const description =
    metaOverride?.description ??
    normalizeSchoolMetaDescription(
      school.name,
      school.ai_summary?.meta_description,
      school.review_count
    );

  const keywords = [
    `${school.name} 口コミ`,
    `${school.name} 評判`,
    `${school.name} 学費`,
    `${school.name} スクーリング`,
    '通信制高校 口コミ',
    '通信制 口コミ',
  ];

  const appBaseUrl = getAppBaseUrl();
  const pathname = `/schools/${resolvedParams.slug}`;
  const canonical = `${appBaseUrl}${pathname}`;

  const isThin = isThinSchoolPage({
    reviewCount: school.review_count,
    intro: school.intro,
    hasPublishedAiContent: Boolean(
      school.ai_summary || school.seo_sections || school.faq_items || school.review_tendency
    ),
    hasTuitionEstimate: Boolean(school.tuition_estimate),
    hasCourseListing: Boolean(school.course_listing),
  });

  return {
    title,
    description,
    keywords,
    alternates: { canonical },
    ...(isThin ? { robots: { index: false, follow: true } } : {}),
    openGraph: {
      title,
      description,
      type: 'website',
      url: canonical,
    },
    twitter: {
      card: 'summary',
      title,
      description,
    },
  };
}

export default async function SchoolDetailPage({ params }: PageProps) {
  const resolvedParams = params instanceof Promise ? await params : params;
  const encodedSlug = resolvedParams.slug;
  let decodedSlug = encodedSlug;
  if (encodedSlug.includes('%')) {
    try {
      decodedSlug = decodeURIComponent(encodedSlug);
    } catch (e) {
      // デコードに失敗した場合はそのまま使用
    }
  }

  const school = await getSchoolWithStats(decodedSlug);

  if (!school) {
    const resolvedLegacy = await resolveLegacySchoolSlug(decodedSlug);
    if (resolvedLegacy) {
      permanentRedirect(appPath(`/schools/${encodeURIComponent(resolvedLegacy.slug)}`));
    }

    notFound();
  }

  const faqForSchema =
    school.faq_items && school.faq_items.length > 0
      ? [...school.faq_items]
          .map((item) => ({
            ...item,
            displayQuestion: FAQ_OLD_TO_NEW[item.question] ?? item.question,
          }))
          .sort((a, b) => {
            const ia = FAQ_DISPLAY_ORDER.indexOf(a.displayQuestion);
            const ib = FAQ_DISPLAY_ORDER.indexOf(b.displayQuestion);
            return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
          })
      : [];
  const faqSchema =
    faqForSchema.length > 0
      ? {
          '@context': 'https://schema.org' as const,
          '@type': 'FAQPage' as const,
          mainEntity: faqForSchema.map((item) => ({
            '@type': 'Question' as const,
            name: item.displayQuestion,
            acceptedAnswer: {
              '@type': 'Answer' as const,
              text: item.answer,
            },
          })),
        }
      : null;

  const parsedAiSummary = parseAiSummarySections(school.ai_summary?.summary_text);
  const partnership = await getPublicPartnership(school.id);
  const tuitionAttendStatsHint =
    school.review_count >= MIN_REVIEW_COUNT_FOR_TUITION_COMMUTE_TREND
      ? buildTuitionAttendStatsHint(school)
      : null;

  return (
    <div className="min-h-screen bg-blue-50/30 py-8">
      <SchoolDetailViewTracker
        schoolSlug={school.slug ?? decodedSlug}
        schoolName={school.name}
        prefecture={school.prefecture}
        reviewCount={school.review_count}
      />
      {faqSchema && <StructuredData data={faqSchema} />}
      <SchoolEducationalOrganizationJsonLd school={school} encodedSlug={encodedSlug} />
      <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8">
        <SchoolPageBreadcrumbs
          schoolName={school.name}
          encodedSlug={encodedSlug}
          variant="hub"
          listingPrefecture={school.prefecture}
        />
        <div className="mb-4">
          <Link
            href={appPath('/schools')}
            className="text-sm text-blue-600 hover:text-blue-700 inline-flex items-center gap-1"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M15 19l-7-7 7-7"
              />
            </svg>
            学校一覧に戻る
          </Link>
        </div>

        <SchoolDetailClient
          school={school}
          partnership={partnership}
          encodedSlug={encodedSlug}
          parsedAiSummary={parsedAiSummary}
          tuitionAttendStatsHint={tuitionAttendStatsHint}
          relatedSchools={
            <SchoolRelatedSchoolsServer
              schoolId={school.id}
              schoolName={school.name}
              prefecture={school.prefecture}
              prefectures={school.prefectures}
            />
          }
        >
          {/* 注目の口コミ（良い点・悪い点）— Server Component でSSR保証 */}
          {school.latest_reviews && school.latest_reviews.length > 0 && (
            <SchoolFeaturedReviewsServer latestReviews={school.latest_reviews} />
          )}
        </SchoolDetailClient>

        <RegionalComparisonLinks
          links={buildSchoolRegionLinks(school.campus_locations)}
          heading="キャンパスのある地域で、ほかの学校も比較する"
          description="登録されているキャンパスの所在地から、同じ地域で通える学校や口コミを探せます。"
        />

        <SchoolRelatedArticlesServer schoolId={school.id} />
      </div>
    </div>
  );
}
