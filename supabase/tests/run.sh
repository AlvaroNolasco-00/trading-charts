#!/bin/sh
# Checks the migrations' access rules in a throwaway local database.
set -eu
cd "$(dirname "$0")/.."
db="oc_test_$$"
# Roles belong to the whole server: drop afterwards only those added here.
have() { psql -AtX -d postgres -c "select 1 from pg_roles where rolname = '$1'"; }
added=""
for role in anon authenticated service_role; do [ -n "$(have $role)" ] || added="$added $role"; done
clean() { dropdb "$db"; for role in $added; do dropuser "$role"; done; }
createdb "$db"
trap clean EXIT
run() { psql -qX -v ON_ERROR_STOP=1 -o /dev/null -d "$db" -f "$1"; }
run tests/setup.sql
# Twice, because they must be safe to run again.
for pass in 1 2; do for file in migrations/*.sql; do run "$file"; done; done
for file in tests/*.sql; do [ "$file" = tests/setup.sql ] || run "$file"; done
echo "Access rules OK"
