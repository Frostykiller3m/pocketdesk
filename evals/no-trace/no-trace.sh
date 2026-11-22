#!/usr/bin/env bash
# No-trace audit for Linux/macOS lab computers: after a Lab-mode sign-out, look through browser
# profiles for anything left behind by Pocketdesk.
#
#   evals/no-trace/no-trace.sh <pocketdesk-host> [profile-dir ...]
#
# NT_CANARIES="a,b": strings only the user had (email, file names...). Any hit, anywhere, fails.
# Without profile dirs it scans the usual Chrome, Chromium, Edge, Brave and Firefox profiles of
# the current user. Exit 0 = no data left (history-type entries are reported as warnings: the
# browser keeps visited URLs no matter what a site does; use a Guest/private window to avoid them).
set -uo pipefail
HOST="${1:?usage: no-trace.sh <pocketdesk-host> [profile-dir ...]}"
shift
if [ $# -eq 0 ]; then
  set -- "$HOME/.config/google-chrome" "$HOME/.config/chromium" "$HOME/.config/microsoft-edge" \
    "$HOME/.config/BraveSoftware/Brave-Browser" "$HOME/.mozilla/firefox" \
    "$HOME/Library/Application Support/Google/Chrome" "$HOME/Library/Application Support/Microsoft Edge" \
    "$HOME/Library/Application Support/Firefox/Profiles"
fi

fail=0 warn=0
# Browser history and metadata (visited URLs, site settings, HSTS), not site data: the browser keeps
# these whatever a site does.
is_history() {
  case "$1" in
    */History|*/History-journal|*/Visited\ Links|*/Top\ Sites*|*/Favicons*|*/Shortcuts*|*/Network\ Action\ Predictor*|*/Sessions/*|*/Current\ Session|*/Current\ Tabs|*/Last\ Session|*/Last\ Tabs|*/places.sqlite*|*/favicons.sqlite*|*/sessionstore*|*/DIPS*|*/Network\ Persistent\ State|*/TransportSecurity|*/Reporting\ and\ NEL*|*/BrowsingTopicsState|*/Preferences|*/Secure\ Preferences|*/Site\ Characteristics\ Database/*|*/Trust\ Tokens*|*/Shared\ Dictionary/*|*/heavy_ad_intervention_opt_out*|*/optimization_guide*|*/AutofillStrikeDatabase/*|*/WebStorage/QuotaManager*|*/segmentation_platform/*|*/Platform\ Notifications/*|*/Segmentation\ Platform/*|*/commerce_subscription_db/*|*/discounts_db/*|*/parcel_tracking_db/*|*/shared_proto_db/*) return 0 ;;
  esac
  return 1
}

# Chrome's V8 code cache: compiled copies of scripts the page ran. Keyed by script URL; a site can't
# clear it. Fine only if every URL in it is the app's public, content-hashed bundle.
is_code_cache_of_public_js() {
  case "$1" in */Code\ Cache/*) ;; *) return 1 ;; esac
  local urls
  urls=$(grep -aoE "https?://${HOST//./\\.}[^[:space:][:cntrl:]\"']*" "$1" | sort -u)
  [ -n "$urls" ] && ! grep -qv "/_next/static/" <<<"$urls"
}

for root in "$@"; do
  [ -d "$root" ] || continue
  echo "== $root"
  while IFS= read -r -d '' f; do
    if is_code_cache_of_public_js "$f"; then
      echo "  warn  compiled public app code (no user data; browsers don't let sites clear it): ${f#"$root"/}"; warn=$((warn + 1))
    elif is_history "$f"; then
      echo "  warn  browser history/metadata: ${f#"$root"/}"; warn=$((warn + 1))
    else
      echo "  LEFT  ${f#"$root"/}"; fail=$((fail + 1))
    fi
  done < <(grep -rlsaF --null "$HOST" "$root" 2>/dev/null)
done

# The user's own strings must appear nowhere at all, not even in history.
IFS=',' read -r -a canaries <<<"${NT_CANARIES:-}"
for c in "${canaries[@]}"; do
  [ -n "$c" ] || continue
  for root in "$@"; do
    [ -d "$root" ] || continue
    while IFS= read -r -d '' f; do
      echo "  LEFT  user data \"$c\": ${f#"$root"/}"; fail=$((fail + 1))
    done < <(grep -rlsaF --null -- "$c" "$root" 2>/dev/null)
  done
done

# Downloads made during the session (last 12 h) and the clipboard.
d="$HOME/Downloads"
if [ -d "$d" ]; then
  n=$(find "$d" -type f -mmin -720 2>/dev/null | wc -l | tr -d ' ')
  [ "$n" = 0 ] || { echo "  warn  $n file(s) in $d changed in the last 12 h: check they aren't yours"; warn=$((warn + 1)); }
fi
clip=""
command -v xclip >/dev/null && clip=$(xclip -o -selection clipboard 2>/dev/null | head -c 200)
command -v pbpaste >/dev/null && clip=$(pbpaste 2>/dev/null | head -c 200)
[ -z "$clip" ] || { echo "  warn  clipboard is not empty"; warn=$((warn + 1)); }

echo
if [ "$fail" = 0 ]; then echo "OK: no Pocketdesk data left ($warn warning(s))"; else echo "FOUND $fail file(s) with Pocketdesk data ($warn warning(s))"; fi
[ "$fail" = 0 ]
