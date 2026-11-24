# ASVA Innovation Lab — Project Guide

A newcomer's orientation: what this project is, where everything lives, and what happens after
what. Read this first, then [ARCHITECTURE.md](ARCHITECTURE.md) for the engineering detail behind
each decision.

---

## 1. What this project actually is

Three products sharing one codebase and one database:

| # | Product | Who uses it | Where |
| --- | --- | --- | --- |
| 1 | **Public marketing website** | Anyone on the internet | `asva.com/` |
| 2 | **Admin CMS** | ASVA staff | `asva.com/admin` |
| 3 | **Client portal** | ASVA's paying clients | `asva.com/client` |

The thread connecting them: a visitor discovers ASVA on the **public website** and submits a
project enquiry. ASVA staff work that enquiry in the **admin CMS** and build the client a website.
Once it's live, the client logs into the **client portal** to reach their own hosting control
panel. One business, three audiences, three permission systems.

Everything the public sees is editable in the CMS — pages, services, team, FAQs, testimonials,
navigation, SEO. Nothing is hardcoded.

---

## 2. The three-piece shape

```
                     ┌──────────────────────────────┐
  Browser ──────────►│   apps/web   (Next.js)       │
                     │   public site / admin / portal│
                     └──────────┬───────────────────┘
                                │  rewrites /api/v1/* (same origin → first-party cookies)
                                ▼
                     ┌──────────────────────────────┐
                     │   apps/api   (NestJS)        │──► PostgreSQL  (via Prisma)
                     │   all business logic + auth  │──► Object storage (local dev / S3 prod)
                     └──────────┬───────────────────┘──► Email (Resend or SMTP)
                                │
                                │  "content changed!" webhook
                                └──► POST /api/revalidate on apps/web
                     ┌──────────────────────────────┐
                     │ packages/shared              │ ◄── imported by BOTH apps
                     │ Zod schemas, enums, rules    │
                     └──────────────────────────────┘
```

**Three rules that explain most of the design:**

1. **The browser never talks to the API directly.** Next.js rewrites `/api/v1/*` to the API, so
   auth cookies are first-party, `HttpOnly` and `SameSite=Lax`. No CORS in the browser path.
2. **The API is the only authority.** The web app's `proxy.ts` redirects signed-out users away
   from `/admin`, but that is *cosmetic*. Every real permission check happens in the API. You could
   delete the frontend guard and nothing would become insecure.
3. **Validation rules live in exactly one place.** `packages/shared` holds the Zod schemas both
   apps import — the API validates requests with them, the web app validates forms with them. A
   rule can never drift between client and server.

---

## 3. Folder-by-folder

### Root

| Path | What it is |
| --- | --- |
| `package.json` | npm **workspaces** root. Orchestrating scripts (`dev`, `build`, `test`) live here and fan out to the workspaces. |
| `apps/` | The two deployable applications. |
| `packages/shared/` | Code both apps import. |
| `docs/` | This guide, plus architecture, deployment, security, client portal. |
| `infra/render-keepalive/` | A tiny Cloudflare Worker that pings the API so a free-tier host doesn't idle to sleep. Not part of either app. |
| `docker-compose.yml` | Local PostgreSQL (and mail catcher) for development. |
| `.env` | Real secrets. **Gitignored — never committed.** |
| `.env.example` | The documented template. Every variable the apps read is listed here. |

### `packages/shared/` — the contract

Build it first; both apps depend on its compiled output.

| File | Holds |
| --- | --- |
| `schemas/` | Zod schemas per domain: `auth`, `content`, `forms`, `settings`, `client-portal`, `common`. The single source of truth for "what is a valid X". |
| `enums.ts` | Status vocabularies (`LeadStatus`, `ContentStatus`, site statuses…) plus their human labels. |
| `permissions.ts` | **Admin** permission keys (`services.manage`, `inquiries.export`…) and the seeded staff roles. |
| `client-portal.ts` | **Client** capability keys and the `OWNER`/`MANAGER`/`VIEWER` roles. Deliberately a separate vocabulary from `permissions.ts` so a guard can never confuse the two. |
| `workflow.ts` | Legal state transitions (e.g. which lead statuses may follow which). |
| `defaults.ts` | Default content used when seeding a fresh database. |

### `apps/api/` — NestJS, all the logic

| Path | What it is |
| --- | --- |
| `prisma/schema.prisma` | **The database definition.** Every table. Start here when you want to understand the data. |
| `prisma/migrations/` | Ordered SQL migration history. Never edit an applied one. |
| `prisma/seed.ts`, `seed-content.ts` | Populate a fresh DB with roles, permissions and starter content. |
| `src/main.ts`, `app.module.ts` | Boot and module wiring. |
| `src/config/env.ts` | **Every environment variable, validated with Zod at startup.** Misconfiguration crashes the boot with a clear message instead of failing mysteriously later. |
| `src/common/` | Guards, decorators, interceptors, the exception filter — the cross-cutting machinery. |
| `src/auth/` | Staff login, JWT issuance, refresh rotation, lockout. |
| `src/client-portal/` | The **entire** client portal backend: its own auth, guards, cookies, cPanel/WHM integration, encryption. |
| `src/email/` | The outbox: queue a message, a scheduler delivers it with retries. |
| `src/scheduler/` | Cron jobs, each wrapped in a Postgres advisory lock so multiple API instances can't double-run one. |
| `src/retention/` | Scheduled deletion of old personal data. |
| `src/revalidation/` | Calls the web app's webhook when content changes, so the public site refreshes. |
| `src/media/` | Uploads, validated by **magic bytes** not file extension. SVG and executables rejected. |
| `src/generated/` | **Generated** Prisma client. Gitignored; recreated by `npm run db:generate`. Never edit. |
| *content modules* | `pages`, `services`, `technologies`, `team`, `faqs`, `testimonials`, `navigation`, `settings`, `redirects`, `seo` — one per content type, same CRUD shape. |
| *business modules* | `inquiries`, `contact` (project enquiries), `careers` (jobs/applications/interviews), `newsletter`, `dashboard`, `audit`, `users`, `health`. |
| `scripts/` | `create-admin.ts` (the first staff login — no default credentials ship), `create-client.ts` (portal account without email), `send-test-email.ts`. |

Each module folder is self-similar: a `*.module.ts`, a `*.service.ts` (logic), a `*.controller.ts`
(HTTP routes), sometimes tests. Learn one and you can read them all.

### `apps/web/` — Next.js, all the UI

| Path | What it is |
| --- | --- |
| `app/(public)/` | The marketing site, **server-rendered**: `about`, `services`, `technologies`, `careers`, `contact`, `faq`, `courses`, `tech-classes`, `start-a-project`, `newsletter`, plus `[slug]` for CMS-authored pages. |
| `app/admin/(cms)/` | The staff CMS, **client-rendered**, ~22 sections mirroring the API modules (`pages`, `services`, `inquiries`, `clients`, `users`, `roles`, `audit-logs`, `email-log`, `media`…). |
| `app/client/` | The client portal: `(auth)` for login/invite/reset, `(portal)` for the signed-in site list, site detail, support, profile. |
| `app/api/revalidate/` | The webhook the API calls to refresh cached public pages. |
| `components/ui/` | Design-system primitives (shadcn/Radix style) — buttons, dialogs, tables. |
| `components/site/`, `brand/` | Public-site pieces (header, footer, hero). |
| `components/admin/` | CMS screens. |
| `components/client/` | Portal screens (`sites`, `panels`, `auth-forms`, `shell`). |
| `components/forms/` | Shared form building blocks. |
| `lib/api/` | Typed fetch wrappers — the only place the frontend knows API URLs. |
| `lib/` | `seo.ts`, `sanitize.ts`, `icons.ts`, `utils.ts` and friends. |
| `proxy.ts` | Cosmetic route protection (see rule 2 above). |
| `public/` | Static images and fonts. |
| `e2e/`, `test/` | Playwright end-to-end and unit tests. |

**Route groups explained:** a folder in parentheses like `(public)` or `(cms)` groups routes so
they can share a layout **without** adding a URL segment. `app/(public)/about/page.tsx` serves
`/about`, not `/public/about`.

---

## 4. Workflows — what happens after what

### A. A visitor reads a page

```
Visitor → Next.js server component → fetch API (cached, tagged) → PostgreSQL → HTML
```

Public queries always filter `status = PUBLISHED AND publishedAt <= now()`, so drafts and
future-dated content can never leak.

### B. Staff edit content → the public site updates

```
1. Admin edits a service in /admin and saves
2. Browser → /api/v1/services/:id (cookie + CSRF token)
3. API: AuthGuard → PermissionsGuard (services.manage) → CsrfGuard → validate (shared Zod) → write
4. API writes an AuditLog row (who, what, when, before→after)
5. API calls POST /api/revalidate on the web app with the affected cache tags
6. Next.js drops those cached pages; the next visitor gets fresh HTML — within seconds
```

A timed revalidation is the fallback if the webhook is ever missed. Content can also be
`SCHEDULED`, in which case a cron job publishes it at the appointed minute.

### C. A project enquiry → a paying client → portal access

This is the backbone of the business. **It crosses two systems — sales and portal — joined by the conversion step.**

```
SALES (ProjectInquiry)
1. Visitor submits /start-a-project
     → rate-limited, Turnstile-checked, validated, stored
     → confirmation email to visitor + notification to staff, both via the outbox
2. Staff work it in /admin/inquiries:
     NEW → CONTACTED → QUALIFIED → PROPOSAL_SENT → WON
     every note and status change recorded (InquiryNote / InquiryActivity)

──── ASVA designs and builds the website, hosts it on cPanel ────

PROVISIONING — one click, on the won inquiry in /admin/inquiries
3. "Convert to client" → ONE transaction creates all three:
     • the ClientAccount    (contact details taken from the lead, linked back by inquiryId)
     • its first ClientSite (domain + environment + status, default BUILDING)
     • an OWNER ClientUser  (so the client can invite their own colleagues)
   ...then emails the invitation. Only a WON lead converts, and only once.
4. Add cPanel access to the site — WHM SSO credentials, or a plain https panelUrl
5. Invite any further users      — email + role (OWNER / MANAGER / VIEWER)

CLIENT ACCESS
7. Invite email → /client/accept-invite → client sets their OWN password
     (ASVA never knows it; only an Argon2id hash is stored; link is single-use + expiring)
8. Later: /client/login
9. Sees only their own account's sites
10. Clicks "Open control panel":
      • SSO path → API calls WHM create_user_session server-side
                 → returns a ONE-TIME URL (~5 min) → client lands inside cPanel,
                   having never seen a password
      • Fallback → redirect to panelUrl; an OWNER may first reveal stored credentials
                   (re-enter own password, 5 per 15 min, fully audited)
11. Every launch and reveal → PanelAccessLog, readable by admin per site
```

### D. Anyone logs in (same shape for staff and clients, separate tables)

```
Credentials → Argon2id verify → on success: short-lived access JWT (15 min, HttpOnly cookie)
                                          + opaque refresh token (stored only as SHA-256 hash)
            → on failure: progressive lockout (5 tries → 15 min, doubling, capped 24 h)
Access token expires → refresh endpoint ROTATES the token
Rotated token replayed → the whole token family is revoked (contains a stolen cookie)
Every request re-reads the session row → logout and deactivation take effect instantly
```

Staff use `asva_at`/`asva_rt` with audience `asva-admin`; clients use
`asva_client_at`/`asva_client_rt` with audience `asva-client`. The portal's signing key is derived
from the admin secret, so **an admin token can never verify as a client token** and no extra
secret has to be deployed.

### E. An email is sent (never lost, never duplicated)

```
Something happens → write a row to EmailMessage (PENDING) → the user's request returns immediately
Cron (every 30 s) → claim pending → send via Resend (or SMTP) → SENT + provider message id
   transient failure (5xx, network, rate limit) → retry with exponential back-off, max 5
   permanent failure (bad address, unverified domain, revoked key) → FAILED at once, with the reason
   no transport configured → SKIPPED + warning
```

Two guarantees worth internalising: a unique `dedupeKey` makes delivery **idempotent** (a
double-submit can't send two copies), and the system **never marks a message `SENT` unless the
provider returned an id**. Form submissions are stored independently of email, so a mail outage
never loses a lead.

### F. Background jobs

Four cron jobs, each holding a Postgres advisory lock so two API instances can't both run it:
publish scheduled content (1 min) · deliver the email outbox (30 s) · purge old personal data
(daily) · clean expired sessions and tokens (hourly).

---

## 5. Running it

```bash
docker compose up -d        # PostgreSQL
cp .env.example .env        # then fill in the values
npm install
npm run db:migrate          # create the schema
npm run db:seed             # roles, permissions, starter content
npm run admin:create        # your first staff login — nothing ships with default credentials
npm run dev                 # shared + api + web together
```

Then: public site `http://localhost:3000`, CMS `/admin`, portal `/client`, API docs
`http://localhost:4000/api/docs`.

| Command | Does |
| --- | --- |
| `npm run dev` | Builds shared, then runs all three in watch mode. |
| `npm run typecheck` | TypeScript across all workspaces. |
| `npm test` | Shared + API + web suites. |
| `npm run db:migrate` | Create and apply a migration in development. |
| `npm run db:migrate:deploy` | Apply existing migrations in production — an explicit release step, never on boot. |
| `npm run client:create` | Create a portal account without needing email configured. |

**Order matters:** `packages/shared` must compile before either app, because both import its
build output. That's why every script starts with `build:shared`.

---

## 6. Where to start reading

- **Understand the data** → `apps/api/prisma/schema.prisma`
- **Understand the rules** → `packages/shared/src/`
- **Understand a feature end to end** → pick a name (say `services`) and read
  `apps/api/src/services/` then `apps/web/app/admin/(cms)/services/`
- **Understand security** → [SECURITY.md](SECURITY.md), `apps/api/src/common/` (the guards)
- **Understand the portal** → [CLIENT-PORTAL.md](CLIENT-PORTAL.md)
- **Deploy it** → [DEPLOYMENT.md](DEPLOYMENT.md)

### Things that will trip you up

1. `apps/api/src/generated/` is generated. Edits are erased by `db:generate`.
2. `packages/shared` must be rebuilt after you change it, or the apps compile against stale types.
3. Admin **permissions** and client **capabilities** are different vocabularies. Don't mix them.
4. Panel secrets are **write-only** through the API. No read endpoint returns them — admin
   responses carry only `hasStoredPassword` / `panelSsoReady` booleans.
5. Rotating `CLIENT_SECRET_ENCRYPTION_KEY` invalidates every stored panel secret. Back it up
   separately from the database.
6. A passing test run prints several `Failed to decrypt a stored client credential` lines — the
   crypto tests feed tampered ciphertext on purpose. Expected.
7. Never run `git clean -xd` here: it would delete `.env` and `apps/api/storage/` (uploaded media).
