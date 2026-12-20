#!/bin/bash
# Stop 훅: 변경이 있으면 자동 커밋·푸시 (.claude/ 로컬 설정은 제외)
cd "$(dirname "$0")/.." || exit 0
git add -A -- . ':!.claude' >/dev/null 2>&1
git diff --cached --quiet && exit 0
git commit -q -m "자동 커밋: $(date '+%Y-%m-%d %H:%M') 변경 반영

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>" >/dev/null 2>&1 || exit 0
git push -q origin HEAD >/dev/null 2>&1 || echo "auto-push 실패: 수동 확인 필요" >&2
