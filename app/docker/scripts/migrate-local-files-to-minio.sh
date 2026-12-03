#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

compose_file="${COMPOSE_FILE:-docker-compose.intranet.yml}"
env_file="${ENV_FILE:-.env}"
report_root="${MIGRATION_REPORT_ROOT:-./backups}"
mysql_container="${MYSQL_CONTAINER:-im-mysql}"

case "${env_file}" in
  /*|./*|../*) ;;
  *) env_file="./${env_file}" ;;
esac

if [[ ! -f "${env_file}" ]]; then
  echo "Missing environment file: ${env_file}" >&2
  exit 1
fi

# Parse .env safely without executing arbitrary shell syntax in values.
read_env_value() {
  local key=$1 line value=''
  while IFS= read -r line || [[ -n "$line" ]]; do
    line=${line%$'\r'}
    case "$line" in
      ''|'#'*) continue ;;
      "${key}="*) value=${line#*=} ;;
    esac
  done < "${env_file}"
  printf '%s' "$value"
}

MYSQL_DATABASE="${MYSQL_DATABASE:-$(read_env_value MYSQL_DATABASE)}"
MINIO_BUCKET="${MINIO_BUCKET:-$(read_env_value MINIO_BUCKET)}"
LOCAL_UPLOAD_PATH="${LOCAL_UPLOAD_PATH:-$(read_env_value LOCAL_UPLOAD_PATH)}"
: "${MYSQL_DATABASE:=im_db}"
: "${MINIO_BUCKET:=im-files}"
: "${LOCAL_UPLOAD_PATH:=/opt/linghui-im/data/upload}"

if [[ "${MINIO_BUCKET}" != "im-files" ]]; then
  echo "This migration is restricted to the im-files bucket." >&2
  exit 1
fi

active_uploads="$(
  docker exec "${mysql_container}" sh -lc \
    'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql -uroot --batch --skip-column-names "$MYSQL_DATABASE" -e "SELECT COUNT(*) FROM im_file_upload WHERE status = '\''UPLOADING'\'';"'
)"
if [[ "${active_uploads}" != "0" ]]; then
  echo "Refusing migration while ${active_uploads} upload task(s) are active." >&2
  exit 1
fi

timestamp="$(date +%Y%m%d-%H%M%S)"
report_dir="${report_root}/minio-migration-${timestamp}"
install -d -m 0700 "${report_dir}"
manifest="${report_dir}/local-files.tsv"
missing="${report_dir}/missing-files.tsv"
migrated="${report_dir}/migrated-files.tsv"
: >"${missing}"
: >"${migrated}"

docker exec "${mysql_container}" sh -lc \
  'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql -uroot --batch --skip-column-names "$MYSQL_DATABASE" -e "SELECT id, object_key, file_size, COALESCE(sha256, '\'''\'' ) FROM im_file WHERE storage_type = '\''local'\'' AND status = '\''AVAILABLE'\'' ORDER BY id;"' \
  >"${manifest}"

tab="$(printf '\t')"
while IFS="${tab}" read -r file_id object_key expected_size expected_sha; do
  [[ -n "${file_id}" ]] || continue
  if [[ ! "${file_id}" =~ ^[0-9]+$ ]]; then
    echo "Unsafe file id: ${file_id}" >&2
    exit 1
  fi
  if [[ "${object_key}" == /* || "${object_key}" == *"\\"* || "/${object_key}/" == *"/../"* || "/${object_key}/" == *"/./"* ]]; then
    echo "Unsafe object key for file ${file_id}: ${object_key}" >&2
    exit 1
  fi

  source_file="${LOCAL_UPLOAD_PATH}/${object_key}"
  if [[ -L "${source_file}" || ! -f "${source_file}" ]]; then
    printf '%s\t%s\t%s\n' "${file_id}" "${object_key}" "source file missing or symlink" >>"${missing}"
    continue
  fi

  actual_size="$(wc -c <"${source_file}" | tr -d ' ')"
  actual_sha="$(sha256sum "${source_file}" | awk '{print $1}')"
  if [[ "${actual_size}" != "${expected_size}" ]]; then
    printf '%s\t%s\t%s\n' "${file_id}" "${object_key}" "size mismatch" >>"${missing}"
    continue
  fi
  if [[ -n "${expected_sha}" && "${actual_sha}" != "${expected_sha}" ]]; then
    printf '%s\t%s\t%s\n' "${file_id}" "${object_key}" "sha256 mismatch" >>"${missing}"
    continue
  fi

  remote_sha="$(
    docker compose --env-file "${env_file}" -f "${compose_file}" --profile ops run --rm --no-deps \
      -e "OBJECT_KEY=${object_key}" \
      -v "${LOCAL_UPLOAD_PATH}:/source:ro" \
      --entrypoint /bin/sh minio-tools -c '
        set -eu
        config_dir="$(mktemp -d)"
        trap '\''rm -rf "${config_dir}"'\'' EXIT
        export MC_CONFIG_DIR="${config_dir}"
        mc alias set app "${MINIO_ENDPOINT}" "${MINIO_ACCESS_KEY}" "${MINIO_SECRET_KEY}" --api S3v4 >/dev/null
        mc cp --quiet "/source/${OBJECT_KEY}" "app/${MINIO_BUCKET}/${OBJECT_KEY}"
        mc cat "app/${MINIO_BUCKET}/${OBJECT_KEY}" | sha256sum | awk '\''{print $1}'\''
      ' </dev/null | tail -n 1
  )"
  if [[ "${remote_sha}" != "${actual_sha}" ]]; then
    printf '%s\t%s\t%s\n' "${file_id}" "${object_key}" "remote sha256 mismatch" >>"${missing}"
    continue
  fi

  migration_sql="UPDATE im_file SET storage_type = 'minio', bucket = '${MINIO_BUCKET}' WHERE id = ${file_id} AND storage_type = 'local' AND status = 'AVAILABLE';"
  docker exec -e "MIGRATION_SQL=${migration_sql}" "${mysql_container}" sh -lc \
    'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql -uroot "$MYSQL_DATABASE" -e "$MIGRATION_SQL"'
  printf '%s\t%s\t%s\t%s\n' "${file_id}" "${object_key}" "${actual_size}" "${actual_sha}" >>"${migrated}"
done <"${manifest}"

echo "Migration report: ${report_dir}"
echo "Migrated objects: $(wc -l <"${migrated}" | tr -d ' ')"
echo "Unresolved objects: $(wc -l <"${missing}" | tr -d ' ')"

if [ -s "${missing}" ]; then
  echo "Review missing-files.tsv and restore from backup before marking records BLOCKED." >&2
  exit 2
fi
