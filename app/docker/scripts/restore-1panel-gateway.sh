#!/usr/bin/env bash
# Restore the ArtTalk HTTPS entry on the 172.16.59.253 host-network OpenResty deployment.
# Usage: bash restore-1panel-gateway.sh [server.crt server.key]
set -Eeuo pipefail
umask 077
die() { echo "停止：$*" >&2; exit 1; }

[[ $# == 0 || $# == 2 ]] || die '用法：bash restore-1panel-gateway.sh [服务端证书 私钥]'
[[ $EUID == 0 ]] || die '请在服务器的 root 终端执行'
container=${OPENRESTY_CONTAINER:-1Panel-openresty-R1ww}
ip=${GATEWAY_IP:-172.16.59.253}
origin="https://$ip:8443"
prefix=/usr/local/openresty/nginx/conf
script_dir=$(cd -- "$(dirname -- "$0")" && pwd)
[[ -r $script_dir/repair-1panel-admin.sh ]] || die '请将 repair-1panel-admin.sh 放在同目录后运行'
ca="$script_dir/../../im-web/build/huiyu-root-ca.crt"
[[ -r $ca ]] || ca="$script_dir/huiyu-root-ca.crt"
[[ -r $ca ]] || ca=/opt/linghui-im/linghui-im/app/im-web/build/huiyu-root-ca.crt
pin=f3deaa71afc0764a48791aae5954d0d708f12c7cb21bf65083015d6837adcea2
[[ -r $ca ]] || die '请将客户端随附的 huiyu-root-ca.crt 放在脚本旁再运行'
digest=$(openssl x509 -in "$ca" -outform DER | sha256sum)
[[ ${digest%% *} == "$pin" ]] || die '根证书与绘聊客户端不匹配'

# Only write to the persistent SSL and default-site bind mounts, never to the admin web root.
bind_source() {
    docker inspect -f "{{range .Mounts}}{{if and (eq .Type \"bind\") (eq .Destination \"$1\")}}{{.Source}}{{end}}{{end}}" "$container"
}
[[ $(docker inspect -f '{{.HostConfig.NetworkMode}}' "$container") == host ]] || die 'OpenResty 网络模式已改变'
ssl_dir=$(bind_source "$prefix/ssl")
sites_dir=$(bind_source "$prefix/default")
[[ -d $ssl_dir && -d $sites_dir && $ssl_dir == /opt/1panel/apps/openresty/*/conf/ssl && $sites_dir == /opt/1panel/apps/openresty/*/conf/default ]] || die 'OpenResty 的持久挂载与预期不同'
site="$sites_dir/arttalk-8443.conf"
nginx_cmd() { docker exec "$container" nginx "$@"; }
preflight() {
    curl --noproxy '*' --cacert "$ca" --silent --show-error --max-time 5 -X OPTIONS \
        -H 'Origin: null' -H 'Access-Control-Request-Method: POST' -H 'Access-Control-Request-Headers: content-type' \
        -D - -o /dev/null "$1/api/auth/login" |
        awk '{sub(/\r$/, ""); line=tolower($0)}
             /^HTTP\// {status=$2}
             line ~ /^access-control-allow-origin:[[:space:]]*(null|\*)$/ {origin=1}
             line ~ /^access-control-allow-methods:/ && line ~ /post|\*/ {method=1}
             line ~ /^access-control-allow-headers:/ && line ~ /content-type|\*/ {header=1}
             END {exit !(status ~ /^2/ && origin && method && header)}'
}
if preflight "$origin" 2>/dev/null; then
    echo '8443 已通过证书和登录预检，继续检查管理后台。'
    bash "$script_dir/repair-1panel-admin.sh"
    exit 0
fi
preflight http://127.0.0.1:8080 || die '后端登录预检未通过，请检查 /api/auth/login 的 OPTIONS 响应'
nginx_cmd -t || die '现有 OpenResty 配置校验失败'
[[ ! -e $site && ! -L $site ]] || die "$site 已存在，请检查该站点，脚本不会覆盖"
listeners=$(ss -H -ltn 'sport = :8443')
[[ -z $listeners ]] || die '8443 已有监听者，请检查该服务'

valid_cert() {
    openssl verify -trusted "$ca" -purpose sslserver -verify_ip "$ip" "$1" >/dev/null 2>&1 &&
        ! openssl x509 -in "$1" -noout -text | grep -F 'CA:TRUE' >/dev/null
}
matches_key() {
    local cert_pub key_pub
    cert_pub=$(openssl x509 -in "$1" -pubkey -noout) || return 1
    key_pub=$(openssl pkey -in "$2" -passin pass: -pubout 2>/dev/null) || return 1
    [[ $cert_pub == "$key_pub" ]]
}
if [[ $# == 2 ]]; then
    cert=$1; key=$2
    valid_cert "$cert" || die '指定证书未通过客户端根证书、有效期或 IP 校验'
    matches_key "$cert" "$key" || die '私钥无法读取或与证书不匹配'
else
    roots=("$ssl_dir")
    for dir in /opt/linghui-im /opt/im-project/huiyu /opt/1panel/www/sites; do
        [[ ! -d $dir ]] || roots+=("$dir")
    done
    cert=''; key=''
    while IFS= read -r -d '' candidate; do
        valid_cert "$candidate" || continue
        for adjacent in "${candidate%.*}.key" "$(dirname "$candidate")"/*.key "$(dirname "$candidate")"/*key*.pem; do
            [[ -f $adjacent ]] && matches_key "$candidate" "$adjacent" || continue
            cert=$candidate; key=$adjacent; break 2
        done
        echo "已找到可信服务端证书，但未在同目录找到匹配私钥：$candidate" >&2
    done < <(find "${roots[@]}" \( -type d \( -name node_modules -o -name .git -o -name target \) -prune \) -o \
        \( \( -type f -o -type l \) \( -iname '*.crt' -o -iname '*.cer' -o -iname '*.pem' \) -print0 \))
    [[ -n $key ]] || die '部署目录没有找到可用的证书和私钥组合。若保存在其他目录，请把两个路径作为参数重新运行。'
fi

cert_dir=$(mktemp -d "$ssl_dir/arttalk-8443.XXXXXXXX")
new_site=''
site_added=0
reload_attempted=0
rollback() {
    local status=$?
    trap - EXIT
    set +e
    if ((status != 0)); then
        if ((site_added)); then rm -f -- "$site"; fi
        if ((reload_attempted)); then
            if ! nginx_cmd -t || ! nginx_cmd -s reload; then
                echo '回滚重载失败，请检查 OpenResty。已保留本次证书目录。' >&2
                exit "$status"
            fi
        fi
        rm -f -- "$cert_dir/tls.crt" "$cert_dir/tls.key"
        rmdir -- "$cert_dir"
    fi
    if [[ -n $new_site ]]; then rm -f -- "$new_site"; fi
    exit "$status"
}
trap rollback EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
install -m 600 -- "$key" "$cert_dir/tls.key"
install -m 644 -- "$cert" "$cert_dir/tls.crt"
cert_mount="$prefix/ssl/${cert_dir##*/}"
new_site=$(mktemp "$sites_dir/.arttalk-8443.XXXXXXXX")
cat > "$new_site" <<EOF
server {
    listen $ip:8443 ssl;
    server_name $ip;
    ssl_certificate $cert_mount/tls.crt;
    ssl_certificate_key $cert_mount/tls.key;
    ssl_protocols TLSv1.2 TLSv1.3;
    add_header Strict-Transport-Security "max-age=31536000" always;
    add_header X-Content-Type-Options "nosniff" always;
    add_header Content-Security-Policy "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' wss: https:; object-src 'none'; frame-ancestors 'none'; base-uri 'self'" always;
    add_header Referrer-Policy "strict-origin-when-cross-origin" always;

    proxy_http_version 1.1;
    location /api/ {
        proxy_pass http://127.0.0.1:8080;
        proxy_set_header Host \$http_host;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        client_max_body_size 512M;
        proxy_request_buffering off;
        proxy_read_timeout 300s;
        proxy_send_timeout 300s;
    }
    location /ws/ {
        proxy_pass http://127.0.0.1:8080;
        proxy_set_header Host \$http_host;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_read_timeout 86400s;
    }
    location / { return 404; }
}
EOF
# A hard link publishes the complete config without replacing an operator's existing file.
ln -T -- "$new_site" "$site"
site_added=1
nginx_cmd -t
nginx_cmd -T 2>/dev/null | grep -Fx "# configuration file $prefix/default/arttalk-8443.conf:" >/dev/null || die '站点没有被加载'
reload_attempted=1
nginx_cmd -s reload
for attempt in 1 2 3 4 5; do
    if preflight "$origin"; then
        echo "已恢复 $origin，服务器本机证书验证和登录预检通过。"
        # Keep the recovered API gateway even if admin build files are missing.
        # The admin repair has its own backup and rollback of this server block.
        trap - EXIT
        rm -f -- "$new_site"
        bash "$script_dir/repair-1panel-admin.sh"
        exit 0
    fi
    sleep 1
done
die 'HTTPS 登录预检未通过，正在回滚本次新增配置'
