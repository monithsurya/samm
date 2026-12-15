import { createHash } from 'node:crypto';
import type { Prisma } from '../generated/prisma/client.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { stableHash } from './mnema.schema-tools.js';

export interface CompleteDocumentInput {
  projectId: string;
  externalId: string;
  folderId?: string;
  folderExternalId?: string;
  title: string;
  markdown: string;
  sourceReference?: string;
  metadata: Record<string, unknown>;
  remoteUpdatedAt?: Date;
}

export interface VersionInput {
  documentId: string;
  externalId?: string;
  label?: string;
  remoteCreatedAt?: Date;
  markdown?: string;
  metadata: Record<string, unknown>;
}

type PersistenceClient = Pick<PrismaService, 'mnemaDocument' | 'mnemaDocumentVersion'>;

export async function persistCompleteDocument(
  prisma: PersistenceClient,
  input: CompleteDocumentInput,
) {
  if (!input.externalId || !input.title || typeof input.markdown !== 'string') {
    throw new Error('incomplete_document');
  }
  const contentHash = createHash('sha256').update(input.markdown).digest('hex');
  const unique = { projectId: input.projectId, externalId: input.externalId };
  const existing = await prisma.mnemaDocument.findUnique({ where: { projectId_externalId: unique } });
  const incomingDate = input.remoteUpdatedAt;
  const existingDate = existing?.remoteUpdatedAt;
  if (existing && existingDate && (!incomingDate || incomingDate < existingDate)) {
    return { record: existing, updated: false };
  }

  const fields = {
    folderId: input.folderId ?? null,
    folderExternalId: input.folderExternalId ?? null,
    title: input.title,
    markdown: input.markdown,
    contentHash,
    sourceReference: input.sourceReference ?? null,
    metadata: input.metadata as Prisma.InputJsonValue,
    remoteUpdatedAt: incomingDate ?? null,
    syncedAt: new Date(),
  };
  const record = await prisma.mnemaDocument.upsert({
    where: { projectId_externalId: unique },
    create: {
      ...fields,
      externalId: input.externalId,
      projectId: input.projectId,
    },
    update: fields,
  });
  return { record, updated: true };
}

export async function persistVersion(prisma: PersistenceClient, input: VersionInput) {
  const fingerprint = input.externalId ?? stableHash(input.metadata);
  const contentHash = input.markdown === undefined
    ? null
    : createHash('sha256').update(input.markdown).digest('hex');
  return prisma.mnemaDocumentVersion.upsert({
    where: { documentId_fingerprint: { documentId: input.documentId, fingerprint } },
    create: {
      documentId: input.documentId,
      externalId: input.externalId ?? null,
      fingerprint,
      label: input.label ?? null,
      remoteCreatedAt: input.remoteCreatedAt ?? null,
      contentHash,
      markdown: input.markdown ?? null,
      metadata: input.metadata as Prisma.InputJsonValue,
    },
    update: {
      externalId: input.externalId ?? null,
      label: input.label ?? null,
      remoteCreatedAt: input.remoteCreatedAt ?? null,
      contentHash,
      markdown: input.markdown ?? null,
      metadata: input.metadata as Prisma.InputJsonValue,
    },
  });
}
