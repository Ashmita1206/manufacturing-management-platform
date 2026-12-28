#!/bin/sh
# Usage: DATABASE_URL=<empty throwaway database, superuser> sh scripts/test.sh
set -e
psql "$DATABASE_URL" -q -v ON_ERROR_STOP=1 -f apps/api/prisma/migrations/0001_foundation/migration.sql -f tests/isolation.sql
