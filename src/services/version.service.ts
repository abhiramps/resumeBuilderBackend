import { prisma } from '../utils/prisma';
import {
  ResumeVersion,
  CreateVersionData,
  CompareVersionsResult,
  VersionDiff,
} from '../types/version.types';
import { NotFoundError, ForbiddenError } from '../utils/errors';
import { Prisma } from '@prisma/client';

export class VersionService {
  private async verifyResumeOwnership(resumeId: string, userId: string) {
    const resume = await prisma.resume.findFirst({
      where: {
        id: resumeId,
        userId,
        deletedAt: null,
      },
    });

    if (!resume) {
      throw new NotFoundError('Resume not found', 'RESUME_NOT_FOUND');
    }

    return resume;
  }

  async createVersion(
    resumeId: string,
    userId: string,
    data: CreateVersionData = {}
  ): Promise<ResumeVersion> {
    const resume = await this.verifyResumeOwnership(resumeId, userId);

    // Use max(versionNumber) + 1 instead of count + 1 to avoid unique constraint
    // collisions when earlier versions have been deleted.
    const aggregate = await prisma.resumeVersion.aggregate({
      where: { resumeId },
      _max: { versionNumber: true },
    });

    const versionNumber = (aggregate._max.versionNumber ?? 0) + 1;

    const version = await prisma.resumeVersion.create({
      data: {
        resumeId,
        userId,
        versionNumber,
        versionName: data.versionName || `Version ${versionNumber}`,
        content: resume.content as Prisma.InputJsonValue,
        templateId: resume.templateId,
        changesSummary: data.changesSummary || null,
        createdBy: userId,
      },
    });

    return version as unknown as ResumeVersion;
  }

  async listVersions(resumeId: string, userId: string): Promise<ResumeVersion[]> {
    await this.verifyResumeOwnership(resumeId, userId);

    const versions = await prisma.resumeVersion.findMany({
      where: {
        resumeId,
        userId,
      },
      orderBy: { versionNumber: 'desc' },
    });

    return versions as unknown as ResumeVersion[];
  }

  async getVersionById(
    resumeId: string,
    versionId: string,
    userId: string
  ): Promise<ResumeVersion> {
    const version = await prisma.resumeVersion.findFirst({
      where: {
        id: versionId,
        resumeId,
        userId,
      },
    });

    if (!version) {
      throw new NotFoundError('Version not found', 'VERSION_NOT_FOUND');
    }

    return version as unknown as ResumeVersion;
  }

  async restoreVersion(resumeId: string, versionId: string, userId: string): Promise<void> {
    const version = await this.getVersionById(resumeId, versionId, userId);

    // Create a new version snapshot before restoring
    await this.createVersion(resumeId, userId, {
      versionName: 'Auto-save before restore',
      changesSummary: `Restoring to version ${version.versionNumber}`,
    });

    await prisma.resume.update({
      where: { id: resumeId },
      data: {
        content: version.content as Prisma.InputJsonValue,
        templateId: version.templateId,
      },
    });
  }

  async compareVersions(
    resumeId: string,
    versionId1: string,
    versionId2: string,
    userId: string
  ): Promise<CompareVersionsResult> {
    const [version1, version2] = await Promise.all([
      this.getVersionById(resumeId, versionId1, userId),
      this.getVersionById(resumeId, versionId2, userId),
    ]);

    const [oldVersion, newVersion] =
      version1.versionNumber < version2.versionNumber ? [version1, version2] : [version2, version1];

    const diff = this.calculateDiff(
      (oldVersion.content || {}) as Record<string, unknown>,
      (newVersion.content || {}) as Record<string, unknown>
    );

    return {
      oldVersion,
      newVersion,
      diff,
    };
  }

  async deleteVersion(resumeId: string, versionId: string, userId: string): Promise<void> {
    await this.getVersionById(resumeId, versionId, userId);

    const count = await prisma.resumeVersion.count({
      where: { resumeId },
    });

    if (count <= 1) {
      throw new ForbiddenError('Cannot delete the only version', 'CANNOT_DELETE_ONLY_VERSION');
    }

    await prisma.resumeVersion.delete({
      where: { id: versionId },
    });
  }

  async deleteOldVersions(
    resumeId: string,
    userId: string,
    keepCount: number = 10
  ): Promise<number> {
    await this.verifyResumeOwnership(resumeId, userId);

    const versionsToDelete = await prisma.resumeVersion.findMany({
      where: { resumeId },
      orderBy: { versionNumber: 'desc' },
      skip: keepCount,
      select: { id: true },
    });

    if (versionsToDelete.length === 0) {
      return 0;
    }

    const result = await prisma.resumeVersion.deleteMany({
      where: {
        id: {
          in: versionsToDelete.map((v) => v.id),
        },
      },
    });

    return result.count;
  }

  private calculateDiff(
    oldContent: Record<string, unknown>,
    newContent: Record<string, unknown>
  ): VersionDiff {
    const diff: VersionDiff = {
      added: [],
      removed: [],
      modified: [],
    };

    const oldKeys = new Set(Object.keys(oldContent));
    const newKeys = new Set(Object.keys(newContent));

    for (const key of newKeys) {
      if (!oldKeys.has(key)) {
        diff.added!.push(key);
      }
    }

    for (const key of oldKeys) {
      if (!newKeys.has(key)) {
        diff.removed!.push(key);
      }
    }

    for (const key of oldKeys) {
      if (newKeys.has(key)) {
        if (JSON.stringify(oldContent[key]) !== JSON.stringify(newContent[key])) {
          diff.modified!.push(key);
        }
      }
    }

    return diff;
  }
}
