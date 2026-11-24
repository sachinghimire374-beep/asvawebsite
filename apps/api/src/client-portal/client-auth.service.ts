import { BadRequestException, ForbiddenException, Inject, Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { jwtVerify, SignJWT } from 'jose';
import { capabilitiesForRole, type ClientAuthUser, type ClientUserRole } from '@asva/shared';
import { ENV, type Env } from '../config/env.js';
import { TokenPurpose } from '../generated/prisma/client.js';
import { AuditService } from '../audit/audit.service.js';
import { hmac, randomToken, sha256 } from '../common/crypto.js';
import type { RequestMeta } from '../common/types.js';
import { PasswordService } from '../auth/password.service.js';
import { NotificationsService } from '../email/notifications.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { ClientTokens } from './client-cookies.js';

const GENERIC_LOGIN_ERROR = 'Invalid email or password.';
const LOCK_THRESHOLD = 5;
const BASE_LOCK_MINUTES = 15;
const MAX_LOCK_MINUTES = 24 * 60;
const RESET_TTL_MINUTES = 30;
const INVITE_TTL_HOURS = 72;
const ISSUER = 'asva-api';
/**
 * A different audience from the admin tokens (`asva-admin`). Even if a token were presented to
 * the wrong guard, verification fails on the audience claim before anything else is read.
 */
const AUDIENCE = 'asva-client';

/** The resolved, signed-in client attached to each portal request. */
export interface ClientPrincipal {
  id: string;
  email: string;
  name: string;
  sessionId: string;
  accountId: string;
  role: ClientUserRole;
  /** Account-level capabilities from the role; per-site grants narrow these further. */
  capabilities: string[];
}

const SUSPENDED_MESSAGE = 'This account is not active. Please contact ASVA Innovation Lab.';

@Injectable()
export class ClientAuthService {
  private readonly logger = new Logger(ClientAuthService.name);
  private readonly key: Uint8Array;

  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {
    // Derived rather than configured: a distinct signing key from the admin one with no extra
    // secret to deploy, so an admin access token can never verify as a client token.
    this.key = new TextEncoder().encode(hmac(env.JWT_ACCESS_SECRET, 'client-portal:jwt'));
  }

  // ---------------------------------------------------------------- login / sessions

  async login(email: string, password: string, meta: RequestMeta): Promise<{ user: ClientAuthUser; tokens: ClientTokens }> {
    const user = await this.prisma.clientUser.findUnique({ where: { email }, include: { account: true } });
    const now = new Date();

    if (user?.lockedUntil && user.lockedUntil > now) {
      await this.passwords.verify(null, password); // keep timing uniform
      await this.logAuth(user, 'client.auth.login.locked', meta);
      throw new UnauthorizedException({ code: 'INVALID_CREDENTIALS', message: GENERIC_LOGIN_ERROR });
    }

    const valid = await this.passwords.verify(user?.passwordHash, password);
    if (!user || !valid || !user.isActive) {
      if (user) {
        const attempts = user.failedLoginAttempts + 1;
        const lockMinutes = attempts >= LOCK_THRESHOLD ? Math.min(BASE_LOCK_MINUTES * 2 ** (attempts - LOCK_THRESHOLD), MAX_LOCK_MINUTES) : 0;
        await this.prisma.clientUser.update({
          where: { id: user.id },
          data: { failedLoginAttempts: attempts, lockedUntil: lockMinutes ? new Date(now.getTime() + lockMinutes * 60_000) : null },
        });
        if (lockMinutes) this.logger.warn({ clientUserId: user.id, attempts, lockMinutes }, 'Client account temporarily locked after repeated failures');
      }
      await this.audit.log({ actor: null, actorEmail: email, action: 'client.auth.login.failed', targetType: 'ClientUser', targetId: user?.id, meta });
      throw new UnauthorizedException({ code: 'INVALID_CREDENTIALS', message: GENERIC_LOGIN_ERROR });
    }

    // Suspending the organisation locks out every one of its users, without touching each row.
    if (user.account.status !== 'ACTIVE') {
      await this.logAuth(user, 'client.auth.login.account_inactive', meta);
      throw new ForbiddenException({ code: 'ACCOUNT_INACTIVE', message: SUSPENDED_MESSAGE });
    }

    await this.prisma.clientUser.update({ where: { id: user.id }, data: { failedLoginAttempts: 0, lockedUntil: null, lastLoginAt: now } });
    const tokens = await this.createSession(user.id, randomUUID(), meta);
    await this.logAuth(user, 'client.auth.login.success', meta);
    return { user: await this.getAuthUser(user.id), tokens };
  }

  /**
   * Rotates a refresh token. Presenting an already-rotated token is treated as theft: the whole
   * session family is revoked and the client must sign in again.
   */
  async refresh(refreshToken: string | undefined, meta: RequestMeta): Promise<ClientTokens> {
    const expired = new UnauthorizedException({ code: 'SESSION_EXPIRED', message: 'Your session has expired. Please sign in again.' });
    if (!refreshToken) throw expired;
    const session = await this.prisma.clientSession.findUnique({
      where: { tokenHash: sha256(refreshToken) },
      include: { clientUser: { include: { account: true } } },
    });
    const now = new Date();
    if (!session) throw expired;

    if (session.revokedAt) {
      // Two tabs refreshing at the same moment: the loser simply retries with the new cookie.
      if (session.revokedReason === 'rotated' && now.getTime() - session.revokedAt.getTime() < 15_000) {
        throw new UnauthorizedException({ code: 'REFRESH_RACE', message: 'Session was just refreshed. Retry the request.' });
      }
      if (session.revokedReason === 'rotated') {
        await this.prisma.clientSession.updateMany({ where: { familyId: session.familyId, revokedAt: null }, data: { revokedAt: now, revokedReason: 'reuse-detected' } });
        await this.logAuth(session.clientUser, 'client.auth.refresh.reuse_detected', meta);
        this.logger.warn({ clientUserId: session.clientUserId, familyId: session.familyId }, 'Client refresh token reuse detected; session family revoked');
      }
      throw expired;
    }
    if (session.expiresAt <= now || !session.clientUser.isActive || session.clientUser.account.status !== 'ACTIVE') throw expired;

    const tokens = await this.createSession(session.clientUserId, session.familyId, meta);
    const next = await this.prisma.clientSession.findUniqueOrThrow({ where: { tokenHash: sha256(tokens.refreshToken) } });
    await this.prisma.clientSession.update({ where: { id: session.id }, data: { revokedAt: now, revokedReason: 'rotated', replacedById: next.id } });
    return tokens;
  }

  async logout(principal: ClientPrincipal | undefined, refreshToken: string | undefined, meta: RequestMeta): Promise<void> {
    const now = new Date();
    if (refreshToken) {
      const session = await this.prisma.clientSession.findUnique({ where: { tokenHash: sha256(refreshToken) } });
      if (session) await this.prisma.clientSession.updateMany({ where: { familyId: session.familyId, revokedAt: null }, data: { revokedAt: now, revokedReason: 'logout' } });
    }
    if (principal) {
      await this.prisma.clientSession.updateMany({ where: { id: principal.sessionId, revokedAt: null }, data: { revokedAt: now, revokedReason: 'logout' } });
      await this.logAuth(principal, 'client.auth.logout', meta);
    }
  }

  private async createSession(clientUserId: string, familyId: string, meta: RequestMeta): Promise<ClientTokens> {
    const refreshToken = randomToken(48);
    const refreshExpiresAt = new Date(Date.now() + this.env.REFRESH_TOKEN_TTL_DAYS * 86_400_000);
    const session = await this.prisma.clientSession.create({
      data: { clientUserId, familyId, tokenHash: sha256(refreshToken), expiresAt: refreshExpiresAt, ipAddress: meta.ip, userAgent: meta.userAgent },
    });
    const accessToken = await new SignJWT({ sid: session.id })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(clientUserId)
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setIssuedAt()
      .setExpirationTime(`${this.env.JWT_ACCESS_TTL_SECONDS}s`)
      .sign(this.key);
    return { accessToken, refreshToken, refreshExpiresAt, csrfToken: randomToken(24) };
  }

  /** Verifies an access token and re-checks the session, the user and the account every request. */
  async resolvePrincipal(accessToken: string): Promise<ClientPrincipal | null> {
    let sub: string | undefined;
    let sid: unknown;
    try {
      const { payload } = await jwtVerify(accessToken, this.key, { issuer: ISSUER, audience: AUDIENCE, algorithms: ['HS256'] });
      sub = payload.sub;
      sid = payload.sid;
    } catch {
      return null;
    }
    if (!sub || typeof sid !== 'string') return null;
    const session = await this.prisma.clientSession.findUnique({ where: { id: sid }, include: { clientUser: { include: { account: true } } } });
    if (
      !session ||
      session.clientUserId !== sub ||
      session.revokedAt ||
      session.expiresAt <= new Date() ||
      !session.clientUser.isActive ||
      session.clientUser.account.status !== 'ACTIVE'
    ) {
      return null;
    }

    const { clientUser } = session;
    return {
      id: clientUser.id,
      email: clientUser.email,
      name: clientUser.name,
      sessionId: session.id,
      accountId: clientUser.accountId,
      role: clientUser.role,
      capabilities: capabilitiesForRole(clientUser.role),
    };
  }

  async getAuthUser(clientUserId: string): Promise<ClientAuthUser> {
    const user = await this.prisma.clientUser.findUniqueOrThrow({ where: { id: clientUserId }, include: { account: true } });
    return {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      capabilities: capabilitiesForRole(user.role),
      lastLoginAt: user.lastLoginAt?.toISOString() ?? null,
      account: { id: user.account.id, name: user.account.name, slug: user.account.slug, status: user.account.status },
    };
  }

  // ---------------------------------------------------------------- passwords

  /** Re-authenticates the signed-in client, e.g. before revealing stored credentials. */
  async verifyPassword(clientUserId: string, password: string): Promise<boolean> {
    const user = await this.prisma.clientUser.findUnique({ where: { id: clientUserId }, select: { passwordHash: true } });
    return this.passwords.verify(user?.passwordHash, password);
  }

  async changePassword(principal: ClientPrincipal, currentPassword: string, newPassword: string, meta: RequestMeta): Promise<void> {
    const user = await this.prisma.clientUser.findUniqueOrThrow({ where: { id: principal.id } });
    if (!(await this.passwords.verify(user.passwordHash, currentPassword))) {
      throw new BadRequestException({
        code: 'INVALID_PASSWORD',
        message: 'Your current password is incorrect.',
        details: [{ path: 'currentPassword', message: 'Incorrect password' }],
      });
    }
    this.passwords.assertStrong(newPassword, user.email);
    const passwordHash = await this.passwords.hash(newPassword);
    await this.prisma.$transaction(async (tx) => {
      await tx.clientUser.update({ where: { id: user.id }, data: { passwordHash, passwordChangedAt: new Date() } });
      // Sign out every other session.
      await tx.clientSession.updateMany({
        where: { clientUserId: user.id, revokedAt: null, NOT: { id: principal.sessionId } },
        data: { revokedAt: new Date(), revokedReason: 'password-changed' },
      });
      await this.audit.log({ actor: null, actorEmail: user.email, action: 'client.auth.password.changed', targetType: 'ClientUser', targetId: user.id, meta }, tx);
    });
  }

  /** Always resolves the same way so the response never reveals whether an account exists. */
  async requestPasswordReset(email: string, meta: RequestMeta): Promise<void> {
    const user = await this.prisma.clientUser.findUnique({ where: { email }, include: { account: true } });
    await this.audit.log({ actor: null, actorEmail: email, action: 'client.auth.password_reset.requested', targetType: 'ClientUser', targetId: user?.id, meta });
    if (!user || !user.isActive || !user.passwordHash || user.account.status !== 'ACTIVE') return;
    const token = await this.issueToken(user.id, TokenPurpose.PASSWORD_RESET, RESET_TTL_MINUTES * 60_000);
    await this.notifications.clientPasswordReset(user, `${this.env.FRONTEND_URL}/client/reset-password?token=${encodeURIComponent(token)}`);
  }

  async createInvitationLink(clientUserId: string): Promise<string> {
    const token = await this.issueToken(clientUserId, TokenPurpose.INVITATION, INVITE_TTL_HOURS * 3_600_000);
    return `${this.env.FRONTEND_URL}/client/accept-invite?token=${encodeURIComponent(token)}`;
  }

  async createResetLink(clientUserId: string): Promise<string> {
    const token = await this.issueToken(clientUserId, TokenPurpose.PASSWORD_RESET, RESET_TTL_MINUTES * 60_000);
    return `${this.env.FRONTEND_URL}/client/reset-password?token=${encodeURIComponent(token)}`;
  }

  /** Completes a password reset or an invitation with a single-use token. */
  async completeTokenFlow(token: string, password: string, purpose: TokenPurpose, meta: RequestMeta): Promise<void> {
    const record = await this.prisma.clientAuthToken.findUnique({ where: { tokenHash: sha256(token) }, include: { clientUser: { include: { account: true } } } });
    const now = new Date();
    const invalid = new BadRequestException({ code: 'INVALID_TOKEN', message: 'This link is invalid or has expired. Please request a new one.' });
    if (!record || record.purpose !== purpose || record.usedAt || record.expiresAt <= now) throw invalid;
    if (!record.clientUser.isActive || record.clientUser.account.status !== 'ACTIVE') throw invalid;

    this.passwords.assertStrong(password, record.clientUser.email);
    const passwordHash = await this.passwords.hash(password);
    await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.clientAuthToken.updateMany({ where: { id: record.id, usedAt: null }, data: { usedAt: now } });
      if (claimed.count !== 1) throw new BadRequestException({ code: 'INVALID_TOKEN', message: 'This link has already been used.' });
      await tx.clientUser.update({
        where: { id: record.clientUserId },
        data: {
          passwordHash,
          passwordChangedAt: now,
          failedLoginAttempts: 0,
          lockedUntil: null,
          ...(purpose === TokenPurpose.INVITATION || !record.clientUser.emailVerifiedAt ? { emailVerifiedAt: now } : {}),
        },
      });
      await tx.clientAuthToken.updateMany({ where: { clientUserId: record.clientUserId, usedAt: null }, data: { usedAt: now } });
      await tx.clientSession.updateMany({ where: { clientUserId: record.clientUserId, revokedAt: null }, data: { revokedAt: now, revokedReason: 'password-reset' } });
      await this.audit.log(
        {
          actor: null,
          actorEmail: record.clientUser.email,
          action: purpose === TokenPurpose.INVITATION ? 'client.auth.invitation.accepted' : 'client.auth.password_reset.completed',
          targetType: 'ClientUser',
          targetId: record.clientUserId,
          meta,
        },
        tx,
      );
    });
  }

  private async issueToken(clientUserId: string, purpose: TokenPurpose, ttlMs: number): Promise<string> {
    const token = randomToken(32);
    await this.prisma.$transaction([
      // Only the newest link of each kind is valid.
      this.prisma.clientAuthToken.updateMany({ where: { clientUserId, purpose, usedAt: null }, data: { usedAt: new Date() } }),
      this.prisma.clientAuthToken.create({ data: { clientUserId, purpose, tokenHash: sha256(token), expiresAt: new Date(Date.now() + ttlMs) } }),
    ]);
    return token;
  }

  /**
   * Client events share the admin audit log but never set `actorId`, which is a foreign key to
   * AdminUser: the actor is identified by email plus the ClientUser id on the target.
   */
  private logAuth(user: { id: string; email: string; accountId?: string }, action: string, meta: RequestMeta) {
    return this.audit.log({
      actor: null,
      actorEmail: user.email,
      action,
      targetType: 'ClientUser',
      targetId: user.id,
      metadata: user.accountId ? { accountId: user.accountId } : undefined,
      meta,
    });
  }
}
