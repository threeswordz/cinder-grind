import { Injectable } from '@nestjs/common';
import type { AuthenticatedUserContext } from '../auth/auth.types';
import { PrismaService } from '../prisma/prisma.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { readCanonicalAp, recheckCanonicalAp } from './acc02-canonical-read-adapter';

export type ApReadEvidence = Awaited<ReturnType<typeof readCanonicalAp>>;

/** Internal candidate only. Not registered in an application module or exposed
 * by a controller. Existing canonical readers own live authorization, read-only
 * transaction, source bounds and exact arithmetic; no recognition or posting. */
@Injectable()
export class ApAccountingReadService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly projects: ProjectAccessService,
  ) {}

  read(auth: AuthenticatedUserContext, projectId: string, invoiceId: string): Promise<ApReadEvidence> {
    return readCanonicalAp(this.prisma, this.projects, auth, projectId, invoiceId);
  }

  /** Includes operational approval and audit provenance; not recognition authority. */
  readWithSourceAudit(auth: AuthenticatedUserContext, projectId: string, invoiceId: string): Promise<ApReadEvidence> {
    return readCanonicalAp(this.prisma, this.projects, auth, projectId, invoiceId, true);
  }

  async recheckWithSourceAudit(auth: AuthenticatedUserContext, projectId: string, invoiceId: string,
    previous: ApReadEvidence): Promise<ApReadEvidence> {
    return recheckCanonicalAp(this.prisma, this.projects, auth, projectId, invoiceId, structuredClone(previous), true);
  }

  /** Adds bounded observed approval actions; never certifies historical workflow or recognition. */
  readWithApprovalActions(auth: AuthenticatedUserContext, projectId: string, invoiceId: string): Promise<ApReadEvidence> {
    return readCanonicalAp(this.prisma, this.projects, auth, projectId, invoiceId, 'approval-actions');
  }

  async recheckWithApprovalActions(auth: AuthenticatedUserContext, projectId: string, invoiceId: string,
    previous: ApReadEvidence): Promise<ApReadEvidence> {
    return recheckCanonicalAp(this.prisma, this.projects, auth, projectId, invoiceId, structuredClone(previous), 'approval-actions');
  }

  async recheck(auth: AuthenticatedUserContext, projectId: string, invoiceId: string,
    previous: ApReadEvidence): Promise<ApReadEvidence> {
    // Capture the internal caller's evidence before the asynchronous source read.
    // Equality is observational only, never a reservation or write authorization.
    const pinned = structuredClone(previous);
    return recheckCanonicalAp(this.prisma, this.projects, auth, projectId, invoiceId, pinned);
  }
}
