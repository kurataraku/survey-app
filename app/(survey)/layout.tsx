import type { Metadata } from "next";
import PublicHeader from "@/components/PublicHeader";
import Footer from "@/components/Footer";
import StructuredData from "@/components/StructuredData";
import ConsultationAiFloating from "@/components/ConsultationAiFloating";
import { getAppBaseUrl } from "@/lib/env-check";

const appBaseUrl = getAppBaseUrl();
const googleSiteVerification = process.env.NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION;

export const metadata: Metadata = {
  title: {
    default: "通信制高校リアルレビュー | 口コミ・評判で選ぶ通信制高校",
    template: "%s | 通信制高校リアルレビュー",
  },
  description:
    "通信制高校の口コミ・評判を集めたメディアサイト。実際に通った人のリアルな声で、あなたに本当に合う通信制高校を見つけよう。",
  keywords: [
    "通信制",
    "通信制高校",
    "通信制 口コミ",
    "通信制高校 口コミ",
    "通信制高校 評判",
    "通信制高校 選び方",
  ],
  alternates: {
    canonical: appBaseUrl,
  },
  openGraph: {
    type: "website",
    locale: "ja_JP",
    siteName: "通信制高校リアルレビュー",
    url: appBaseUrl,
    title: "通信制高校リアルレビュー | 口コミ・評判で選ぶ通信制高校",
    description:
      "通信制高校の口コミ・評判を集めたメディアサイト。実際に通った人のリアルな声で、あなたに本当に合う通信制高校を見つけよう。",
    images: [{ url: `${appBaseUrl}/logo-service.png` }],
  },
  twitter: {
    card: "summary_large_image",
    title: "通信制高校リアルレビュー | 口コミ・評判で選ぶ通信制高校",
    description:
      "通信制高校の口コミ・評判を集めたメディアサイト。実際に通った人のリアルな声で、あなたに本当に合う通信制高校を見つけよう。",
  },
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      "max-video-preview": -1,
      "max-image-preview": "large",
      "max-snippet": -1,
    },
  },
  ...(googleSiteVerification
    ? { verification: { google: googleSiteVerification } }
    : {}),
};

const orgId = `${appBaseUrl}/#organization`;
const websiteId = `${appBaseUrl}/#website`;

/**
 * サイト全体の WebSite / Organization。法人名は legalName のみ。
 * 検索結果のサイト名はここではなく、ドメインのトップ（app/company/page.tsx）で決まる。
 */
const siteNameGraphSchema = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "Organization" as const,
      "@id": orgId,
      name: "通信制高校リアルレビュー",
      legalName: "株式会社キャリアエッセンス",
      url: appBaseUrl,
      logo: `${appBaseUrl}/logo-service.png`,
      description: "通信制高校の口コミ・評判を集めたメディアサイト",
    },
    {
      "@type": "WebSite" as const,
      "@id": websiteId,
      name: "通信制高校リアルレビュー",
      url: appBaseUrl,
      inLanguage: "ja",
      publisher: { "@id": orgId },
      potentialAction: {
        "@type": "SearchAction" as const,
        target: {
          "@type": "EntryPoint" as const,
          urlTemplate: `${appBaseUrl}/schools?q={search_term_string}`,
        },
        "query-input": "required name=search_term_string",
      },
    },
  ],
};

export default function SurveyLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <>
      <StructuredData data={siteNameGraphSchema} />
      <PublicHeader />
      <main className="flex-grow">{children}</main>
      <Footer />
      <ConsultationAiFloating />
    </>
  );
}
