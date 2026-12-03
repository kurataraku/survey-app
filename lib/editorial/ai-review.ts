// 公開ページに載せる文章のAI校閲（一次チェック）。運営が最終判断する前の助言として使い、保存や公開は止めない。
// 使う場面: 学校紹介文（schools.intro）の修正、キャンパス別コースの提出・運営入力。
// 口コミのAI審査（app/api/admin/reviews/[id]/moderate）と同じく、OpenAI の JSON 出力で受けて形を検証する。

import OpenAI from 'openai';
import { fetchOfficialPageExcerpt } from '@/lib/moderation/official-page';
import type { EditorialFinding, EditorialReview } from '@/lib/campus-courses/model';

export type EditorialReviewKind = 'intro' | 'campus_courses';

const SYSTEM_PROMPT = `あなたは通信制高校の口コミメディア「通信制高校リアルレビュー」の校閲担当です。
第三者メディアとして公開する文章を読み、公開前に直すべき点を指摘してください。

確認する観点:
1. 誇大・最上級表現（「日本一」「必ず」「100%」「業界唯一」など、根拠のない断定）
2. 進学・就職実績や合格の保証と読める断定
3. 他校との優劣比較・他校をおとしめる表現
4. 外部サイト・電話番号・LINEなどへの誘導、キャンペーンの告知
5. 第三者の権利侵害、個人が特定できる記述（教職員・生徒の実名など）
6. 客観性を欠く広告文調（「ぜひお越しください」「あなたの夢を叶える」など、学校の広報文そのもの）
7. 学校公式サイトの抜粋が与えられた場合、それと食い違う事実（コース名・通学頻度・学費・所在地・年度）
8. コース情報の場合: コース名の表記ゆれ、通学頻度の書き方が曖昧で読者が誤解しうる点

出力は次のJSONのみ:
{"risk":"high|medium|low","findings":[{"severity":"high|medium|low","quote":"該当箇所の引用（原文のまま30字以内）","reason":"問題の理由","suggestion":"直し方の提案"}]}
問題がなければ {"risk":"low","findings":[]} を返してください。指摘は最大8件。推測で事実誤りと断定せず、公式サイトの抜粋に根拠がある場合だけ事実の食い違いを指摘してください。`;

function buildUserPrompt(kind: EditorialReviewKind, schoolName: string, body: string, official: string | null) {
  return [
    `学校名: ${schoolName}`,
    `種類: ${kind === 'intro' ? '学校紹介文（運営が書く第三者の紹介文）' : 'キャンパス別の開講コース（学校または運営が入力）'}`,
    '',
    '--- 校閲する文章 ---',
    body,
    '--- ここまで ---',
    '',
    official ? `--- 学校公式サイトの抜粋（参考） ---\n${official}\n--- ここまで ---` : '（学校公式サイトの抜粋はありません）',
  ].join('\n');
}

const SEVERITIES = new Set(['high', 'medium', 'low']);

function parse(raw: unknown): Pick<EditorialReview, 'risk' | 'findings'> | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const risk = typeof record.risk === 'string' && SEVERITIES.has(record.risk) ? (record.risk as EditorialReview['risk']) : null;
  if (!risk || !Array.isArray(record.findings)) return null;
  const findings: EditorialFinding[] = record.findings
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
    .map((item) => ({
      severity: (typeof item.severity === 'string' && SEVERITIES.has(item.severity) ? item.severity : 'medium') as EditorialFinding['severity'],
      quote: String(item.quote ?? '').slice(0, 120),
      reason: String(item.reason ?? '').slice(0, 400),
      suggestion: String(item.suggestion ?? '').slice(0, 400),
    }))
    .filter((item) => item.reason)
    .slice(0, 8);
  return { risk, findings };
}

/**
 * 文章をAIで校閲する。APIキー未設定・通信失敗・不正な出力のときは failed: true を返す（例外は投げない）。
 */
export async function reviewEditorialText(input: {
  kind: EditorialReviewKind;
  schoolName: string;
  body: string;
  officialUrl?: string | null;
}): Promise<EditorialReview> {
  const model = process.env.OPENAI_MODEL ?? 'gpt-4.1';
  const checkedAt = new Date().toISOString();
  const failed: EditorialReview = { risk: 'unknown', findings: [], model, failed: true, checked_at: checkedAt };
  if (!process.env.OPENAI_API_KEY || !input.body.trim()) return failed;

  const official = input.officialUrl ? await fetchOfficialPageExcerpt(input.officialUrl).catch(() => null) : null;
  const officialText = official?.status === 'fetched' && official.text ? official.text : null;
  try {
    const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
    const completion = await openai.chat.completions.create({
      model,
      temperature: 0,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: buildUserPrompt(input.kind, input.schoolName, input.body.slice(0, 6000), officialText) },
      ],
    });
    const parsed = parse(JSON.parse(completion.choices[0]?.message?.content ?? ''));
    if (!parsed) return failed;
    return { ...parsed, model, failed: false, checked_at: checkedAt };
  } catch (error) {
    console.error('[editorial-review] AI校閲エラー:', error);
    return failed;
  }
}

/** キャンパス別コースを校閲用の文章にする */
export function campusCoursesToText(
  campus: string,
  courses: Array<{ name: string; attendance?: string | null; note?: string | null }>,
  publicNote: string | null
): string {
  return [
    `キャンパス: ${campus}`,
    ...courses.map((course) => `・${course.name}${course.attendance ? `（${course.attendance}）` : ''}${course.note ? ` ${course.note}` : ''}`),
    publicNote ? `注記: ${publicNote}` : '',
  ].filter(Boolean).join('\n');
}
