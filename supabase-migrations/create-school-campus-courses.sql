-- キャンパス別の開講コース（学校詳細ページ「キャンパス別の開講コース」）
-- 前提: create-school-partnerships.sql / add-operator-proxy-content.sql を適用済みであること。
--       適用後に scripts/backfill-campus-keys.ts で schools.campus_locations の各キャンパスに key を振ること。
--
-- ・1行 = 1キャンパス分の原稿。schools.campus_locations[].key と campus_key で紐づく
-- ・学校が出した原稿は pending → 運営が承認して published（事前承認）
-- ・運営が入れた原稿はそのまま published（学校が入力しない場合の代行）
-- ・学校の「内容に相違ありません」は、公開中の原稿を写して school_confirmed_at を今にした新しい版を作る
--   （版ごとにIDが変わるので、年次の再確認メールは版ごとに1回だけ送られる）
-- ・公開側に出すのは published のみ。原文抜粋・内部メモ・AI校閲結果は公開側の select に含めない

BEGIN;

CREATE TABLE IF NOT EXISTS public.school_campus_courses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id uuid NOT NULL REFERENCES public.schools(id) ON DELETE CASCADE,
  campus_key text NOT NULL CHECK (campus_key ~ '^[a-z0-9][a-z0-9-]{2,59}$'),

  -- [{ name, attendance, note }]（name: コース名 / attendance: 通学頻度・学び方 / note: 備考）
  courses jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(courses) = 'array' AND jsonb_array_length(courses) <= 30),
  public_note text CHECK (public_note IS NULL OR char_length(public_note) <= 300),

  -- 内部管理（公開側には出さない）
  source_urls jsonb NOT NULL DEFAULT '[]'::jsonb,
  source_excerpt text,
  internal_memo text,
  verified_at date,               -- 運営が学校公式サイトと照合した日
  school_confirmed_at timestamptz, -- 学校が内容を確認した日時（学校の提出・「相違なし」）

  origin text NOT NULL CHECK (origin IN ('school', 'operator', 'ai')),
  status text NOT NULL CHECK (status IN ('pending', 'published', 'rejected', 'superseded', 'withdrawn')),
  submitted_scope text NOT NULL CHECK (submitted_scope IN ('school', 'operator')),
  submitted_by uuid NOT NULL,     -- 学校なら school_partner_members.user_id、運営なら auth.users.id（FKは張らない）
  ai_review jsonb,
  reviewed_at timestamptz,
  reviewed_by uuid,
  reject_reason text,

  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),

  CHECK (status <> 'rejected' OR nullif(btrim(reject_reason), '') IS NOT NULL)
);

-- 公開中は1キャンパス1件、学校の確認待ちも1キャンパス1件
CREATE UNIQUE INDEX IF NOT EXISTS uniq_school_campus_courses_published
  ON public.school_campus_courses (school_id, campus_key) WHERE status = 'published';
CREATE UNIQUE INDEX IF NOT EXISTS uniq_school_campus_courses_pending
  ON public.school_campus_courses (school_id, campus_key) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_school_campus_courses_school ON public.school_campus_courses (school_id);
CREATE INDEX IF NOT EXISTS idx_school_campus_courses_pending ON public.school_campus_courses (created_at) WHERE status = 'pending';

DROP TRIGGER IF EXISTS update_school_campus_courses_updated_at ON public.school_campus_courses;
CREATE TRIGGER update_school_campus_courses_updated_at
  BEFORE UPDATE ON public.school_campus_courses
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- 読み書きはすべてサーバー（service role）経由。公開ページもサーバー側で published だけを取得する
ALTER TABLE public.school_campus_courses ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.school_campus_courses FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.school_campus_courses TO service_role;

-- 学校への通知の種類を足す（承認・差し戻し・年1回の再確認のお願い）
ALTER TABLE public.school_partner_notifications DROP CONSTRAINT IF EXISTS school_partner_notifications_event_kind_check;
ALTER TABLE public.school_partner_notifications ADD CONSTRAINT school_partner_notifications_event_kind_check
  CHECK (event_kind IN ('request_shared', 'content_stopped', 'campus_courses_reviewed', 'campus_courses_reverify'));

-- 学校の提出（確認待ちにする）。同じキャンパスの確認待ちがあれば置き換える
CREATE OR REPLACE FUNCTION public.submit_school_campus_courses(
  p_member_id uuid, p_campus_key text, p_courses jsonb, p_public_note text, p_source_urls jsonb, p_ai_review jsonb
) RETURNS uuid LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_school_id uuid;
  v_id uuid;
BEGIN
  SELECT m.school_id INTO v_school_id
  FROM public.school_partner_members m JOIN public.schools s ON s.id = m.school_id
  WHERE m.user_id = p_member_id AND m.active AND s.status = 'active'
  FOR SHARE OF m, s;
  IF NOT FOUND THEN RAISE EXCEPTION 'campus_courses_unavailable'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.schools s, jsonb_array_elements(coalesce(s.campus_locations, '[]'::jsonb)) AS c(value)
    WHERE s.id = v_school_id AND c.value->>'key' = p_campus_key
  ) THEN RAISE EXCEPTION 'campus_not_found'; END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('campus-courses:' || v_school_id::text || ':' || p_campus_key, 0));
  UPDATE public.school_campus_courses SET status = 'superseded'
    WHERE school_id = v_school_id AND campus_key = p_campus_key AND status = 'pending';
  INSERT INTO public.school_campus_courses
    (school_id, campus_key, courses, public_note, source_urls, origin, status, submitted_scope, submitted_by, ai_review)
    VALUES (v_school_id, p_campus_key, p_courses, nullif(btrim(p_public_note), ''), coalesce(p_source_urls, '[]'::jsonb),
      'school', 'pending', 'school', p_member_id, p_ai_review)
    RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

-- 運営が入力してそのまま公開する（学校が入力しない場合の代行・運営の修正）
CREATE OR REPLACE FUNCTION public.publish_school_campus_courses_by_operator(
  p_school_id uuid, p_actor_id uuid, p_campus_key text, p_courses jsonb, p_public_note text,
  p_source_urls jsonb, p_source_excerpt text, p_internal_memo text, p_verified_at date, p_ai_review jsonb
) RETURNS uuid LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_id uuid;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.schools s, jsonb_array_elements(coalesce(s.campus_locations, '[]'::jsonb)) AS c(value)
    WHERE s.id = p_school_id AND c.value->>'key' = p_campus_key
  ) THEN RAISE EXCEPTION 'campus_not_found'; END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('campus-courses:' || p_school_id::text || ':' || p_campus_key, 0));
  UPDATE public.school_campus_courses SET status = 'superseded'
    WHERE school_id = p_school_id AND campus_key = p_campus_key AND status = 'published';
  INSERT INTO public.school_campus_courses
    (school_id, campus_key, courses, public_note, source_urls, source_excerpt, internal_memo, verified_at,
     origin, status, submitted_scope, submitted_by, ai_review, reviewed_at, reviewed_by)
    VALUES (p_school_id, p_campus_key, p_courses, nullif(btrim(p_public_note), ''), coalesce(p_source_urls, '[]'::jsonb),
      nullif(btrim(p_source_excerpt), ''), nullif(btrim(p_internal_memo), ''), coalesce(p_verified_at, current_date),
      'operator', 'published', 'operator', p_actor_id, p_ai_review, now(), p_actor_id)
    RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

-- 運営の承認・差し戻し（学校の提出に対して）と、公開中の取り下げ
CREATE OR REPLACE FUNCTION public.review_school_campus_courses(
  p_id uuid, p_action text, p_actor_id uuid, p_reason text
) RETURNS void LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_row public.school_campus_courses%ROWTYPE;
BEGIN
  SELECT * INTO v_row FROM public.school_campus_courses WHERE id = p_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'campus_courses_conflict'; END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('campus-courses:' || v_row.school_id::text || ':' || v_row.campus_key, 0));
  SELECT * INTO v_row FROM public.school_campus_courses WHERE id = p_id FOR UPDATE;

  IF p_action = 'approve' AND v_row.status = 'pending' THEN
    UPDATE public.school_campus_courses SET status = 'superseded'
      WHERE school_id = v_row.school_id AND campus_key = v_row.campus_key AND status = 'published';
    -- 学校が出した内容なので、提出日時を「学校が確認した日時」とする
    UPDATE public.school_campus_courses SET status = 'published', reviewed_at = now(), reviewed_by = p_actor_id,
      school_confirmed_at = v_row.created_at, verified_at = current_date
      WHERE id = p_id;
  ELSIF p_action = 'reject' AND v_row.status = 'pending' AND nullif(btrim(p_reason), '') IS NOT NULL THEN
    UPDATE public.school_campus_courses SET status = 'rejected', reviewed_at = now(), reviewed_by = p_actor_id, reject_reason = p_reason
      WHERE id = p_id;
  ELSIF p_action = 'withdraw' AND v_row.status = 'published' THEN
    UPDATE public.school_campus_courses SET status = 'withdrawn', reviewed_at = now(), reviewed_by = p_actor_id,
      reject_reason = nullif(btrim(p_reason), '')
      WHERE id = p_id;
  ELSE
    RAISE EXCEPTION 'campus_courses_conflict';
  END IF;

  IF p_action IN ('approve', 'reject') AND v_row.submitted_scope = 'school' THEN
    INSERT INTO public.school_partner_notifications (school_id, member_id, event_kind, event_id)
      SELECT m.school_id, m.user_id, 'campus_courses_reviewed', p_id FROM public.school_partner_members m
      WHERE m.school_id = v_row.school_id AND m.active ON CONFLICT DO NOTHING;
  END IF;
END;
$$;

-- 学校の「内容に相違ありません」。公開中の原稿を写した新しい版を作り、確認日時を今にする（承認不要）
CREATE OR REPLACE FUNCTION public.confirm_school_campus_courses(
  p_member_id uuid, p_id uuid
) RETURNS uuid LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_school_id uuid;
  v_row public.school_campus_courses%ROWTYPE;
  v_id uuid;
BEGIN
  SELECT m.school_id INTO v_school_id FROM public.school_partner_members m
    WHERE m.user_id = p_member_id AND m.active FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'campus_courses_unavailable'; END IF;
  SELECT * INTO v_row FROM public.school_campus_courses WHERE id = p_id AND school_id = v_school_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'campus_courses_conflict'; END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('campus-courses:' || v_school_id::text || ':' || v_row.campus_key, 0));
  SELECT * INTO v_row FROM public.school_campus_courses WHERE id = p_id AND status = 'published' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'campus_courses_conflict'; END IF;

  UPDATE public.school_campus_courses SET status = 'superseded' WHERE id = p_id;
  INSERT INTO public.school_campus_courses
    (school_id, campus_key, courses, public_note, source_urls, source_excerpt, internal_memo, verified_at, school_confirmed_at,
     origin, status, submitted_scope, submitted_by, ai_review, reviewed_at, reviewed_by)
    VALUES (v_row.school_id, v_row.campus_key, v_row.courses, v_row.public_note, v_row.source_urls, v_row.source_excerpt,
      v_row.internal_memo, v_row.verified_at, now(), v_row.origin, 'published', 'school', p_member_id, v_row.ai_review,
      v_row.reviewed_at, v_row.reviewed_by)
    RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

REVOKE ALL ON FUNCTION public.submit_school_campus_courses(uuid, text, jsonb, text, jsonb, jsonb),
  public.publish_school_campus_courses_by_operator(uuid, uuid, text, jsonb, text, jsonb, text, text, date, jsonb),
  public.review_school_campus_courses(uuid, text, uuid, text),
  public.confirm_school_campus_courses(uuid, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_school_campus_courses(uuid, text, jsonb, text, jsonb, jsonb),
  public.publish_school_campus_courses_by_operator(uuid, uuid, text, jsonb, text, jsonb, text, text, date, jsonb),
  public.review_school_campus_courses(uuid, text, uuid, text),
  public.confirm_school_campus_courses(uuid, uuid)
  TO service_role;

COMMENT ON TABLE public.school_campus_courses IS 'キャンパス別の開講コース。published のみ学校詳細ページに出す。学校の提出は運営が承認してから公開';
COMMENT ON COLUMN public.school_campus_courses.campus_key IS 'schools.campus_locations[].key';
COMMENT ON COLUMN public.school_campus_courses.verified_at IS '運営が学校公式サイトと照合した日（公開バッジ「公式サイトをもとに掲載」の日付）';
COMMENT ON COLUMN public.school_campus_courses.school_confirmed_at IS '学校が内容を確認した日時（公開バッジ「学校確認済み」の日付）';

COMMIT;
