-- 홈 2 워크아웃 > Mission 카드 (2026-12-20): 내가 가입(또는 관리)한 클럽의 진행 중 미션 + 내 통과 단계.
-- 멤버쉽 기간이 끝난 회원은 제외(클럽 전용 워크아웃 열람 규칙과 동일). 통과 기준은 fn_my_mission_step_for_workout 과 동일.
CREATE OR REPLACE FUNCTION public.fn_my_club_missions()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH me AS (SELECT auth.uid() AS uid),
  today AS (SELECT (now() AT TIME ZONE 'Asia/Seoul')::date AS d)
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'missionId', m.id,
           'groupId', coalesce(nullif(btrim(g.firestore_doc_id), ''), g.id::text),
           'clubName', g.name,
           'title', m.title,
           'startDate', m.start_date,
           'endDate', m.end_date,
           'steps', m.steps,
           'doneOrds', coalesce((SELECT jsonb_agg(c.step_ord) FROM club_mission_completions c
                                 WHERE c.mission_id = m.id AND c.user_id = (SELECT uid FROM me)
                                   AND (c.step_score IS NULL OR c.step_score >= 90)), '[]'::jsonb))
         ORDER BY m.start_date, m.title), '[]'::jsonb)
  FROM club_missions m
  JOIN riding_groups g ON g.id = m.group_id
  CROSS JOIN today
  WHERE (SELECT uid FROM me) IS NOT NULL
    AND m.is_active
    AND today.d BETWEEN m.start_date AND m.end_date
    AND g.status = 'APPROVED'
    AND g.category = 'CYCLE'
    AND (public.fn_can_manage_riding_group_for((SELECT uid FROM me), g.id)
         OR EXISTS (SELECT 1 FROM riding_group_members gm
                    WHERE gm.group_id = g.id AND gm.user_id = (SELECT uid FROM me)
                      AND (gm.membership_expires_at IS NULL OR gm.membership_expires_at >= today.d)));
$$;
REVOKE ALL ON FUNCTION public.fn_my_club_missions() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_my_club_missions() TO authenticated;
