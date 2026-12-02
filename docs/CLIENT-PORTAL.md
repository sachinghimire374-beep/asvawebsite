# ASVA Client Portal

The client portal lets a client sign in at `/client` and reach the hosting control panel for the
website ASVA built for them — without ASVA ever emailing a cPanel password around.

It is a **separate identity system** from the admin CMS. A client holds a `ClientUser` account with
its own cookies, its own guards and its own capability vocabulary; an admin session can never be
presented to a client route, nor the other way round.

- Client portal: `apps/web/app/client/`, API under `/api/v1/client`
- Admin management: `apps/web/app/admin/(cms)/clients/`, API under `/api/v1/admin/clients`
- Server code: `apps/api/src/client-portal/`
- Authorization model: `packages/shared/src/client-portal.ts`

## 0. Three portals, three kinds of account

| Portal | Path | Who signs in | What it is for |
| --- | --- | --- | --- |
| Admin CMS | `/admin` | ASVA staff (`AdminUser`) | Running the ASVA website: pages, services, inquiries, contact submissions, newsletter, careers, settings — and onboarding client accounts. |
| Client Manager portal | `/client-manager` | ASVA client managers (`AdminUser`) | Managing the client accounts and websites **assigned to that manager**, from the ASVA website itself. |
| Client portal | `/client` | the client (`ClientUser`) | Reaching the hosting panel for their own website. |

The client portal is a separate identity system (its own table, cookies and guards), as described
below. The Admin CMS and the Client Manager portal share the `AdminUser` table, but they are
**separate accounts, not two views of one account**:

- An Admin CMS account — Administrator included — cannot sign in at `/client-manager/login` and
  cannot call `/api/v1/client-manager/*`.
- A Client Manager account cannot sign in at `/admin/login` and cannot call the admin endpoints.

This is enforced in four places, all keyed off the single `assigned-clients.manage` permission
(`portalFor()` / `canUsePortal()` in `packages/shared/src/permissions.ts`):

1. **Role defaults** — `ADMINISTRATOR` is granted `ADMIN_PORTAL_PERMISSIONS`, which deliberately
   excludes `assigned-clients.manage`. `CLIENT_MANAGER` holds that permission and nothing else.
2. **Login** — `POST /api/v1/auth/login` takes a `portal` field (`admin` | `client-manager`) and
   returns `403 WRONG_PORTAL`, with no session cookie, when the account belongs to the other one.
3. **Endpoints** — `ClientManagerController` requires `assigned-clients.manage`; every admin
   controller requires an Admin CMS permission. Neither account satisfies the other's guard.
4. **Role and user editing** — a role may not mix `assigned-clients.manage` with Admin CMS
   permissions, and a user may not hold the Client Manager role alongside an admin role
   (`400 PORTAL_CONFLICT`). `npm run db:sync-permissions` strips the overlap from databases
   seeded before this rule.

An administrator still creates client accounts and assigns each one a manager, in
`/admin/clients` — that is Admin CMS work (`clients.manage`). What an administrator cannot do is
use the Client Manager portal; that needs a separate Client Manager account.

## 1. Who sees what

A client's effective capabilities are the **intersection** of two things:

1. their role on the account (`OWNER` / `MANAGER` / `VIEWER`), and
2. an optional per-site grant (`ClientSiteAccess`), which can only ever *narrow* the role.

A per-site grant can never escalate, so a `VIEWER` cannot be promoted by a site-level record.

| Capability | Owner | Manager | Viewer |
| --- | :-: | :-: | :-: |
| `site.view` — see site, domains, environment, status | ✅ | ✅ | ✅ |
| `panel.launch` — open the hosting panel | ✅ | ✅ | — |
| `support.request` — raise a request with ASVA | ✅ | ✅ | — |
| `credentials.reveal` — reveal the stored panel login | ✅ | — | — |
| `team.manage` — invite/remove users on the account | ✅ | — | — |

Every site query is scoped to the signed-in user's account and their granted sites, so a client
cannot read another client's website by guessing an id.

## 2. Onboarding a client (invite-only, by design)

There are two routes: converting a won inquiry (fast, below) or creating the account by hand.
Either way there is **no public self-registration**, and this is deliberate. The portal's premise is "you see
the website assigned to you", so an open signup would create accounts attached to nothing and would
leak which email addresses belong to ASVA clients. Clients are always created by an administrator.

### The fast path — convert a won inquiry (recommended)

When the client came in through the website's project-enquiry form, the whole of §2 is one step.
Open the inquiry in **Admin → Inquiries**, mark it **Won**, and press **Convert to client**. Every
field is prefilled from the lead; the domain usually needs typing, since it is rarely known at
enquiry time.

`POST /api/v1/admin/clients/from-inquiry/:inquiryId` then creates, in a **single transaction**:

- the `ClientAccount`, with contact details copied from the lead and `inquiryId` pointing back to it
- its first `ClientSite` (defaulting to status `BUILDING`, so the client can be let in pre-launch)
- one `ClientUser` with role `OWNER`, so the client can invite their own colleagues

and then emails the invitation. Because it is one transaction, a failure part-way cannot leave an
account with no website or a website nobody can reach. The invitation is sent only *after* the
transaction commits, so a mail failure never promises a login for a client that was rolled back.

Two rules guard the funnel: the lead must be **`WON`**, and it can be converted **only once** —
`ClientAccount.inquiryId` is unique, and the conversion is recorded on the inquiry's own timeline as
a `CONVERTED` activity. Afterwards the inquiry page links straight to the client account.

Requires both `clients.manage` and `client-sites.manage`, because it provisions a site too. Tick
**“Don’t send the invitation email”** to get the single-use link on screen to pass on yourself.

Only cPanel access remains after this — §3.

### The manual path — Admin → Client accounts

1. **Create the account.** Admin → *Client accounts* → *New*. Organisation name, contact details.
2. **Add the website.** On the account, add a site: name, primary domain, environment, status.
3. **Configure panel access** — see §3.
4. **Invite the client's people.** Add a user with an email, name and role. The portal emails an
   invitation link; the client sets their own password via `/client/accept-invite`. ASVA never
   chooses or sees a client's portal password — only an Argon2id hash is stored.
5. **Optionally narrow per-site access** for users who should see only some sites.

Invitation and reset links are single-use, time-limited, and stored only as a hash.

### The fallback path — CLI

For a new environment's first smoke test, or a deployment with no mail provider wired up yet:

```bash
npm run client:create -- --account "Acme Ltd" --email owner@acme.com --name "Acme Owner"
```

The password is read from a hidden prompt, or from `CLIENT_PASSWORD` for non-interactive use. This
creates an owner who can sign in immediately, skipping the invitation email.

## 3. cPanel access

Two mechanisms, chosen automatically per site. SSO is strongly preferred.

### Preferred: WHM single sign-on

When a site is `CPANEL` and has `whmHost`, `whmUsername` and a stored WHM API token, the API calls
WHM's `create_user_session` server-side and returns a **one-time, short-lived URL** that logs the
visitor straight into that cPanel account. The browser only ever receives that single-use URL — the
panel password is never sent to the client, and the URL is never stored or written to a log.

Only an `https` URL on the host WHM returned is accepted, so a compromised or hostile hosting
response cannot be used to redirect a client somewhere else.

To set this up, in WHM: *Development → Manage API Tokens* → create a token for a reseller or root
account that owns the client's cPanel account. Then on the site in Admin → Client accounts, set:

- `whmHost` — the WHM hostname (the API is called on port **2087**; do not include a scheme or port)
- `whmUsername` — the WHM account the token belongs to
- WHM API token — stored encrypted, never returned by any read endpoint
- `panelUsername` — the **cPanel account** the client should be logged into

Session lifetime is capped by `PANEL_SESSION_TTL_SECONDS` (default 300s), or the shorter of that and
whatever expiry WHM itself reports.

### Fallback: secure redirect

Hosting without an SSO API — Plesk, DirectAdmin, a bare WordPress admin, or a cPanel host that won't
issue API tokens — uses the stored `panelUrl`, always `https://`. The client is redirected there and
signs in normally. An `OWNER` may first reveal the stored credentials; that action is separately
permissioned, rate-limited to 5 per 15 minutes, and audited.

If a site has neither SSO nor a `panelUrl`, the portal returns `PANEL_NOT_CONFIGURED` and tells the
client to contact ASVA rather than failing obscurely.

### How panel secrets are stored

Panel passwords and WHM API tokens are encrypted with **AES-256-GCM** under
`CLIENT_SECRET_ENCRYPTION_KEY`, bound to the site id and field name as additional authenticated
data. A ciphertext therefore cannot be moved from one site or field to another — tampering fails to
decrypt rather than silently succeeding. No read endpoint ever returns a stored secret; the only way
one leaves the server is the audited reveal flow.

## 4. Configuration

| Variable | Purpose |
| --- | --- |
| `CLIENT_PORTAL_ENABLED` | Master switch for the portal (default `true`). |
| `CLIENT_SECRET_ENCRYPTION_KEY` | AES-256-GCM key for panel secrets. **Required in production** when the portal is enabled. Generate with `openssl rand -base64 32`. |
| `PANEL_SESSION_TTL_SECONDS` | Max lifetime of an issued SSO URL. 30–3600, default 300. |

Startup validation refuses to boot a production server that enables the portal without an
encryption key, that reuses `JWT_ACCESS_SECRET` or `TOKEN_HASH_SECRET` as the encryption key, or
that runs with `COOKIE_SECURE=false`.

> **Rotating `CLIENT_SECRET_ENCRYPTION_KEY` invalidates every stored panel secret.** They must be
> re-entered in the admin UI afterwards. Site records survive; secrets do not.

## 5. Session handling

Portal cookies are named and scoped separately from the admin ones, so one browser can safely hold
both sessions and signing out of one does not touch the other.

| Cookie | Role |
| --- | --- |
| `asva_client_at` | Access token. |
| `asva_client_rt` | Refresh token, scoped to path `/api/v1/client/auth` to limit exposure. |
| `asva_client_csrf` | CSRF token, paired with the `x-client-csrf-token` header. |
| `asva_client_session` | Non-secret hint so the web app can redirect signed-out visitors. Never used for authorization. |

Refresh tokens rotate on use and are tracked as a **family**: if a token is replayed, the whole
family is revoked, which contains a stolen cookie. Only a SHA-256 hash of a refresh token is stored,
so the raw value exists solely in the browser cookie. Repeated failed logins lock an account via
`failedLoginAttempts` / `lockedUntil`.

Rate limits on the sensitive endpoints:

| Endpoint | Limit |
| --- | --- |
| `POST /client/auth/login` | 5 / min |
| `POST /client/auth/forgot-password` | 3 / 15 min |
| `POST /client/auth/reset-password`, `accept-invite`, `change-password` | 5 / 15 min |
| `POST /client/sites/:id/panel-session` | 20 / 5 min |
| `POST /client/sites/:id/credentials` | 5 / 15 min |
| `POST /client/support-requests` | 5 / 10 min |

## 6. Auditing

Every panel launch and every credential reveal is written to `PanelAccessLog` with the client user,
the site, and request metadata. Administrators read it per site at
Admin → Client accounts → *(account)* → *(site)* → *Access log*. Because launches are logged and the
SSO URL is not, the log answers "who opened this panel and when" without itself becoming a way in.

Retention is handled alongside the other sweeps in `apps/api/src/retention/`.

## 7. Tests

```bash
npm run test:unit                  # includes the portal's authorization and crypto tests
npm run test -w @asva/api          # adds test/client-portal.e2e.test.ts
```

The crypto tests deliberately feed tampered ciphertext to `SecretBox`, so a passing run still prints
several `Failed to decrypt a stored client credential` lines. That output is expected.
