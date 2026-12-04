import { Injectable } from '@nestjs/common';
import type { AuthenticatedUserContext } from '../auth/auth.types';
import { PrismaService } from '../prisma/prisma.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { readCanonicalAsset, recheckCanonicalAsset } from './acc06-canonical-read-adapter';

export type AssetReadEvidence = Awaited<ReturnType<typeof readCanonicalAsset>>;

/** Internal candidate only, intentionally unregistered. Read the existing
 * register and its authorized assignment history; never update equipment,
 * recognize an asset, calculate depreciation or post a journal. */
@Injectable()
export class AssetAccountingReadService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly projects: ProjectAccessService,
  ) {}

  read(auth: AuthenticatedUserContext, equipmentId: string): Promise<AssetReadEvidence> {
    return readCanonicalAsset(this.prisma, this.projects, auth, equipmentId);
  }

  async recheck(auth: AuthenticatedUserContext, equipmentId: string,
    previous: AssetReadEvidence): Promise<AssetReadEvidence> {
    const pinned = structuredClone(previous);
    return recheckCanonicalAsset(this.prisma, this.projects, auth, equipmentId, pinned);
  }
}
