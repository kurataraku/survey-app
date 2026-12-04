-- キャンパス別コースのAI一括取得（公式サイトから読み取ってそのまま公開し、運営は後から確認する）
-- 前提: create-school-campus-courses.sql を適用済みであること。
--
-- ・publish_school_campus_courses_by_ai: AIの取得結果を公開する。人が入れた・確認した公開中の内容は上書きしない
--   （上書きするのは、前回AIが入れて誰も確認していない行だけ）
-- ・review_school_campus_courses: 'verify'（運営が内容を確認済みにする）を追加。
--   あわせて approve で school_confirmed_at を入れるのを、学校の提出のときだけにする
--
-- 取り消し（AIが入れて未確認の公開行をまとめて取り下げる）:
--   UPDATE public.school_campus_courses SET status = 'withdrawn'
--   WHERE origin = 'ai' AND status = 'published' AND verified_at IS NULL AND school_confirmed_at IS NULL;

BEGIN;

CREATE OR REPLACE FUNCTION public.publish_school_campus_courses_by_ai(
  p_school_id uuid, p_campus_key text, p_courses jsonb, p_source_urls jsonb, p_source_excerpt text, p_internal_memo text
) RETURNS uuid LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_current public.school_campus_courses%ROWTYPE;
  v_id uuid;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.schools s, jsonb_array_elements(coalesce(s.campus_locations, '[]'::jsonb)) AS c(value)
    WHERE s.id = p_school_id AND c.value->>'key' = p_campus_key
  ) THEN RAISE EXCEPTION 'campus_not_found'; END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('campus-courses:' || p_school_id::text || ':' || p_campus_key, 0));
  SELECT * INTO v_current FROM public.school_campus_courses
    WHERE school_id = p_school_id AND campus_key = p_campus_key AND status = 'published' FOR UPDATE;
  IF FOUND THEN
    IF v_current.origin <> 'ai' OR v_current.verified_at IS NOT NULL OR v_current.school_confirmed_at IS NOT NULL THEN
      RAISE EXCEPTION 'campus_courses_human_exists';
    END IF;
    UPDATE public.school_campus_courses SET status = 'superseded' WHERE id = v_current.id;
  END IF;

  INSERT INTO public.school_campus_courses
    (school_id, campus_key, courses, public_note, source_urls, source_excerpt, internal_memo, verified_at,
     origin, status, submitted_scope, submitted_by)
    VALUES (p_school_id, p_campus_key, p_courses, NULL, coalesce(p_source_urls, '[]'::jsonb),
      nullif(btrim(p_source_excerpt), ''), nullif(btrim(p_internal_memo), ''), NULL,
      'ai', 'published', 'operator', '00000000-0000-0000-0000-000000000000')
    RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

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
    -- 学校が出した内容なら、提出日時を「学校が確認した日時」とする
    UPDATE public.school_campus_courses SET status = 'published', reviewed_at = now(), reviewed_by = p_actor_id,
      school_confirmed_at = CASE WHEN v_row.submitted_scope = 'school' THEN v_row.created_at ELSE school_confirmed_at END,
      verified_at = current_date
      WHERE id = p_id;
  ELSIF p_action = 'reject' AND v_row.status = 'pending' AND nullif(btrim(p_reason), '') IS NOT NULL THEN
    UPDATE public.school_campus_courses SET status = 'rejected', reviewed_at = now(), reviewed_by = p_actor_id, reject_reason = p_reason
      WHERE id = p_id;
  ELSIF p_action = 'withdraw' AND v_row.status = 'published' THEN
    UPDATE public.school_campus_courses SET status = 'withdrawn', reviewed_at = now(), reviewed_by = p_actor_id,
      reject_reason = nullif(btrim(p_reason), '')
      WHERE id = p_id;
  ELSIF p_action = 'verify' AND v_row.status = 'published' THEN
    -- 運営が公式サイトと照合して内容を確認した（内容は変えない）
    UPDATE public.school_campus_courses SET verified_at = current_date, reviewed_at = now(), reviewed_by = p_actor_id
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

REVOKE ALL ON FUNCTION public.publish_school_campus_courses_by_ai(uuid, text, jsonb, jsonb, text, text),
  public.review_school_campus_courses(uuid, text, uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.publish_school_campus_courses_by_ai(uuid, text, jsonb, jsonb, text, text),
  public.review_school_campus_courses(uuid, text, uuid, text)
  TO service_role;

COMMIT;
