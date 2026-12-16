# WorkPilot

A task and project tool for one company's team: about 10–15 people now, with
room for 30–50. People sign in, see their own work, and managers see the
whole team's progress. Open source under [Apache-2.0](LICENSE); contributions
welcome (see [CONTRIBUTING.md](CONTRIBUTING.md)).

## What it does

- **Roles:** Owner, Admin, Manager and Employee in a workspace, plus a
  platform Super Admin. Exact rules:
  [docs/roles-and-permissions.md](docs/roles-and-permissions.md).
- **Projects and tasks:**
  - task status, priority, assigned team member, and due dates
  - list, board and calendar views
  - each project as a board or list, with its progress by status
  - quick create from any page ("N", or "+" on phones) and search (Ctrl+K)
  - checklists, labels, comments with @mentions, file attachments
- **For each person:** Today (their work by urgency, or their team's reviews and open work, with a weekly calendar), and an Inbox for mentions, assignments and reviews.
- **For managers:** reports (workload, completion per week, project health,
  overdue work), the activity feed, and CSV exports (admins and owners).
- **Team:** everyone's open work, departments and job titles, invitations by link
  (email optional), suspension, and leaving or handing over a workspace.
- **Operations:** a Super Admin console with an append-only audit log, a
  health check, and backup and restore scripts.

## How it's built

| Piece | Technology |
|---|---|
| Web app | Next.js 16 (App Router, Server Components and Server Actions), React 19, Tailwind CSS 4 |
| Database | Supabase Postgres 17 through Drizzle ORM and postgres.js |
| Sign-in | Supabase Auth (email and password, PKCE, `token_hash` email links) |
| Files | Supabase Storage, private bucket, short-lived signed URLs |
| Email | Resend (prepared; off until `EMAIL_PROVIDER=resend`) |
| Hosting | Railway (`railway.json`) |

**Security model:**
- **Two layers:** every rule is enforced twice, by the app
  (`src/lib/auth/permissions.ts`) and by Postgres row-level security,
  triggers and column grants. The app runs workspace queries as the signed-in
  user (`withRls` in `src/db/rls.ts`), so a hand-crafted request gets the same
  answer as the UI.
- **No key that bypasses RLS:** there's no service-role key anywhere, and the
  Data API is disabled.
- **Immediate revocation:** every request checks the session is still live,
  so sign-out everywhere and suspensions take effect at once.

## Running it locally

1. Node.js 20.9 or later (tested on 24).
2. `npm install`
3. Copy `.env.example` to `.env.local` and fill in the **development**
   Supabase project's values. Never commit it, and never name a file
   `.env.production.local`: the build refuses to run if one exists.
4. `npm run dev`, then open <http://localhost:3000>.

**Demo data** (development only):
```
node scripts/db/seed-demo.mjs --reset
```
This creates the fictional "Larkspur Document Services" workspace, with
accounts for every role.

## Tests and checks

| Command | What |
|---|---|
| `npm test` | Unit tests |
| `npm run test:integration` | Integration tests against the development database (marked fixtures, removed afterwards) |
| `npm run db:test-rls` | Database security: 504 RLS cases, always rolled back |
| `npm run db:audit` | Schema audit (RLS on every table, grants, functions, indexes) |
| `npm run test:e2e` | Browser tests with Playwright and Microsoft Edge, including accessibility and layout |
| `npx tsc --noEmit` and `npm run lint` | Types and lint |

## Database changes

Migrations live in `drizzle/`. Each one has a proposal and a rollback in
`docs/proposals/`, is rehearsed in a rolled-back transaction, and is applied
only with the maintainers' explicit approval.

## Documents

- [Roles and permissions](docs/roles-and-permissions.md)
- [Contributing](CONTRIBUTING.md) and [security policy](SECURITY.md)
