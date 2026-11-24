# Security overview

| Area | Implementation |
| --- | --- |
| Passwords | Argon2id (19 MiB, t=2, p=1). Policy: ≥ 12 chars, 3 of 4 character classes, must not contain the email name. No default accounts; first admin created via CLI. |
| Sessions | 15-minute access JWT (HS256) in an HttpOnly, SameSite=Lax, Secure cookie. Opaque refresh token (only its SHA-256 hash is stored) scoped to `/api/v1/auth`, rotated on every use; replaying a rotated token revokes the whole session family. Every request re-checks the session row, so logout/deactivation is immediate. |
| CSRF | Double-submit token (`asva_csrf` cookie ↔ `X-CSRF-Token` header) on all cookie-authenticated unsafe requests, plus an Origin allow-list check. |
| Brute force | Per-IP rate limits (login 5/min, forms 3–5 per 10 min, global 300/min) and progressive account lockout (15 min after 5 failures, doubling, max 24 h). Generic "Invalid email or password" responses; timing equalised for unknown accounts. |
| Password reset / invites | 32-byte single-use tokens stored hashed, 30-minute (reset) / 72-hour (invite) expiry; the forgot-password response never reveals whether an account exists. Completing a reset revokes all sessions. |
| Authorization | Deny-by-default global guard; permission keys checked server-side on every admin endpoint. The UI hides controls only for convenience. Safeguards prevent removing the last administrator or the Administrator role's core permissions. |
| Client portal | A separate identity domain, not a CMS role: its own tables (`ClientUser`/`ClientSession`/`ClientAuthToken`), cookies (`asva_client_*`), CSRF header (`X-Client-CSRF-Token`), JWT audience (`asva-client`) and guard. An admin session cannot satisfy a `/client/*` route, nor a client session anything else. Sessions re-check the account status on every request, so suspending an organisation signs out all of its users. Capability keys (`site.view`, `panel.launch`, `credentials.reveal`, …) are a vocabulary disjoint from admin permission keys, and a per-site grant can only narrow a role, never widen it. |
| Hosting credentials | Stored as AES-256-GCM ciphertext under a dedicated `CLIENT_SECRET_ENCRYPTION_KEY`, bound by AAD to the site id and field name so a value cannot be moved between rows. Write-only through the API: no read endpoint selects the ciphertext, and responses carry only "is set" booleans. Where WHM is configured the client gets a one-time `create_user_session` URL and the password is never involved at all. A reveal needs the owner-only capability, a re-entry of the client's password, and is rate limited (5 / 15 min) and written to `PanelAccessLog` with actor, IP, time and reason. Staff writing a credential needs `client-secrets.manage`, which the seeded Client Success role deliberately lacks. |
| Input validation | Shared Zod schemas validate every body/query on the server; unknown fields are stripped. Prisma parameterises all queries (the few raw queries use tagged templates). |
| XSS | Rich text is sanitised with an allow-list on save (API) and again on render (web). No SVG uploads. Links restricted to http(s)/mailto/tel/site paths; `javascript:` and `data:` blocked in navigation, redirects and content. JSON-LD output is escaped. |
| Uploads | Allow-listed extensions, verified by magic bytes; size limits per type; images re-encoded (strips EXIF/GPS); server-generated storage keys; private files (resumes, attachments) only via permission-checked, audited downloads with `Content-Disposition: attachment`, `nosniff` and a sandboxing CSP. |
| Spam | Honeypot field, minimum fill time, duplicate-content detection, rate limits, optional Cloudflare Turnstile. |
| Headers | Helmet on the API (CSP, HSTS in production, frame-ancestors none); Next.js sends `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy`, `Permissions-Policy`, HSTS in production, and `X-Robots-Tag: noindex` + `no-store` for `/admin`. |
| CORS | Restricted to `FRONTEND_URL` and `CORS_ORIGINS`, credentials enabled only for those origins. |
| Privacy | IP addresses stored only as keyed HMACs on public submissions; consent timestamps recorded; configurable retention purges; internal notes and private settings are never returned by public endpoints. |
| Audit | Logins (success/failure/lockout), refresh-token reuse, user/role changes, publication changes, deletions, settings changes, lead status changes, exports and resume downloads. Metadata is scrubbed of password/token/secret keys. |
| Secrets | Only via environment variables; `.env` is git-ignored; production refuses placeholder secrets and insecure cookies. Nothing secret is stored in site settings or `NEXT_PUBLIC_*`. |
| Dependencies | `npm run audit:deps` (also in CI). At the time of writing: 0 known vulnerabilities in production dependencies (multer pinned to ≥ 2.5.0 via `overrides`). |
| Logging | Structured JSON (pino) with request IDs; cookies, authorization and CSRF headers are redacted. Unexpected errors are logged in full but returned to clients as a generic message. |

## Reporting

Report suspected vulnerabilities privately to the site administrator (configure a `security@` address and consider publishing `/.well-known/security.txt`).

## Operational recommendations

- Put the site behind a CDN/WAF (e.g. Cloudflare) for TLS, DDoS protection and edge rate limiting.
- Keep the database on a private network; use a least-privilege database user for the API.
- Rotate `JWT_ACCESS_SECRET` (signs out both admins and portal clients, whose key is derived from it) and SMTP/storage keys periodically.
- Back up `CLIENT_SECRET_ENCRYPTION_KEY` separately from the database: a dump restored without it leaves stored panel credentials unreadable. Rotating it means re-entering each credential, so prefer WHM API tokens (revocable at the host) to stored passwords.
- Review `PanelAccessLog` (Admin → Clients → a website → Access log) alongside the audit log.
- Review audit logs and the email log regularly; run `npm run audit:deps` and update dependencies monthly.
