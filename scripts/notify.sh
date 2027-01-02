#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

if [ -z "${NTFY_TOPIC:-}" ] && [ -f "${REPO_ROOT}/.env.local" ]; then
  while IFS= read -r line || [ -n "${line}" ]; do
    line="${line%$'\r'}"
    case "${line}" in
      ''|'#'*) continue ;;
    esac
    if [[ "${line}" =~ ^[[:space:]]*(export[[:space:]]+)?NTFY_TOPIC[[:space:]]*=(.*)$ ]]; then
      val="${BASH_REMATCH[2]}"
      val="${val#"${val%%[![:space:]]*}"}"
      val="${val%"${val##*[![:space:]]}"}"
      if [[ "${val}" == \"*\" && "${val}" == *\" && ${#val} -ge 2 ]]; then
        val="${val:1:${#val}-2}"
      elif [[ "${val}" == \'*\' && "${val}" == *\' && ${#val} -ge 2 ]]; then
        val="${val:1:${#val}-2}"
      fi
      val="${val#"${val%%[![:space:]]*}"}"
      val="${val%"${val##*[![:space:]]}"}"
      NTFY_TOPIC="${val}"
      break
    fi
  done < "${REPO_ROOT}/.env.local"
fi

if [ -n "${NTFY_TOPIC:-}" ]; then
  NTFY_TOPIC="${NTFY_TOPIC#"${NTFY_TOPIC%%[![:space:]]*}"}"
  NTFY_TOPIC="${NTFY_TOPIC%"${NTFY_TOPIC##*[![:space:]]}"}"
fi

if [ -z "${NTFY_TOPIC:-}" ]; then
  echo "[notify] 尚未設定 NTFY_TOPIC（請在環境變數或 .env.local 設定），略過推播。" >&2
  exit 0
fi

TITLE="${1:-Antigravity 任務完成}"
MESSAGE="${2:-新聞儀表板已更新並部署完畢，點擊直接查看！}"
BODY="${TITLE}：${MESSAGE}"

curl -4 -fsS -o /dev/null --retry 2 --max-time 10 \
  -H "Title: Dashboard Updated" \
  -H "Priority: default" \
  -H "Tags: white_check_mark,newspaper" \
  -H "Click: https://yikai02.github.io/news-dashboard/" \
  -d "${BODY}" \
  "https://ntfy.sh/${NTFY_TOPIC}"
