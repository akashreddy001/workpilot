# Contributing to WorkPilot

Thanks for helping. This guide keeps changes small, reviewable and safe.

## Before you start

- Pick an open issue (look for `good first issue`) or open one first, so work
  isn't duplicated. Comment on the issue to claim it.
- Reviewers for each area are listed in `.github/CODEOWNERS`.

## Set up

1. Node.js 20.9 or later.
2. Create **your own** free Supabase project. Never use a shared or production
   database, and never ask for its credentials.
3. Apply the migrations in `drizzle/` to it, copy `.env.example` to
   `.env.local` and fill in your project's values. Never commit `.env*` files.
4. `npm install`, then `npm run dev`. Optional demo data:
   `node scripts/db/seed-demo.mjs --reset`.

## Making a change

- Branch from `main`; one topic per pull request, ideally under ~400 lines.
- Run `npx tsc --noEmit`, `npm run lint` and `npm test` before pushing. Add or
  update tests for behaviour you change.
- **Database changes:** don't edit existing migrations. Propose a new one in
  your PR (migration, proposal and rollback in `docs/proposals/`); a
  maintainer reviews, rehearses and applies it. Every rule must hold in both
  the app (`src/lib/auth/permissions.ts`) and Postgres row-level security.
- Never add a Supabase service-role key or anything that bypasses RLS.

## Sign your commits (DCO)

By contributing you certify the [Developer Certificate of Origin](https://developercertificate.org/):
you wrote the change or have the right to submit it under Apache-2.0. Sign
each commit with `git commit -s`, which adds a `Signed-off-by:` line.

## Review

At least one maintainer or track lead approves each PR, and CI must pass.
Be kind and specific in reviews.
