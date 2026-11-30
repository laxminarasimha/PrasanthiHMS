#!/usr/bin/env bash
#
# Builds the app and publishes it over FTP to a host where the FTP account can only see the
# web folder itself (no folder above it to keep the code in).
#
#   deploy/ftp-deploy.sh https://hms.example.com
#
# Layout on the server:   <web folder>/index.php, .htaccess, assets/, spa.html   (public files)
#                         <web folder>/app/                                      (Laravel; blocked by app/.htaccess)
#
# Settings come from backend/.env (git-ignored):
#   DEPLOY_FTP_HOST      FTP server name
#   DEPLOY_FTP_USER      FTP user
#   DEPLOY_FTP_PASSWORD  FTP password
#   DEPLOY_FTP_TLS_NAME  optional: the name on the server's certificate when it differs from the
#                        FTP host (shared hosts often use the hosting company's own certificate).
#                        The connection still goes to DEPLOY_FTP_HOST's address and is verified.
#
# Before anything is built, the live database's migrations are read (db:sync-remote --status, with
# the REMOTE_DB_* settings in backend/.env). The deploy stops while a migration of this release has
# not run there, or when they cannot be read: code uploaded before its tables and columns are there
# fails on them. Run cd backend && php artisan db:sync-remote, then deploy again. It stops too when
# this checkout has no backend/vendor (a fresh worktree, say), which reading them needs: deploy from
# the main checkout, or link its backend/vendor here.
#   SKIP_SYNC_CHECK=1    leaves that check out: only when the live database cannot be reached and
#                        this release adds no migration.

set -euo pipefail

APP_URL="${1:-}"
[[ -n "$APP_URL" ]] || { echo "Usage: deploy/ftp-deploy.sh https://your-domain" >&2; exit 1; }
APP_URL="${APP_URL%/}"

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
setting() { grep -E "^$1=" "$ROOT/backend/.env" | head -1 | cut -d= -f2- | sed -e 's/^"//' -e 's/"$//'; }
HOST="$(setting DEPLOY_FTP_HOST)"; USER_NAME="$(setting DEPLOY_FTP_USER)"; PASS="$(setting DEPLOY_FTP_PASSWORD)"; TLS_NAME="$(setting DEPLOY_FTP_TLS_NAME)"
[[ -n "$HOST" && -n "$USER_NAME" && -n "$PASS" ]] || { echo "Set DEPLOY_FTP_HOST, DEPLOY_FTP_USER and DEPLOY_FTP_PASSWORD in backend/.env" >&2; exit 1; }

NAME="${TLS_NAME:-$HOST}"
FTP=(curl -sS --fail --ssl-reqd --user "$USER_NAME:$PASS")
if [[ -n "$TLS_NAME" ]]; then
  FTP+=(--resolve "$TLS_NAME:21:$(dig +short "$HOST" | grep -E '^[0-9.]+$' | head -1)")
fi

# The live database first: never code that needs a table or column it has not been given yet.
if [[ "${SKIP_SYNC_CHECK:-}" == "1" ]]; then
  SYNC_CHECKED="its migrations were not checked (SKIP_SYNC_CHECK=1). Run: cd backend && php artisan db:sync-remote --status"
else
  # Read with this checkout's artisan, which needs its PHP packages.
  if [[ ! -f "$ROOT/backend/vendor/autoload.php" ]]; then
    echo "Stopped: this checkout has no backend/vendor, so the live database's migrations cannot be read. Deploy from the main checkout, or link its backend/vendor here, then deploy again." >&2
    exit 1
  fi
  echo "==> Reading the live database's migrations"
  if ! SYNC_STATUS="$(cd "$ROOT/backend" && php artisan db:sync-remote --status 2>&1)"; then
    echo "$SYNC_STATUS" >&2
    echo "Stopped: the live database's migrations could not be read. Run: cd backend && php artisan db:sync-remote --status" >&2
    exit 1
  fi
  if grep -q 'Pending' <<< "$SYNC_STATUS"; then
    grep 'Pending' <<< "$SYNC_STATUS" >&2
    echo "Stopped: run cd backend && php artisan db:sync-remote first, then deploy again." >&2
    exit 1
  fi
  SYNC_CHECKED="its migrations were checked before the upload: none was pending"
fi

"$ROOT/deploy/build.sh" "$APP_URL"

echo "==> Arranging files for a web-folder-only host"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
SITE="$WORK/site"
mkdir -p "$SITE/app"
rsync -a --exclude public "$ROOT/deploy/package/prasanthihms/" "$SITE/app/"
rsync -a "$ROOT/deploy/package/prasanthihms/public/" "$SITE/"
printf 'Require all denied\n' > "$SITE/app/.htaccess"
# A second lock, in case that one file is ever lost or overruled: the storage folder (scanned papers, backups, logs)
# refuses the web by itself, and the web folder's own rules never serve a settings file, a backup or a log from anywhere below it.
mkdir -p "$SITE/app/storage"
printf 'Require all denied\n' > "$SITE/app/storage/.htaccess"
cat >> "$SITE/.htaccess" <<'HTACCESS'

# Never served, wherever they sit: settings files, database backups and logs.
<FilesMatch "(^\.env|\.sql\.gz$|\.sql\.gz\.part$|\.zip\.tmp$|\.log$)">
    Require all denied
</FilesMatch>
HTACCESS
printf 'User-agent: *\nDisallow: /\n' > "$SITE/robots.txt"
# The entry file finds the app in ./app and tells Laravel the public files are beside it.
sed -i.bak \
  -e "s#__DIR__.'/../storage/#__DIR__.'/app/storage/#" \
  -e "s#__DIR__.'/../vendor/#__DIR__.'/app/vendor/#" \
  -e "s#__DIR__.'/../bootstrap/app.php';#__DIR__.'/app/bootstrap/app.php';\\
\$app->usePublicPath(__DIR__);#" "$SITE/index.php"
rm "$SITE/index.php.bak"
grep -q 'usePublicPath' "$SITE/index.php" && php -l "$SITE/index.php" > /dev/null
(cd "$SITE" && zip -qr ../site.zip .)

# The archive is unpacked by a one-time script with an unguessable name, which deletes itself.
SLUG="$(openssl rand -hex 10)"; TOKEN="$(openssl rand -hex 20)"
# Set DEPLOY_CACHE=0 to leave the site uncached, should a cached release ever misbehave.
DEPLOY_CACHE="${DEPLOY_CACHE:-1}"
cat > "$WORK/unpack.php" <<PHP
<?php
header('Content-Type: text/plain');
if (!hash_equals('$TOKEN', \$_GET['t'] ?? '')) { http_response_code(404); exit; }
set_time_limit(300);
\$zip = new ZipArchive;
if (\$zip->open(__DIR__.'/app/site.zip') !== true) { exit('cannot open archive'); }
\$ok = \$zip->extractTo(__DIR__); \$count = \$zip->numFiles; \$zip->close();
unlink(__DIR__.'/app/site.zip'); unlink(__FILE__);
echo \$ok ? "extracted \$count files" : 'extract failed';
// Settings and routes are worked out once here, instead of on every page request. Anything left
// over from the last release is removed first, and if this fails the site simply runs uncached.
\$caches = fn () => array_merge(glob(__DIR__.'/app/bootstrap/cache/config.php') ?: [], glob(__DIR__.'/app/bootstrap/cache/routes-*.php') ?: []);
array_map('unlink', \$caches());
if (\$ok && '$DEPLOY_CACHE' !== '0') {
  try {
    require __DIR__.'/app/vendor/autoload.php';
    \$app = require __DIR__.'/app/bootstrap/app.php';
    \$app->usePublicPath(__DIR__);
    \$kernel = \$app->make(Illuminate\\Contracts\\Console\\Kernel::class);
    \$kernel->call('config:cache'); \$kernel->call('route:cache');
    echo ' · settings and routes cached';
  } catch (Throwable \$e) {
    array_map('unlink', \$caches());
    echo ' · running uncached: '.\$e->getMessage();
  }
}
PHP

echo "==> Uploading"
# The block on app/ goes up first, so the archive (which holds the database password) is never readable from the web.
"${FTP[@]}" -m 60 --ftp-create-dirs -T "$SITE/app/.htaccess" "ftp://$NAME/app/.htaccess"
"${FTP[@]}" -m 900 -T "$WORK/site.zip" "ftp://$NAME/app/site.zip"
BLOCKED="$(curl -s -m 30 -o /dev/null -w '%{http_code}' "$APP_URL/app/site.zip")"
if [[ "$BLOCKED" != "403" ]]; then
  "${FTP[@]}" -m 60 "ftp://$NAME/" -Q "DELE app/site.zip" -o /dev/null
  echo "Stopped: $APP_URL/app/ is not blocked from the web (got $BLOCKED). The archive was removed again." >&2
  exit 1
fi
"${FTP[@]}" -m 60 -T "$WORK/unpack.php" "ftp://$NAME/unpack-$SLUG.php"

echo "==> Unpacking on the server"
curl -sS -m 300 "$APP_URL/unpack-$SLUG.php?t=$TOKEN"; echo

echo "==> Checking"
echo "site:      $(curl -s -m 30 -o /dev/null -w '%{http_code}' "$APP_URL/")"
echo "api:       $(curl -s -m 30 "$APP_URL/api/health")"
echo "app/.env:  $(curl -s -m 30 -o /dev/null -w '%{http_code}' "$APP_URL/app/.env") (must be 403)"
echo "storage:   $(curl -s -m 30 -o /dev/null -w '%{http_code}' "$APP_URL/app/storage/framework/.gitignore") (must be 403)"
echo "database:  $SYNC_CHECKED"
