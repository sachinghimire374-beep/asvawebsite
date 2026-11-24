-- Client portal: a separate identity domain (client_users / client_sessions / client_auth_tokens)
-- alongside the admin one, the websites assigned to each client account, and an access log for
-- every hosting-panel open or credential reveal. Hosting secrets are stored as AES-256-GCM
-- ciphertext in the *_encrypted columns and are never selected by a read endpoint.

CREATE TYPE "ClientAccountStatus" AS ENUM ('ACTIVE', 'SUSPENDED', 'ARCHIVED');
CREATE TYPE "ClientUserRole" AS ENUM ('OWNER', 'MANAGER', 'VIEWER');
CREATE TYPE "ClientSiteStatus" AS ENUM ('BUILDING', 'LIVE', 'MAINTENANCE', 'SUSPENDED', 'ARCHIVED');
CREATE TYPE "ClientSiteEnvironment" AS ENUM ('PRODUCTION', 'STAGING', 'DEVELOPMENT');
CREATE TYPE "ControlPanelProvider" AS ENUM ('CPANEL', 'PLESK', 'DIRECTADMIN', 'WORDPRESS', 'ASVA_CMS', 'CUSTOM');
CREATE TYPE "PanelAccessAction" AS ENUM ('SESSION_CREATED', 'SESSION_FAILED', 'CREDENTIALS_REVEALED');

CREATE TABLE "client_accounts" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "contactEmail" TEXT,
    "contactPhone" TEXT,
    "status" "ClientAccountStatus" NOT NULL DEFAULT 'ACTIVE',
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "client_accounts_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "client_accounts_slug_key" ON "client_accounts"("slug");
CREATE INDEX "client_accounts_status_name_idx" ON "client_accounts"("status", "name");

CREATE TABLE "client_users" (
    "id" UUID NOT NULL,
    "accountId" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "passwordHash" TEXT,
    "role" "ClientUserRole" NOT NULL DEFAULT 'MANAGER',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "emailVerifiedAt" TIMESTAMP(3),
    "lastLoginAt" TIMESTAMP(3),
    "failedLoginAttempts" INTEGER NOT NULL DEFAULT 0,
    "lockedUntil" TIMESTAMP(3),
    "passwordChangedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "client_users_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "client_users_email_key" ON "client_users"("email");
CREATE INDEX "client_users_accountId_isActive_idx" ON "client_users"("accountId", "isActive");

CREATE TABLE "client_sessions" (
    "id" UUID NOT NULL,
    "clientUserId" UUID NOT NULL,
    "familyId" UUID NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "revokedReason" TEXT,
    "replacedById" UUID,
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "lastUsedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "client_sessions_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "client_sessions_tokenHash_key" ON "client_sessions"("tokenHash");
CREATE INDEX "client_sessions_clientUserId_idx" ON "client_sessions"("clientUserId");
CREATE INDEX "client_sessions_familyId_idx" ON "client_sessions"("familyId");
CREATE INDEX "client_sessions_expiresAt_idx" ON "client_sessions"("expiresAt");

CREATE TABLE "client_auth_tokens" (
    "id" UUID NOT NULL,
    "clientUserId" UUID NOT NULL,
    "purpose" "TokenPurpose" NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "client_auth_tokens_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "client_auth_tokens_tokenHash_key" ON "client_auth_tokens"("tokenHash");
CREATE INDEX "client_auth_tokens_clientUserId_purpose_idx" ON "client_auth_tokens"("clientUserId", "purpose");
CREATE INDEX "client_auth_tokens_expiresAt_idx" ON "client_auth_tokens"("expiresAt");

CREATE TABLE "client_sites" (
    "id" UUID NOT NULL,
    "accountId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "primaryDomain" TEXT NOT NULL,
    "environment" "ClientSiteEnvironment" NOT NULL DEFAULT 'PRODUCTION',
    "status" "ClientSiteStatus" NOT NULL DEFAULT 'LIVE',
    "panelProvider" "ControlPanelProvider" NOT NULL DEFAULT 'CPANEL',
    "panelUrl" TEXT,
    "panelUsername" TEXT,
    "panelPasswordEncrypted" TEXT,
    "whmHost" TEXT,
    "whmUsername" TEXT,
    "whmApiTokenEncrypted" TEXT,
    "notes" TEXT,
    "secretsUpdatedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "client_sites_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "client_sites_accountId_primaryDomain_key" ON "client_sites"("accountId", "primaryDomain");
CREATE INDEX "client_sites_accountId_status_idx" ON "client_sites"("accountId", "status");

CREATE TABLE "client_site_access" (
    "id" UUID NOT NULL,
    "clientUserId" UUID NOT NULL,
    "siteId" UUID NOT NULL,
    "capabilities" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "client_site_access_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "client_site_access_clientUserId_siteId_key" ON "client_site_access"("clientUserId", "siteId");
CREATE INDEX "client_site_access_siteId_idx" ON "client_site_access"("siteId");

CREATE TABLE "panel_access_logs" (
    "id" UUID NOT NULL,
    "clientUserId" UUID,
    "siteId" UUID,
    "actorEmail" TEXT,
    "siteDomain" TEXT,
    "action" "PanelAccessAction" NOT NULL,
    "reason" TEXT,
    "detail" TEXT,
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "panel_access_logs_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "panel_access_logs_createdAt_idx" ON "panel_access_logs"("createdAt");
CREATE INDEX "panel_access_logs_siteId_createdAt_idx" ON "panel_access_logs"("siteId", "createdAt");
CREATE INDEX "panel_access_logs_clientUserId_createdAt_idx" ON "panel_access_logs"("clientUserId", "createdAt");

ALTER TABLE "client_users" ADD CONSTRAINT "client_users_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "client_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "client_sessions" ADD CONSTRAINT "client_sessions_clientUserId_fkey" FOREIGN KEY ("clientUserId") REFERENCES "client_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "client_auth_tokens" ADD CONSTRAINT "client_auth_tokens_clientUserId_fkey" FOREIGN KEY ("clientUserId") REFERENCES "client_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "client_sites" ADD CONSTRAINT "client_sites_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "client_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "client_site_access" ADD CONSTRAINT "client_site_access_clientUserId_fkey" FOREIGN KEY ("clientUserId") REFERENCES "client_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "client_site_access" ADD CONSTRAINT "client_site_access_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "client_sites"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "panel_access_logs" ADD CONSTRAINT "panel_access_logs_clientUserId_fkey" FOREIGN KEY ("clientUserId") REFERENCES "client_users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "panel_access_logs" ADD CONSTRAINT "panel_access_logs_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "client_sites"("id") ON DELETE SET NULL ON UPDATE CASCADE;
