import type { PrismaService } from '../prisma/prisma.service.js';
import { AuthError } from './auth.errors.js';
import { timingSafeEqualStrings } from './auth.crypto.js';

export interface PublicUserRecord {
  id: string;
  email: string;
  emailVerified: boolean;
  name: string | null;
  avatarUrl: string | null;
  provider: string;
  lastLoginAt: Date | null;
  createdAt: Date;
}

export interface ActiveSessionRecord {
  id: string;
  userId: string;
  expiresAt: Date;
  lastSeenAt: Date;
  user: PublicUserRecord;
}

export interface OAuthStateRecord {
  id: string;
  provider: string;
  codeVerifier: string;
  nonce: string;
  redirectPath: string;
  browserBindingHash: string;
}

export interface AuthPersistenceLike {
  createOAuthState(input: {
    provider: string;
    stateHash: string;
    browserBindingHash: string;
    codeVerifier: string;
    nonce: string;
    redirectPath: string;
    expiresAt: Date;
  }): Promise<void>;
  consumeOAuthState(input: {
    provider: string;
    stateHash: string;
    browserBindingHash: string;
    now: Date;
  }): Promise<OAuthStateRecord>;
  upsertGoogleUser(input: {
    providerAccountId: string;
    email: string;
    emailVerified: boolean;
    name: string | null;
    avatarUrl: string | null;
    scope: string | null;
    now: Date;
  }): Promise<PublicUserRecord>;
  createSession(input: {
    userId: string;
    tokenHash: string;
    expiresAt: Date;
    userAgent: string | null;
    ipAddress: string | null;
    now: Date;
  }): Promise<{ id: string; expiresAt: Date }>;
  findActiveSession(tokenHash: string, now: Date): Promise<ActiveSessionRecord | null>;
  touchSession(sessionId: string, now: Date): Promise<void>;
  revokeSession(tokenHash: string, now: Date): Promise<void>;
}

const SESSION_USER_SELECT = {
  id: true,
  email: true,
  emailVerified: true,
  name: true,
  avatarUrl: true,
  status: true,
  lastLoginAt: true,
  createdAt: true,
  accounts: {
    select: { provider: true },
    orderBy: { createdAt: 'asc' as const },
    take: 1,
  },
};

function toPublicUser(
  user: {
    id: string;
    email: string;
    emailVerified: boolean;
    name: string | null;
    avatarUrl: string | null;
    lastLoginAt: Date | null;
    createdAt: Date;
    accounts?: Array<{ provider: string }>;
  },
  fallbackProvider = 'google',
): PublicUserRecord {
  return {
    id: user.id,
    email: user.email,
    emailVerified: user.emailVerified,
    name: user.name,
    avatarUrl: user.avatarUrl,
    provider: user.accounts?.[0]?.provider ?? fallbackProvider,
    lastLoginAt: user.lastLoginAt,
    createdAt: user.createdAt,
  };
}

export class AuthPersistence implements AuthPersistenceLike {
  private readonly prisma: PrismaService;

  constructor(prisma: PrismaService) {
    this.prisma = prisma;
  }

  async createOAuthState(input: {
    provider: string;
    stateHash: string;
    browserBindingHash: string;
    codeVerifier: string;
    nonce: string;
    redirectPath: string;
    expiresAt: Date;
  }): Promise<void> {
    try {
      await this.prisma.$transaction([
        this.prisma.oAuthState.deleteMany({
          where: {
            expiresAt: { lte: new Date() },
          },
        }),
        this.prisma.oAuthState.create({
          data: {
            provider: input.provider,
            stateHash: input.stateHash,
            browserBindingHash: input.browserBindingHash,
            codeVerifier: input.codeVerifier,
            nonce: input.nonce,
            redirectPath: input.redirectPath,
            expiresAt: input.expiresAt,
          },
        }),
      ]);
    } catch {
      throw new AuthError('database');
    }
  }

  async consumeOAuthState(input: {
    provider: string;
    stateHash: string;
    browserBindingHash: string;
    now: Date;
  }): Promise<OAuthStateRecord> {
    let record: OAuthStateRecord | null = null;
    try {
      record = await this.prisma.$transaction(async (tx) => {
        const claimed = await tx.oAuthState.updateMany({
          where: {
            stateHash: input.stateHash,
            provider: input.provider,
            usedAt: null,
            expiresAt: { gt: input.now },
          },
          data: {
            usedAt: input.now,
          },
        });

        if (claimed.count !== 1) {
          return null;
        }

        return tx.oAuthState.findUnique({
          where: { stateHash: input.stateHash },
          select: {
            id: true,
            provider: true,
            codeVerifier: true,
            nonce: true,
            redirectPath: true,
            browserBindingHash: true,
          },
        });
      });
    } catch {
      throw new AuthError('database');
    }

    if (!record || !timingSafeEqualStrings(record.browserBindingHash, input.browserBindingHash)) {
      throw new AuthError('invalid_state');
    }

    return record;
  }

  async upsertGoogleUser(input: {
    providerAccountId: string;
    email: string;
    emailVerified: boolean;
    name: string | null;
    avatarUrl: string | null;
    scope: string | null;
    now: Date;
  }): Promise<PublicUserRecord> {
    if (!input.emailVerified) {
      throw new AuthError('unverified_email');
    }

    try {
      return await this.prisma.$transaction(async (tx) => {
        const existingAccount = await tx.account.findUnique({
          where: {
            provider_providerAccountId: {
              provider: 'google',
              providerAccountId: input.providerAccountId,
            },
          },
          include: { user: true },
        });

        if (existingAccount) {
          if (existingAccount.user.status !== 'ACTIVE') {
            throw new AuthError('account_suspended');
          }

          const updatedUser = await tx.user.update({
            where: { id: existingAccount.userId },
            data: {
              email: input.email,
              emailVerified: true,
              name: input.name ?? existingAccount.user.name,
              avatarUrl: input.avatarUrl ?? existingAccount.user.avatarUrl,
              lastLoginAt: input.now,
            },
          });

          await tx.account.update({
            where: { id: existingAccount.id },
            data: {
              email: input.email,
              scope: input.scope ?? existingAccount.scope,
            },
          });

          return toPublicUser(updatedUser, 'google');
        }

        const existingUser = await tx.user.findUnique({
          where: { email: input.email },
        });

        if (existingUser) {
          if (existingUser.status !== 'ACTIVE') {
            throw new AuthError('account_suspended');
          }

          await tx.account.create({
            data: {
              userId: existingUser.id,
              provider: 'google',
              providerAccountId: input.providerAccountId,
              type: 'oidc',
              email: input.email,
              scope: input.scope,
            },
          });

          const updatedUser = await tx.user.update({
            where: { id: existingUser.id },
            data: {
              emailVerified: true,
              name: input.name ?? existingUser.name,
              avatarUrl: input.avatarUrl ?? existingUser.avatarUrl,
              lastLoginAt: input.now,
            },
          });

          return toPublicUser(updatedUser, 'google');
        }

        const createdUser = await tx.user.create({
          data: {
            email: input.email,
            emailVerified: true,
            name: input.name,
            avatarUrl: input.avatarUrl,
            lastLoginAt: input.now,
            accounts: {
              create: {
                provider: 'google',
                providerAccountId: input.providerAccountId,
                type: 'oidc',
                email: input.email,
                scope: input.scope,
              },
            },
          },
        });

        return toPublicUser(createdUser, 'google');
      });
    } catch (error) {
      if (error instanceof AuthError) throw error;
      throw new AuthError('database');
    }
  }

  async createSession(input: {
    userId: string;
    tokenHash: string;
    expiresAt: Date;
    userAgent: string | null;
    ipAddress: string | null;
    now: Date;
  }): Promise<{ id: string; expiresAt: Date }> {
    try {
      const session = await this.prisma.session.create({
        data: {
          userId: input.userId,
          tokenHash: input.tokenHash,
          expiresAt: input.expiresAt,
          lastSeenAt: input.now,
          userAgent: input.userAgent,
          ipAddress: input.ipAddress,
        },
        select: { id: true, expiresAt: true },
      });
      return session;
    } catch {
      throw new AuthError('database');
    }
  }

  async findActiveSession(tokenHash: string, now: Date): Promise<ActiveSessionRecord | null> {
    try {
      const session = await this.prisma.session.findUnique({
        where: { tokenHash },
        select: {
          id: true,
          userId: true,
          expiresAt: true,
          lastSeenAt: true,
          revokedAt: true,
          user: { select: SESSION_USER_SELECT },
        },
      });

      if (
        !session ||
        session.revokedAt !== null ||
        session.expiresAt.getTime() <= now.getTime() ||
        session.user.status !== 'ACTIVE'
      ) {
        return null;
      }

      return {
        id: session.id,
        userId: session.userId,
        expiresAt: session.expiresAt,
        lastSeenAt: session.lastSeenAt,
        user: toPublicUser(session.user),
      };
    } catch {
      throw new AuthError('database');
    }
  }

  async touchSession(sessionId: string, now: Date): Promise<void> {
    try {
      await this.prisma.session.update({
        where: { id: sessionId },
        data: { lastSeenAt: now },
      });
    } catch {
      // Non-critical telemetry update; never fail an otherwise valid authenticated request.
    }
  }

  async revokeSession(tokenHash: string, now: Date): Promise<void> {
    try {
      await this.prisma.session.updateMany({
        where: { tokenHash, revokedAt: null },
        data: { revokedAt: now },
      });
    } catch {
      throw new AuthError('database');
    }
  }
}
