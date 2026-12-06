#!/usr/bin/env bash
# ============================================================
# frontend/.env.local 의 Supabase 값 3개를 교체한다.
#
#   ./scripts/switch-supabase.sh
#
# 새 프로젝트로 옮길 때, 그리고 제한이 풀린 뒤 원래 프로젝트로
# 되돌릴 때 양쪽 모두 쓴다. 바꾸기 전 자동으로 백업을 남긴다.
# ============================================================
set -euo pipefail

ENV_FILE="$(cd "$(dirname "$0")/.." && pwd)/frontend/.env.local"
[ -f "$ENV_FILE" ] || { echo "없음: $ENV_FILE" >&2; exit 1; }

echo "현재 URL: $(grep '^NEXT_PUBLIC_SUPABASE_URL=' "$ENV_FILE" | cut -d= -f2-)"
echo

read -r -p "새 NEXT_PUBLIC_SUPABASE_URL      : " URL
read -r -p "새 NEXT_PUBLIC_SUPABASE_ANON_KEY : " ANON
read -r -p "새 SUPABASE_SERVICE_ROLE_KEY     : " SERVICE

for v in "$URL" "$ANON" "$SERVICE"; do
  [ -n "$v" ] || { echo "빈 값이 있습니다. 중단." >&2; exit 1; }
done
case "$URL" in
  https://*.supabase.co) ;;
  *) echo "URL 형식이 이상합니다: $URL" >&2; exit 1 ;;
esac

BACKUP="$ENV_FILE.bak.$(date +%Y%m%d-%H%M%S)"
cp "$ENV_FILE" "$BACKUP"
echo
echo "백업: $BACKUP"

# 값에 / & 등이 들어가도 안전하도록 python 으로 치환한다.
URL="$URL" ANON="$ANON" SERVICE="$SERVICE" ENV_FILE="$ENV_FILE" python3 - <<'PY'
import os, re

path = os.environ["ENV_FILE"]
updates = {
    "NEXT_PUBLIC_SUPABASE_URL": os.environ["URL"],
    "NEXT_PUBLIC_SUPABASE_ANON_KEY": os.environ["ANON"],
    "SUPABASE_SERVICE_ROLE_KEY": os.environ["SERVICE"],
}

with open(path) as f:
    lines = f.read().splitlines()

seen = set()
out = []
for line in lines:
    m = re.match(r"^([A-Z_]+)=", line)
    key = m.group(1) if m else None
    if key in updates:
        # 같은 줄의 주석(  # ...)은 유지한다
        comment = ""
        rest = line.split("=", 1)[1]
        if "#" in rest:
            comment = "   #" + rest.split("#", 1)[1]
        out.append(f"{key}={updates[key]}{comment}")
        seen.add(key)
    else:
        out.append(line)

for key, value in updates.items():
    if key not in seen:
        out.append(f"{key}={value}")

with open(path, "w") as f:
    f.write("\n".join(out) + "\n")
PY

echo "교체 완료."
echo
echo "새 프로젝트 응답 확인:"
CODE=$(curl -s -o /dev/null -w "%{http_code}" "$URL/rest/v1/" -H "apikey: $SERVICE" || echo "000")
case "$CODE" in
  200|401|404) echo "  ✅ $CODE — 프로젝트가 살아 있습니다" ;;
  402)         echo "  ❌ 402 — 이 프로젝트도 제한 상태입니다 (다른 조직에 만드세요)" ;;
  000)         echo "  ❌ 접속 실패 — URL 을 확인하세요" ;;
  *)           echo "  ⚠️  $CODE — 예상 밖 응답, 값을 확인하세요" ;;
esac

echo
echo "다음: Vercel 환경변수에도 같은 값 3개 + CRON_SECRET 을 넣고 Redeploy"
