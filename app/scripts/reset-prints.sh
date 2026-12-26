#!/bin/sh
# Wipe every print (job), uploaded part, plate and their files, keeping users,
# printers, profiles, Bambu accounts and the print history (print_runs).
# History rows stay; they just lose their link to the plate (plate_id becomes null).
#
# Run on the server, in the compose folder:  sh app/scripts/reset-prints.sh
# Pass --yes to skip the question.
set -eu
cd "$(dirname "$0")/../.."

count() {
  docker compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "
    select '"'"'prints (jobs)'"'"', count(*) from jobs
    union all select '"'"'uploaded parts'"'"', count(*) from job_parts
    union all select '"'"'plates'"'"', count(*) from plates
    union all select '"'"'history runs (kept)'"'"', count(*) from print_runs
    union all select '"'"'printers (kept)'"'"', count(*) from printers"'
}

echo "Now:"; count
docker compose exec -T app sh -c 'echo "files: $(ls /models | wc -l) models, $(ls /data/plates 2>/dev/null | wc -l) sliced plates, $(ls /data/pictures 2>/dev/null | wc -l) pictures"'

if [ "${1:-}" != "--yes" ]; then
  printf "Delete all of the prints, parts and plates above? Type DELETE: "
  read -r answer
  [ "$answer" = "DELETE" ] || { echo "Nothing changed."; exit 1; }
fi

# DELETE, not TRUNCATE: TRUNCATE plates CASCADE would also empty print_runs.
docker compose exec -T db sh -c 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "
  begin;
  delete from plate_objects;
  delete from plate_parts;
  delete from plates;
  delete from job_parts;
  delete from jobs;
  commit;"'

# The files those rows pointed at. Run pictures (history) live in /data/run-pictures and stay.
docker compose exec -T app sh -c 'find /models -mindepth 1 -maxdepth 1 -type f -delete; rm -rf /data/plates/*; find /data/pictures -mindepth 1 -maxdepth 1 -type f \( -name "part-*" -o -name "plate-*" -o -name "printer-P-*" \) -delete 2>/dev/null || true'

echo "After:"; count
docker compose restart app >/dev/null && echo "App restarted."
