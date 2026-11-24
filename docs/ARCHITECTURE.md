# Architecture — Asva Innovation Lab website & CMS

## Overview

```
Browser ──► Next.js (apps/web)  ──rewrite /api/v1/* ──► NestJS API (apps/api) ──► PostgreSQL
               │  SSR/ISR fetches (API_INTERNAL_URL)        │
               │◄── on-demand revalidation webhook ─────────┤
                                                            ├──► Object storage (local disk in dev, S3-compatible in prod)
                                                            └──► SMTP (email outbox with retries)
```

* **npm workspaces monorepo**: `apps/web`, `apps/api`, `packages/shared`.
* `packages/shared` holds the single source of truth for Zod validation schemas, enums,
  permission keys, role definitions, lead-status transitions and reserved slugs. Both the
  API (request validation) and the web app (form validation) import it, so business rules
  are not duplicated.

## Frontend (apps/web)

* Next.js App Router, React 19, TypeScript strict, Tailwind CSS v4 (design tokens in
  `app/globals.css`), shadcn/ui-style components built on Radix primitives (`components/ui`),
  Lucide icons, React Hook Form + Zod, TanStack Query (admin only), Sonner toasts, TipTap
  rich-text editor.
* `app/(public)` — server-rendered public site. Data is fetched from the API with
  `fetch(..., { next: { revalidate, tags } })`. The API calls `POST /api/revalidate` on the
  web app whenever content changes, so CMS edits show up on the site within seconds. A
  time-based revalidation acts as a fallback.
* `app/admin` — client-rendered CMS. The browser only talks to its own origin; Next.js
  rewrites `/api/v1/*` to the API, so auth cookies are first-party, `SameSite=Lax` and
  `HttpOnly`.
* `proxy.ts` redirects unauthenticated users away from `/admin` as a UX convenience only;
  **every permission check happens in the API**.

## Backend (apps/api)

NestJS (ESM), REST under `/api/v1`, Swagger at `/api/docs` (disabled in production unless
`SWAGGER_ENABLED=true`).

Modules: `auth`, `users`, `roles`, `audit`, `pages`, `services`, `technologies`,
`media`, `testimonials`, `faqs`, `team`, `inquiries`, `contact`, `careers`,
`newsletter`, `navigation`, `settings`, `redirects`, `dashboard`, `email`, `seo`, `health`,
`retention`, `revalidation`, `scheduler`, `common`, `prisma`, `config`.

Cross-cutting:

* Zod DTOs (from `@asva/shared`) validated by a global `ZodValidationPipe`, and documented in
  Swagger through `z.toJSONSchema`.
* Global `AuthGuard` (deny by default; `@Public()` opts out) → `PermissionsGuard`
  (`@RequirePermissions(...)`) → `CsrfGuard` (double-submit token on cookie-authenticated
  unsafe requests, plus an Origin check).
* `@nestjs/throttler` rate limits; stricter limits on login, password reset and public forms.
* Global exception filter → `{ error: { code, message, details? } }`; success responses are
  `{ data, meta? }`.
* Structured JSON logging with pino (`nestjs-pino`), request IDs, redaction of auth headers
  and cookies.
* `helmet`, strict CORS, body-size limits, `trust proxy`.

## Database

PostgreSQL + Prisma 7 (driver adapter `@prisma/adapter-pg`). UUID primary keys, `createdAt`
and `updatedAt` on every table, unique slugs, foreign keys with explicit `onDelete`
behaviour, and indexes on status, date and foreign-key columns. Schema:
`apps/api/prisma/schema.prisma`.

Content tables use `ContentStatus` (`DRAFT`, `SCHEDULED`, `PUBLISHED`, `ARCHIVED`) plus
`publishedAt`. Public queries always filter on `status = PUBLISHED AND publishedAt <= now()`.

## Authentication

* Argon2id password hashing, a strong-password policy, and the generic error "Invalid email
  or password".
* Short-lived access JWT (15 min, HS256, `jose`) in the `asva_at` HttpOnly cookie. An opaque
  refresh token (stored only as a SHA-256 hash) sits in the `asva_rt` cookie, scoped to
  `/api/v1/auth`.
* Refresh-token **rotation** with family tracking: reusing a rotated token revokes the whole
  family.
* Each request re-validates the session row, so logout and deactivation take effect
  immediately.
* Progressive lockout: after 5 failures the account locks for 15 min, doubling on each
  further failure (capped at 24 h). This is combined with per-IP throttling.
* Password reset and invitations use single-use, time-limited tokens (stored hashed).
  Accepting an invitation also verifies the email address.
* First admin: `npm run admin:create` (CLI). The system ships no default credentials.

## Authorization

Permission keys (e.g. `services.manage`, `inquiries.export`) are stored in the `Permission`
table and mapped to roles through `RolePermission`. Users can hold several roles. The
seeded roles are Administrator, Editor, Sales Manager, HR Manager and Client Success (see
`packages/shared/src/permissions.ts`). Adding a permission means adding a key and running
`npm run db:sync-permissions`; the guard needs no changes.

## Client portal

Clients sign in at `/client` to see the websites ASVA manages for them and to open the hosting
control panel of each one. It is a **separate identity domain** from the CMS, not a role inside
it:

| | Admin CMS | Client portal |
| --- | --- | --- |
| Table | `AdminUser` / `Session` / `AuthToken` | `ClientUser` / `ClientSession` / `ClientAuthToken` |
| Cookies | `asva_at` / `asva_rt` / `asva_csrf` | `asva_client_at` / `asva_client_rt` / `asva_client_csrf` |
| CSRF header | `x-csrf-token` | `x-client-csrf-token` |
| JWT audience | `asva-admin` | `asva-client` |
| Guard | `AuthGuard` | `ClientAuthGuard` (only on `@ClientRoute()` handlers) |
| Vocabulary | permission keys | capability keys |

`AuthGuard` steps aside for handlers marked `@ClientRoute()` and `ClientAuthGuard` acts on
nothing else, so every request is authenticated by exactly one system. The portal signing key is
derived from `JWT_ACCESS_SECRET` (`hmac(secret, 'client-portal:jwt')`), so an admin token can
never verify as a client token and no extra secret has to be deployed. Everything else — rotation
with family tracking, progressive lockout, single-use invitation and reset tokens, re-validating
the row on every request — works exactly as it does for admins, and additionally re-checks the
`ClientAccount` status, so suspending an organisation signs out all of its users at once.

### Data model

`ClientAccount` (the organisation) owns `ClientUser`s and `ClientSite`s. A site records its
domain, environment, status and how its panel is reached. `ClientSiteAccess` grants one user one
site; `PanelAccessLog` records every panel opening and credential reveal.

### Capabilities

Client roles are `OWNER`, `MANAGER` and `VIEWER`, defined in
`packages/shared/src/client-portal.ts` with capabilities (`site.view`, `panel.launch`,
`credentials.reveal`, `team.manage`, `support.request`). Owners see every site on their account;
other roles only see sites explicitly granted to them. A per-site grant can **narrow** a role but
never widen it — `effectiveCapabilities()` intersects the two, and the admin API rejects a grant
naming a capability the role does not have.

On the staff side three new permission keys gate this: `clients.manage` (accounts and users),
`client-sites.manage` (websites) and `client-secrets.manage` (stored panel credentials). The
seeded **Client Success** role holds the first two but not the third, so the people who onboard
clients are not automatically the people who hold their hosting secrets.

### Reaching the control panel

Two paths, chosen per site:

1. **One-time session (cPanel/WHM).** With a WHM host, username and API token stored, the API
   calls WHM `create_user_session` and returns the single-use, short-lived URL it gives back. The
   client's browser receives only that URL; the panel password is never involved, and the portal
   opens it in a tab opened synchronously on the click so it is not treated as a pop-up.
2. **Redirect.** Otherwise the stored `panelUrl` is returned and the client signs in normally.
   Owners may reveal the stored credentials first (see below). This covers Plesk, DirectAdmin, a
   WordPress admin and anything else without an SSO API.

### Credential handling

Panel secrets are stored as AES-256-GCM ciphertext (`SecretBox`) under
`CLIENT_SECRET_ENCRYPTION_KEY`, which must be kept and backed up separately from the database.
The payload is `v1.<iv>.<tag>.<ciphertext>` and is bound by additional authenticated data to the
site id and the field name, so a value moved between rows or columns will not decrypt. Secrets
are **write-only through the API**: no read endpoint selects the ciphertext columns, and admin
responses carry only `hasStoredPassword` / `hasWhmApiToken` / `panelSsoReady` booleans.

Revealing a stored credential to a client is guarded four ways: the `credentials.reveal`
capability (owners only), a re-entry of the client's own portal password, a tight rate limit
(5 per 15 minutes), and a `PanelAccessLog` entry naming who looked, when, from which IP and why.

Setting `CLIENT_PORTAL_ENABLED=false` makes every `/client/*` route answer 404, so the feature
can be shipped dark.

## Media storage

The `StorageProvider` interface has two implementations: `local` (outside the web root, dev
only) and `s3` (any S3-compatible service: AWS S3, Cloudflare R2, DigitalOcean Spaces,
MinIO). Files are validated by magic bytes (`file-type`), extension allow-list and size.
SVG and executables are rejected. Resumes and inquiry attachments are stored with `PRIVATE`
visibility and can only be downloaded through permission-checked endpoints.

## Email

An outbox pattern: emails are written to `EmailMessage` and a scheduler sends them with
exponential back-off (max 5 attempts). Submissions are stored independently of email
delivery, and the system never reports an email as sent when it was not.

Delivery goes through one of two transports, chosen in `createMailer` (`email/mailer.ts`):
**Resend**'s HTTP API when `RESEND_API_KEY` is set, otherwise **SMTP** via Nodemailer (used
for local Mailpit and self-hosted relays). Both need a sender address — `MAIL_FROM`, or the
legacy `EMAIL_FROM`. With neither a transport nor a sender, messages are marked `SKIPPED`
and a warning is logged.

Failures are classified rather than blindly retried. A `MailDeliveryError` marked
`permanent` — a malformed recipient, an unverified sending domain, a revoked key, any 4xx
other than 408/429 — fails the message immediately so the reason reaches the admin panel
instead of sitting `PENDING` through five back-offs. Transient faults (5xx, network errors)
retry, and a Resend rate limit retries after the provider's back-off. Resend reports API
errors in the response body instead of throwing, so the body is checked and a message is
only recorded `SENT` once a provider message id comes back; that id is stored in
`providerMessageId` alongside the `provider` that handled it. Sends are paced to stay inside
Resend's 2 requests/second default.

`EmailMessage.dedupeKey` is unique and makes delivery idempotent: a retried request or a
duplicated submission re-uses the same key, so the second enqueue is dropped instead of
sending a second copy. Candidate-facing mail also carries `applicationId`, which is what
drives the per-application delivery panel in the admin. A message that ended `FAILED` (or
`SKIPPED`) can be re-queued by an admin with `email.retry`; `SENT` messages cannot.

## Interview scheduling

A shortlisted candidate gets one `Interview` row (unique per application). Each change
archives the outgoing details to `InterviewRevision` and increments `version`, so previous
schedules stay auditable. The schedule, the `INTERVIEW` status change and the audit entry are
written in a single transaction; the invitation is only enqueued after it commits, keyed by
`interview.invitation:<applicationId>:v<version>`. Re-saving an unchanged schedule is a no-op.

`scheduledAt` is a UTC instant and `timezone` records the wall clock the admin typed
(default `Asia/Kathmandu`), so times render identically wherever the API runs. The conversion
lives in `@asva/shared` (`zonedTimeToUtc` / `utcToZonedParts`) and is shared by both apps.

## Background jobs

`@nestjs/schedule` cron jobs, each guarded by a PostgreSQL advisory lock so that multiple API
instances never run the same job twice:

* publish scheduled pages and services (every minute)
* email outbox delivery (every 30 s)
* data retention purge (daily)
* expired session/token cleanup (hourly)

## Deployment

* Web: any Node host for Next.js (Vercel, Render, Railway, a VPS with Docker).
* API: any Node host or container (Render, Railway, Fly.io, ECS, a VPS).
* DB: managed PostgreSQL.
* Media: S3-compatible bucket.

Migrations run as an explicit release step (`npm run db:migrate:deploy`) and never on app
startup. See `docs/DEPLOYMENT.md`.
