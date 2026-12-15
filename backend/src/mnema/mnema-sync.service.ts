import { Injectable } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  MnemaMcpClient,
  MnemaMcpError,
  type JsonSchema,
  type MnemaMcpTool,
} from './mnema.mcp-client.js';
import {
  argumentForExternalId,
  fieldValue,
  findProperty,
  hasNonEmptyArrayMatching,
  hasNonEmptyObjectArray,
  parseDate,
  projectScopedArgs,
  relatedFolderId,
  recordsOfKind,
  scalarString,
  type SchemaRecord,
} from './mnema.schema-tools.js';
import { persistCompleteDocument, persistVersion } from './mnema.persistence.js';

const EXPECTED_REPOSITORY = 'monithsurya/samm';
const EXPECTED_PROJECT_NAME = 'Y';
const MAX_DATA_PAGES = 100;

export interface SyncResult {
  status: 'complete' | 'partial' | 'failed' | 'already_run';
  projects: number;
  folders: number;
  documents: number;
  versions: number;
  failures: number;
}

interface StructuredPage {
  data: Record<string, unknown>;
  schema: JsonSchema;
}

interface PipelineTools {
  listProjects: MnemaMcpTool;
  getProject: MnemaMcpTool;
  listDocs: MnemaMcpTool;
  getDoc: MnemaMcpTool;
  listDocVersions?: MnemaMcpTool;
}

@Injectable()
export class MnemaSyncService {
  constructor(
    private readonly client: MnemaMcpClient,
    private readonly prisma: PrismaService,
  ) {}

  async synchronizeOnce(runKey: string): Promise<SyncResult> {
    try {
      await this.prisma.mnemaSyncRun.create({
        data: { runKey, status: 'running' },
      });
    } catch (error) {
      if (isUniqueConflict(error)) {
        return { status: 'already_run', projects: 0, folders: 0, documents: 0, versions: 0, failures: 0 };
      }
      throw error;
    }

    const counts = { projects: 0, folders: 0, documents: 0, versions: 0, failures: 0 };
    try {
      const discovered = await this.client.listTools();
      const tools = requiredTools(discovered);
      const contractNames = ['list_projects', 'get_project', 'list_docs', 'get_doc'];
      for (const optional of ['list_folders', 'list_doc_versions']) {
        if (discovered.some((tool) => tool.name === optional)) contractNames.push(optional);
      }
      this.client.preflightToolContracts(discovered, contractNames);
      const projectPages = await this.listStructuredPages(tools.listProjects, {}, 'projects');
      const projectRecords = projectPages.flatMap((page) =>
        recordsOfKind(page.data, page.schema, 'project'),
      );
      const projectCandidate = this.chooseProject(projectRecords);
      const projectId = requiredId(projectCandidate, 'project');
      const projectDetails = await this.callOne(
        tools.getProject,
        argumentForExternalId(tools.getProject, projectId, 'project'),
        'project_verification',
      );
      const detailRecords = recordsOfKind(projectDetails.data, projectDetails.schema, 'project');
      const verifiedProject = detailRecords.find((record) => recordId(record, 'project') === projectId);
      if (!verifiedProject) throw new MnemaMcpError('project_details_unverified');
      this.verifyRepository(verifiedProject, projectCandidate);

      const projectName = scalarString(verifiedProject.value, verifiedProject.schema, 'name')
        ?? scalarString(projectCandidate.value, projectCandidate.schema, 'name');
      if (!projectName) throw new MnemaMcpError('project_name_unavailable');
      const repository = repositoryValue(verifiedProject)
        ?? repositoryValue(projectCandidate);

      const storedProject = await this.prisma.mnemaProject.upsert({
        where: { externalId: projectId },
        create: {
          externalId: projectId,
          name: projectName,
          repository: repository ?? null,
          metadata: json(verifiedProject.value),
        },
        update: {
          name: projectName,
          repository: repository ?? null,
          metadata: json(verifiedProject.value),
          syncedAt: new Date(),
        },
      });
      counts.projects = 1;

      const folders = recordsOfKind(projectDetails.data, projectDetails.schema, 'folder');
      if (folders.length === 0 && hasNonEmptyArrayMatching(projectDetails.data, projectDetails.schema, /folder/i)) {
        throw new MnemaMcpError('folder_schema_unrecognized');
      }
      const folderIdMap = new Map<string, string>();
      const folderPaths = new Map<string, string>();
      for (const folder of folders) {
        try {
          const externalId = requiredId(folder, 'folder');
          const name = scalarString(folder.value, folder.schema, 'name');
          if (!name) throw new MnemaMcpError('folder_name_unavailable');
          const parentExternalId = parentId(folder);
          const path = scalarString(folder.value, folder.schema, 'path');
          const storedFolder = await this.prisma.mnemaFolder.upsert({
            where: { projectId_externalId: { projectId: storedProject.id, externalId } },
            create: {
              externalId,
              projectId: storedProject.id,
              parentExternalId: parentExternalId ?? null,
              name,
              path: path ?? null,
              metadata: json(folder.value),
            },
            update: {
              parentExternalId: parentExternalId ?? null,
              name,
              path: path ?? null,
              metadata: json(folder.value),
              syncedAt: new Date(),
            },
          });
          folderIdMap.set(externalId, storedFolder.id);
          if (path) folderPaths.set(externalId, path);
          counts.folders += 1;
        } catch (error) {
          counts.failures += 1;
          await this.recordFailure(runKey, 'folder', undefined, category(error));
        }
      }

      const folderExternalIds = [...folderIdMap.keys()];
      const documentPages = await this.listDocuments(tools.listDocs, projectId, folderExternalIds, [...folderPaths.values()]);
      const documentRecords = uniqueRecords(documentPages.flatMap((page) =>
        recordsOfKind(page.data, page.schema, 'document'),
      ));
      if (documentRecords.length === 0 && documentPages.some((page) => hasNonEmptyObjectArray(page.data, page.schema))) {
        throw new MnemaMcpError('document_schema_unrecognized');
      }

      for (const listedDocument of documentRecords) {
        const externalId = recordId(listedDocument, 'document');
        try {
          if (!externalId) throw new MnemaMcpError('document_id_unavailable');
          const documentResult = await this.callOne(
            tools.getDoc,
            argumentForExternalId(tools.getDoc, externalId, 'document'),
            'document',
          );
          const document = findMatchingRecord(documentResult, 'document', externalId);
          const title = scalarString(document.value, document.schema, 'title')
            ?? scalarString(listedDocument.value, listedDocument.schema, 'title')
            ?? scalarString(listedDocument.value, listedDocument.schema, 'name');
          const markdown = scalarString(document.value, document.schema, 'markdown')
            ?? scalarString(document.value, document.schema, 'content');
          if (!title || markdown === undefined) throw new MnemaMcpError('incomplete_document_content');

          const folderExternalId = relatedFolderId(document.value, document.schema)
            ?? relatedFolderId(listedDocument.value, listedDocument.schema)
            ?? listedDocument.parentFolderId;
          const remoteUpdatedAt = parseDate(fieldValue(document.value, document.schema, 'updatedAt'));
          const sourceReference = scalarString(document.value, document.schema, 'sourceReference');
          const { record: storedDocument } = await persistCompleteDocument(this.prisma, {
            externalId,
            projectId: storedProject.id,
            folderId: folderExternalId ? folderIdMap.get(folderExternalId) : undefined,
            folderExternalId,
            title,
            markdown,
            sourceReference,
            metadata: document.value,
            remoteUpdatedAt,
          });
          counts.documents += 1;

          try {
            if (!tools.listDocVersions) throw new MnemaMcpError('tool_list_doc_versions_unavailable');
            const versionPages = await this.listVersions(
              tools.listDocVersions,
              externalId,
            );
            for (const page of versionPages) {
              const versions = recordsOfKind(page.data, page.schema, 'version');
              if (versions.length === 0 && hasNonEmptyArrayMatching(page.data, page.schema, /version|snapshot/i)) {
                throw new MnemaMcpError('version_schema_unrecognized');
              }
              for (const version of versions) {
                const versionExternalId = recordId(version, 'version');
                const versionMarkdown = scalarString(version.value, version.schema, 'markdown')
                  ?? scalarString(version.value, version.schema, 'content');
                await persistVersion(this.prisma, {
                  documentId: storedDocument.id,
                  externalId: versionExternalId,
                  label: scalarString(version.value, version.schema, 'label'),
                  remoteCreatedAt: parseDate(fieldValue(version.value, version.schema, 'createdAt')),
                  markdown: versionMarkdown,
                  metadata: version.value,
                });
                counts.versions += 1;
              }
            }
          } catch (error) {
            counts.failures += 1;
            await this.recordFailure(runKey, 'versions', externalId, category(error));
          }
        } catch (error) {
          counts.failures += 1;
          await this.recordFailure(runKey, 'document', externalId, category(error));
        }
      }

      const status = counts.failures > 0 ? 'partial' : 'complete';
      await this.prisma.mnemaSyncRun.update({
        where: { runKey },
        data: { ...counts, status, finishedAt: new Date(), summary: json(counts) },
      });
      return { status, ...counts };
    } catch (error) {
      counts.failures += 1;
      await this.recordFailure(runKey, 'pipeline', undefined, category(error));
      await this.prisma.mnemaSyncRun.update({
        where: { runKey },
        data: { ...counts, status: 'failed', finishedAt: new Date(), summary: json(counts) },
      });
      return { status: 'failed', ...counts };
    }
  }

  private async callOne(tool: MnemaMcpTool, args: Record<string, unknown>, stage = 'pipeline'): Promise<StructuredPage> {
    if (!tool.outputSchema) throw new MnemaMcpError('output_schema_missing');
    let result: Record<string, unknown>;
    try {
      result = await this.client.callTool(tool, args);
    } catch (error) {
      if (error instanceof MnemaMcpError) {
        const diagnostic = error.diagnostic ?? {
          tool: tool.name,
          schema: 'transport' as const,
          schemaPath: '#',
          keyword: 'transport',
          category: error.category,
        };
        throw new MnemaMcpError(error.category, error.status, { ...diagnostic, stage });
      }
      throw error;
    }
    const data = result.structuredContent;
    if (typeof data !== 'object' || data === null || Array.isArray(data)) {
      throw new MnemaMcpError('structured_content_missing', undefined, {
        tool: tool.name,
        schema: 'outputSchema',
        schemaPath: '#',
        keyword: 'structuredContent',
        category: 'structured_content_missing',
        stage,
      });
    }
    return { data: data as Record<string, unknown>, schema: tool.outputSchema };
  }

  private async listStructuredPages(
    tool: MnemaMcpTool,
    baseArgs: Record<string, unknown>,
    stage: string,
  ): Promise<StructuredPage[]> {
    return this.pages(tool, baseArgs, stage);
  }

  private async listDocuments(
    tool: MnemaMcpTool,
    projectId: string,
    folderIds: string[],
    paths: string[],
  ): Promise<StructuredPage[]> {
    const properties = tool.inputSchema.properties ?? {};
    const supportsProject = Object.entries(properties).some(([key, propertySchema]) =>
      /project.*(id|identifier)/i.test(`${key} ${propertySchema.description ?? ''}`),
    );
    const supportsFolder = Object.entries(properties).some(([key, propertySchema]) =>
      /folder.*(id|identifier)/i.test(`${key} ${propertySchema.description ?? ''}`),
    );
    const supportsPath = Object.entries(properties).some(([key]) => /(^|[_-])path($|[_-])/i.test(key));
    const requiredFolder = Object.entries(properties).some(([key, propertySchema]) =>
      tool.inputSchema.required?.includes(key) && /folder.*(id|identifier)/i.test(`${key} ${propertySchema.description ?? ''}`),
    );
    const requiredPath = Object.entries(properties).some(([key, propertySchema]) =>
      tool.inputSchema.required?.includes(key) && /path/i.test(`${key} ${propertySchema.description ?? ''}`),
    );
    if (supportsProject && !requiredFolder && !requiredPath) {
      return this.pages(tool, projectScopedArgs(tool, projectId, folderIds), 'documents');
    }
    if (requiredPath || (!supportsProject && !supportsFolder && supportsPath)) {
      if (paths.length === 0) throw new MnemaMcpError('project_scope_unsupported');
      const pages: StructuredPage[] = [];
      for (const path of paths) {
        pages.push(...await this.pages(tool, projectScopedArgs(tool, projectId, folderIds, [path]), 'documents'));
      }
      return pages;
    }
    if (folderIds.length === 0) throw new MnemaMcpError('project_scope_unsupported');
    const results: StructuredPage[] = [];
    for (const folderId of folderIds) {
      results.push(...await this.pages(tool, projectScopedArgs(tool, projectId, [folderId]), 'documents'));
    }
    return results;
  }

  private async listVersions(tool: MnemaMcpTool, documentId: string): Promise<StructuredPage[]> {
    return this.pages(tool, argumentForExternalId(tool, documentId, 'document'), 'versions');
  }

  private async pages(
    tool: MnemaMcpTool,
    baseArgs: Record<string, unknown>,
    stage: string,
  ): Promise<StructuredPage[]> {
    if (!tool.outputSchema) throw new MnemaMcpError('output_schema_missing');
    const inputProperties = tool.inputSchema.properties ?? {};
    const cursorArgument = Object.entries(inputProperties).find(([key, schema]) =>
      /cursor/i.test(`${key} ${schema.description ?? ''}`) && schema.type === 'string',
    )?.[0];
    const outputProperties = tool.outputSchema.properties ?? {};
    const nextCursorField = Object.entries(outputProperties).find(([key, schema]) =>
      /next.?cursor|next.?page.?token/i.test(`${key} ${schema.description ?? ''}`) && schema.type === 'string',
    )?.[0];

    const output: StructuredPage[] = [];
    let cursor: string | undefined;
    for (let pageNumber = 0; pageNumber < MAX_DATA_PAGES; pageNumber += 1) {
      const args = { ...baseArgs };
      if (cursor) {
        if (!cursorArgument) throw new MnemaMcpError('pagination_unsupported');
        args[cursorArgument] = cursor;
      }
      const page = await this.callOne(tool, args, stage);
      output.push(page);
      const next = nextCursorField ? page.data[nextCursorField] : undefined;
      if (next === undefined || next === null || next === '') return output;
      if (typeof next !== 'string' || !cursorArgument) {
        throw new MnemaMcpError('pagination_unsupported');
      }
      cursor = next;
    }
    throw new MnemaMcpError('data_page_limit');
  }

  private chooseProject(records: SchemaRecord[]): SchemaRecord {
    if (records.length === 0) throw new MnemaMcpError('projects_unavailable');
    const repositoryMatches = records.filter((record) => {
      const repository = repositoryValue(record);
      return repository !== undefined && normalizeRepository(repository) === EXPECTED_REPOSITORY;
    });
    if (repositoryMatches.length === 1) return repositoryMatches[0];
    if (repositoryMatches.length > 1) throw new MnemaMcpError('project_identity_ambiguous');

    const namedY = records.filter((record) =>
      scalarString(record.value, record.schema, 'name')?.trim().toLowerCase() === EXPECTED_PROJECT_NAME.toLowerCase(),
    );
    if (namedY.length !== 1) throw new MnemaMcpError('project_identity_unverified');
    return namedY[0];
  }

  private verifyRepository(details: SchemaRecord, listed: SchemaRecord): void {
    const repository = repositoryValue(details) ?? repositoryValue(listed);
    if (repository !== undefined && normalizeRepository(repository) !== EXPECTED_REPOSITORY) {
      throw new MnemaMcpError('project_repository_mismatch');
    }
  }

  private async recordFailure(runKey: string, stage: string, externalId: string | undefined, kind: string): Promise<void> {
    const safeStage = stage.replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 80);
    const safeKind = kind.replace(/[^a-zA-Z0-9_.=|:$~#\/\[\]-]/g, '_').slice(0, 700);
    console.log(`Mnema sync failure: stage=${safeStage} ${safeKind}`);
    await this.prisma.mnemaSyncFailure.create({
      data: { runKey, stage, externalId: externalId ?? null, category: kind },
    });
  }
}

function requiredTools(tools: MnemaMcpTool[]): PipelineTools {
  const required = ['list_projects', 'get_project', 'list_docs', 'get_doc'];
  const found: Record<string, MnemaMcpTool> = {};
  for (const name of required) {
    const matches = tools.filter((tool) => tool.name === name);
    if (matches.length !== 1) throw new MnemaMcpError(`tool_${name}_unavailable`);
    found[name] = matches[0];
  }
  const versionMatches = tools.filter((tool) => tool.name === 'list_doc_versions');
  return {
    listProjects: found['list_projects'],
    getProject: found['get_project'],
    listDocs: found['list_docs'],
    getDoc: found['get_doc'],
    ...(versionMatches.length === 1 ? { listDocVersions: versionMatches[0] } : {}),
  };
}

function recordId(record: SchemaRecord, kind: 'project' | 'folder' | 'document' | 'version'): string | undefined {
  const semantic = kind === 'project' ? 'projectId'
    : kind === 'folder' ? 'folderId'
      : kind === 'document' ? 'documentId' : 'id';
  return scalarString(record.value, record.schema, semantic, { allowPlainId: true });
}

function requiredId(record: SchemaRecord, kind: 'project' | 'folder'): string {
  const value = recordId(record, kind);
  if (!value) throw new MnemaMcpError(`${kind}_id_unavailable`);
  return value;
}

function repositoryValue(record: SchemaRecord): string | undefined {
  const value = fieldValue(record.value, record.schema, 'repository');
  return typeof value === 'string' ? value : undefined;
}

function normalizeRepository(value: string): string {
  const cleaned = value.trim().toLowerCase().replace(/\.git$/, '').replace(/\/$/, '');
  const github = cleaned.match(/(?:github\.com[:/])([^/]+\/[^/]+)/);
  return (github?.[1] ?? cleaned).replace(/\.git$/, '').replace(/\/$/, '');
}

function parentId(record: SchemaRecord): string | undefined {
  const key = findProperty(record.schema, 'parent');
  if (!key) return undefined;
  const parent = record.value[key];
  if (typeof parent === 'string') return parent;
  if (typeof parent === 'object' && parent !== null && !Array.isArray(parent)) {
    const schema = record.schema.properties?.[key];
    if (schema) return scalarString(parent as Record<string, unknown>, schema, 'id', { allowPlainId: true });
  }
  return undefined;
}

function findMatchingRecord(page: StructuredPage, kind: 'document', externalId: string): SchemaRecord {
  const record = recordsOfKind(page.data, page.schema, kind)
    .find((candidate) => recordId(candidate, kind) === externalId);
  if (!record) throw new MnemaMcpError('document_response_mismatch');
  return record;
}

function uniqueRecords(records: SchemaRecord[]): SchemaRecord[] {
  const unique = new Map<string, SchemaRecord>();
  for (const record of records) {
    const id = recordId(record, 'document');
    if (id) unique.set(id, record);
  }
  return [...unique.values()];
}

function json(value: unknown): Prisma.InputJsonValue {
  if (value === undefined) return {};
  return value as Prisma.InputJsonValue;
}

function isUniqueConflict(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002';
}

function category(error: unknown): string {
  if (error instanceof MnemaMcpError) {
    const diagnostic = error.diagnostic;
    if (!diagnostic) return error.category;
    const safe = (value: string) => value.replace(/[^a-zA-Z0-9_.$~#\/:\[\]-]/g, '_').slice(0, 240);
    return `${error.category}|tool=${safe(diagnostic.tool)}|stage=${safe(diagnostic.stage ?? 'pipeline')}|schema=${safe(diagnostic.schema)}|pointer=${safe(diagnostic.schemaPath)}|keyword=${safe(diagnostic.keyword)}`;
  }
  if (typeof error === 'object' && error !== null && 'kind' in error && typeof error.kind === 'string') {
    return error.kind;
  }
  return 'unexpected_error';
}
