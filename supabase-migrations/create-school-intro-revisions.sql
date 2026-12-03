-- 学校紹介文（schools.intro）の変更履歴
-- 学校からメールで修正依頼を受けて運営が反映する運用で、「誰の依頼で・いつ・何を変えたか」を残す。
-- 管理画面の学校保存（PUT /api/admin/schools/[id]）で、intro が変わったときだけ1行入れる。公開側からは読めない。
-- 依存: schools

BEGIN;

CREATE TABLE IF NOT EXISTS public.school_intro_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id uuid NOT NULL REFERENCES public.schools(id) ON DELETE CASCADE,
  before_text text,
  after_text text,
  change_reason text,   -- 例: 学校からの依頼（コース名の誤り）
  requested_by text,    -- 依頼元（学校名・担当部署・メール件名など。手入力）
  ai_review jsonb,      -- 保存前に実行したAI校閲の結果（lib/editorial/ai-review.ts）
  changed_by uuid,      -- 保存した運営管理者（auth.users.id）。エージェント経由は null
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_school_intro_revisions_school ON public.school_intro_revisions (school_id, created_at DESC);

ALTER TABLE public.school_intro_revisions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.school_intro_revisions FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.school_intro_revisions TO service_role;

COMMENT ON TABLE public.school_intro_revisions IS '学校紹介文の変更履歴（管理画面からの保存で intro が変わったときに記録）';

COMMIT;
