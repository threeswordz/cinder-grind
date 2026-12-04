import { Injectable, UnauthorizedException } from '@nestjs/common';

import { PrismaService } from '../prisma/prisma.service';
import { PasswordService } from './password.service';
import { SessionService } from './session.service';
import { resolveLoginIdentity } from './login-identity';

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordService,
    private readonly sessions: SessionService,
  ) {}

  async login(email: string, password: string): Promise<{
    sessionToken: string;
    csrfToken: string;
    expiresAt: Date;
    user: {
      id: string;
      companyId: string;
      email: string;
      displayName: string;
    };
  }> {
    const user = await resolveLoginIdentity(email, password,
      normalizedEmail => this.prisma.user.findMany({
        where: { email: normalizedEmail, isActive: true, company: { isActive: true } },
        select: { id: true, companyId: true, email: true, passwordHash: true },
        take: 2,
      }),
      (candidate, hash) => this.passwords.verify(candidate, hash),
      candidate => this.passwords.consumeVerificationCost(candidate),
    );

    if (!user) {
      throw new UnauthorizedException({
        code: 'INVALID_CREDENTIALS',
        detail: 'Email or password is invalid.',
      });
    }

    const session = await this.sessions.create({
      id: user.id, companyId: user.companyId, email: user.email, passwordHash: user.passwordHash,
    });
    return {
      sessionToken: session.sessionToken,
      csrfToken: session.csrfToken,
      expiresAt: session.expiresAt,
      user: session.user,
    };
  }
}
