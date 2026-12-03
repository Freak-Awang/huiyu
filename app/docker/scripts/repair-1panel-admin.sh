#!/usr/bin/env bash
# Repair the existing 1Panel gateway without changing certificates, API or WebSocket routes.
# Usage: bash repair-1panel-admin.sh
set -Eeuo pipefail
umask 077
die() { echo "停止：$*" >&2; exit 1; }
[[ $EUID == 0 ]] || die '请在服务器 root 终端执行'
[[ $# == 0 ]] || die '用法：bash repair-1panel-admin.sh'

script_dir=$(cd -- "$(dirname -- "$0")" && pwd)
container=${OPENRESTY_CONTAINER:-1Panel-openresty-R1ww}
prefix=/usr/local/openresty/nginx/conf
ip=${GATEWAY_IP:-172.16.59.253}
origin="https://$ip:8443"
ca="$script_dir/../../im-web/build/huiyu-root-ca.crt"
[[ -r $ca ]] || ca="$script_dir/huiyu-root-ca.crt"
[[ -r $ca ]] || ca=/opt/linghui-im/linghui-im/app/im-web/build/huiyu-root-ca.crt
[[ -r $ca ]] || die '需要客户端随附的 huiyu-root-ca.crt'
pin=f3deaa71afc0764a48791aae5954d0d708f12c7cb21bf65083015d6837adcea2
digest=$(openssl x509 -in "$ca" -outform DER | sha256sum)
[[ ${digest%% *} == "$pin" ]] || die '根证书与绘聊客户端不匹配'
nginx_cmd() { docker exec "$container" nginx "$@"; }
[[ $(docker inspect -f '{{.HostConfig.NetworkMode}}' "$container") == host ]] || die 'OpenResty 网络模式已改变'
sites_dir=$(docker inspect -f "{{range .Mounts}}{{if and (eq .Type \"bind\") (eq .Destination \"$prefix/default\")}}{{.Source}}{{end}}{{end}}" "$container")
[[ -d $sites_dir && $sites_dir == /opt/1panel/apps/openresty/*/conf/default ]] || die '站点配置挂载与预期不符'
site="$sites_dir/arttalk-8443.conf"
[[ -f $site && ! -L $site ]] || die '找不到常规文件 arttalk-8443.conf'
docker exec "$container" test -s /www/index.html || die '容器 /www/index.html 不存在，请先部署管理后台构建产物'
docker exec "$container" test -d /www/assets || die '容器 /www/assets 不存在'
nginx_cmd -t

scratch=$(mktemp -d)
backup=''
changed=0
cleanup() {
    local status=$?
    trap - EXIT
    set +e
    if ((status != 0 && changed)); then
        cp -p -- "$backup" "$site"
        if nginx_cmd -t && nginx_cmd -s reload; then
            echo "修复验证失败，已恢复原配置。备份：$backup" >&2
        else
            echo "回滚失败，请从 $backup 手动恢复 $site 并检查 OpenResty。" >&2
        fi
    fi
    rm -f -- "$scratch/index.html" "$scratch/response" "$scratch/candidate" "$scratch/admin.conf"
    rmdir -- "$scratch"
    exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
# Only expose build assets: /www also contains 1Panel conf.d and stream.d.
# Vue Router uses hash history, so no catch-all filesystem alias is needed.
fragment="$scratch/admin.conf"
cat > "$fragment" <<'NGINX'
location = /admin {
    absolute_redirect off;
    return 308 /admin/;
}
location = /admin/ {
    rewrite ^ /admin/index.html last;
}
location = /admin/index.html {
    alias /www/index.html;
    add_header Cache-Control "no-cache" always;
    add_header Strict-Transport-Security "max-age=31536000" always;
    add_header X-Content-Type-Options "nosniff" always;
    add_header Content-Security-Policy "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' wss: https:; object-src 'none'; frame-ancestors 'none'; base-uri 'self'" always;
    add_header Referrer-Policy "strict-origin-when-cross-origin" always;
}
location ^~ /admin/assets/ {
    alias /www/assets/;
    autoindex off;
}
location ^~ /admin/ {
    return 404;
}
NGINX
docker exec "$container" cat /www/index.html > "$scratch/index.html"
mapfile -t assets < <(grep -oE '/admin/assets/[A-Za-z0-9_.-]+\.(js|css)' "$scratch/index.html" | sort -u)
((${#assets[@]} > 0)) || die '首页未引用 /admin/assets/ 下的构建资源，请检查构建 base'

fetch() { curl --noproxy '*' --cacert "$ca" --silent --show-error --max-time 10 "$@"; }
verify_admin() {
    local path expected actual code
    code=$(fetch -o /dev/null -w '%{http_code}' "$origin/admin") || return 1
    [[ $code == 308 ]] || return 1
    for path in /admin/ /admin/index.html "${assets[@]}"; do
        code=$(fetch -o "$scratch/response" -w '%{http_code}' "$origin$path") || return 1
        [[ $code == 200 ]] || return 1
        if [[ $path == /admin/ || $path == /admin/index.html ]]; then
            expected=$(sha256sum "$scratch/index.html")
        else
            expected=$(docker exec "$container" sha256sum "/www/${path#/admin/}") || return 1
        fi
        actual=$(sha256sum "$scratch/response")
        [[ ${actual%% *} == "${expected%% *}" ]] || return 1
    done
    for path in /admin/conf.d/ /admin/stream.d/ /admin/assets/__missing_admin_check__.js; do
        code=$(fetch -o /dev/null -w '%{http_code}' "$origin$path") || return 1
        [[ $code == 404 ]] || return 1
    done
}

# Refuse to overwrite operator-created admin routes. A rerun verifies our existing block.
if grep -Eq '^[[:space:]]*location[[:space:]].*/admin' "$site"; then
    verify_admin || die '已有 /admin 规则，但页面或资源验证失败，请检查该站点和构建产物'
    echo "管理后台验证通过：$origin/admin/"
    exit 0
fi
[[ $(grep -Ec '^[[:space:]]*server[[:space:]]*\{' "$site") == 1 ]] || die '配置包含多个 server，请手动确认目标站点'
[[ $(grep -Ec '^[[:space:]]*location / \{ return 404; \}[[:space:]]*$' "$site") == 1 ]] || die '配置与恢复脚本的模板不同，未修改'
awk -v fragment="$fragment" '
    /^[[:space:]]*location \/ \{ return 404; \}[[:space:]]*$/ {
        while ((getline line < fragment) > 0) print "    " line
        close(fragment)
    }
    { print }
' "$site" > "$scratch/candidate"
backup_dir=/var/backups/arttalk-1panel
install -d -m 700 -- "$backup_dir"
backup=$(mktemp "$backup_dir/arttalk-8443.conf.admin-backup.XXXXXXXX")
cp -p -- "$site" "$backup"
changed=1
cat "$scratch/candidate" > "$site"
nginx_cmd -t
nginx_cmd -s reload
for attempt in 1 2 3 4 5; do
    if verify_admin; then
        echo "管理后台已恢复：$origin/admin/"
        echo "首页和全部首屏 JS/CSS 内容验证通过。原配置备份：$backup"
        exit 0
    fi
    sleep 1
done
die '后台首页或资源校验未通过，正在回滚'
