import type {
  CallFact,
  CodeLanguage,
  CodeMetadata,
  EntityFact,
  EnvironmentReferenceFact,
  ExportFact,
  FileParseFacts,
  HeritageFact,
  ImportFact,
  ParseDiagnostic,
  RelationshipFact,
  ResolutionState,
} from './github.code-analysis.types.js';

export type CodeJsonValue = string | number | boolean | null | CodeJsonValue[] | CodeJsonObject;
export interface CodeJsonObject { [key: string]: CodeJsonValue }

const LANGUAGE_BY_NAME = new Map<string, CodeLanguage>([
  ['typescript', 'typescript'],
  ['javascript', 'javascript'],
  ['python', 'python'],
  ['java', 'java'],
  ['go', 'go'],
  ['rust', 'rust'],
  ['c', 'c'],
  ['cpp', 'cpp'],
  ['csharp', 'csharp'],
  ['prisma', 'prisma'],
  ['sql', 'sql'],
  ['json', 'json'],
  ['toml', 'toml'],
  ['yaml', 'yaml'],
  ['xml', 'xml'],
  ['gradle', 'gradle'],
  ['graphql', 'graphql'],
  ['text', 'text'],
]);

const RESOLUTION_BY_NAME = new Map<string, ResolutionState>([
  ['RESOLVED', 'RESOLVED'],
  ['EXTERNAL', 'EXTERNAL'],
  ['UNRESOLVED', 'UNRESOLVED'],
  ['AMBIGUOUS', 'AMBIGUOUS'],
]);

const DIAGNOSTIC_CATEGORY_BY_NAME = new Map<string, ParseDiagnostic['category']>([
  ['syntax_error', 'syntax_error'],
  ['unsupported_configuration', 'unsupported_configuration'],
  ['extractor_limit', 'extractor_limit'],
]);

function metadataJson(metadata: CodeMetadata | undefined): CodeJsonObject | undefined {
  if (!metadata) return undefined;
  const output: CodeJsonObject = {};
  for (const [key, value] of Object.entries(metadata)) {
    if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      output[key] = value;
    } else {
      output[key] = [...value];
    }
  }
  return output;
}

function entityJson(entity: EntityFact): CodeJsonObject {
  const metadata = metadataJson(entity.metadata);
  return {
    identityKey: entity.identityKey,
    entityType: entity.entityType,
    name: entity.name,
    ...(entity.qualifiedName === undefined ? {} : { qualifiedName: entity.qualifiedName }),
    path: entity.path,
    ...(entity.startLine === undefined ? {} : { startLine: entity.startLine }),
    ...(entity.endLine === undefined ? {} : { endLine: entity.endLine }),
    ...(entity.language === undefined ? {} : { language: entity.language }),
    ...(entity.visibility === undefined ? {} : { visibility: entity.visibility }),
    extractorName: entity.extractorName,
    extractorVersion: entity.extractorVersion,
    ...(metadata === undefined ? {} : { metadata }),
  };
}

function relationshipJson(relationship: RelationshipFact): CodeJsonObject {
  const metadata = metadataJson(relationship.metadata);
  return {
    identityKey: relationship.identityKey,
    sourceIdentityKey: relationship.sourceIdentityKey,
    ...(relationship.targetIdentityKey === undefined ? {} : { targetIdentityKey: relationship.targetIdentityKey }),
    relationshipType: relationship.relationshipType,
    resolutionState: relationship.resolutionState,
    ...(relationship.unresolvedReference === undefined ? {} : { unresolvedReference: relationship.unresolvedReference }),
    evidenceFilePath: relationship.evidenceFilePath,
    ...(relationship.evidenceStartLine === undefined ? {} : { evidenceStartLine: relationship.evidenceStartLine }),
    ...(relationship.evidenceEndLine === undefined ? {} : { evidenceEndLine: relationship.evidenceEndLine }),
    extractorName: relationship.extractorName,
    extractorVersion: relationship.extractorVersion,
    ...(metadata === undefined ? {} : { metadata }),
  };
}

export function serializeFileParseFacts(facts: FileParseFacts): CodeJsonObject {
  return {
    version: facts.version,
    path: facts.path,
    language: facts.language,
    fileEntity: entityJson(facts.fileEntity),
    entities: facts.entities.map(entityJson),
    relationships: facts.relationships.map(relationshipJson),
    imports: facts.imports.map((fact) => ({
      sourceIdentityKey: fact.sourceIdentityKey,
      specifier: fact.specifier,
      importedNames: [...fact.importedNames],
      startLine: fact.startLine,
      relationshipType: fact.relationshipType,
      language: fact.language,
    })),
    exports: facts.exports.map((fact) => ({
      exportName: fact.exportName,
      ...(fact.localName === undefined ? {} : { localName: fact.localName }),
      ...(fact.targetIdentityKey === undefined ? {} : { targetIdentityKey: fact.targetIdentityKey }),
      ...(fact.moduleSpecifier === undefined ? {} : { moduleSpecifier: fact.moduleSpecifier }),
      ...(fact.importedName === undefined ? {} : { importedName: fact.importedName }),
      startLine: fact.startLine,
    })),
    heritage: facts.heritage.map((fact) => ({
      sourceIdentityKey: fact.sourceIdentityKey,
      relationshipType: fact.relationshipType,
      targetName: fact.targetName,
      ...(fact.targetIdentityKey === undefined ? {} : { targetIdentityKey: fact.targetIdentityKey }),
      ...(fact.targetPath === undefined ? {} : { targetPath: fact.targetPath }),
      ...(fact.moduleSpecifier === undefined ? {} : { moduleSpecifier: fact.moduleSpecifier }),
      ...(fact.importedName === undefined ? {} : { importedName: fact.importedName }),
      startLine: fact.startLine,
      language: fact.language,
    })),
    calls: facts.calls.map((fact) => ({
      sourceIdentityKey: fact.sourceIdentityKey,
      ...(fact.targetIdentityKey === undefined ? {} : { targetIdentityKey: fact.targetIdentityKey }),
      ...(fact.targetPath === undefined ? {} : { targetPath: fact.targetPath }),
      targetName: fact.targetName,
      ...(fact.moduleSpecifier === undefined ? {} : { moduleSpecifier: fact.moduleSpecifier }),
      ...(fact.importedName === undefined ? {} : { importedName: fact.importedName }),
      startLine: fact.startLine,
      language: fact.language,
    })),
    environmentReferences: facts.environmentReferences.map((fact) => ({
      sourceIdentityKey: fact.sourceIdentityKey,
      name: fact.name,
      startLine: fact.startLine,
      language: fact.language,
    })),
    diagnostics: facts.diagnostics.map((diagnostic) => ({
      category: diagnostic.category,
      ...(diagnostic.code === undefined ? {} : { code: diagnostic.code }),
      ...(diagnostic.line === undefined ? {} : { line: diagnostic.line }),
    })),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function boundedString(value: unknown): string | null {
  return typeof value === 'string' && value.length <= 4_096 ? value : null;
}

function nonNegativeInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function language(value: unknown): CodeLanguage | null {
  return typeof value === 'string' ? (LANGUAGE_BY_NAME.get(value) ?? null) : null;
}

export function toCodeLanguage(value: unknown): CodeLanguage | null {
  return language(value);
}

function parseMetadata(value: unknown): CodeMetadata | undefined {
  if (!isRecord(value)) return undefined;
  const output: CodeMetadata = {};
  for (const [key, item] of Object.entries(value)) {
    if (item === null || typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean') {
      output[key] = item;
    } else if (Array.isArray(item) && item.every((entry) => typeof entry === 'string')) {
      output[key] = [...item];
    } else {
      return undefined;
    }
  }
  return output;
}

function parseEntity(value: unknown): EntityFact | null {
  if (!isRecord(value)) return null;
  const identityKey = boundedString(value['identityKey']);
  const entityType = boundedString(value['entityType']);
  const name = boundedString(value['name']);
  const path = boundedString(value['path']);
  const extractorName = boundedString(value['extractorName']);
  const extractorVersion = boundedString(value['extractorVersion']);
  if (!identityKey || !entityType || !name || !path || !extractorName || !extractorVersion) return null;
  const startLine = value['startLine'] === undefined ? undefined : nonNegativeInteger(value['startLine']);
  const endLine = value['endLine'] === undefined ? undefined : nonNegativeInteger(value['endLine']);
  if (value['startLine'] !== undefined && startLine === null) return null;
  if (value['endLine'] !== undefined && endLine === null) return null;
  const qualifiedName = value['qualifiedName'] === undefined ? undefined : boundedString(value['qualifiedName']);
  const entityLanguage = value['language'] === undefined ? undefined : language(value['language']);
  const visibility = value['visibility'] === undefined ? undefined : boundedString(value['visibility']);
  const metadata = value['metadata'] === undefined ? undefined : parseMetadata(value['metadata']);
  if (value['qualifiedName'] !== undefined && qualifiedName === null) return null;
  if (value['language'] !== undefined && entityLanguage === null) return null;
  if (value['visibility'] !== undefined && visibility === null) return null;
  if (value['metadata'] !== undefined && metadata === undefined) return null;
  return {
    identityKey, entityType, name, path, extractorName, extractorVersion,
    ...(qualifiedName === undefined || qualifiedName === null ? {} : { qualifiedName }),
    ...(startLine === undefined || startLine === null ? {} : { startLine }),
    ...(endLine === undefined || endLine === null ? {} : { endLine }),
    ...(entityLanguage === undefined || entityLanguage === null ? {} : { language: entityLanguage }),
    ...(visibility === undefined || visibility === null ? {} : { visibility }),
    ...(metadata === undefined ? {} : { metadata }),
  };
}

function parseRelationship(value: unknown): RelationshipFact | null {
  if (!isRecord(value)) return null;
  const identityKey = boundedString(value['identityKey']);
  const sourceIdentityKey = boundedString(value['sourceIdentityKey']);
  const relationshipType = boundedString(value['relationshipType']);
  const rawResolutionState = boundedString(value['resolutionState']);
  const resolutionState = rawResolutionState ? RESOLUTION_BY_NAME.get(rawResolutionState) : undefined;
  const evidenceFilePath = boundedString(value['evidenceFilePath']);
  const extractorName = boundedString(value['extractorName']);
  const extractorVersion = boundedString(value['extractorVersion']);
  if (
    !identityKey || !sourceIdentityKey || !relationshipType || !resolutionState ||
    !evidenceFilePath || !extractorName || !extractorVersion
  ) return null;
  const targetIdentityKey = value['targetIdentityKey'] === undefined ? undefined : boundedString(value['targetIdentityKey']);
  const unresolvedReference = value['unresolvedReference'] === undefined ? undefined : boundedString(value['unresolvedReference']);
  const startLine = value['evidenceStartLine'] === undefined ? undefined : nonNegativeInteger(value['evidenceStartLine']);
  const endLine = value['evidenceEndLine'] === undefined ? undefined : nonNegativeInteger(value['evidenceEndLine']);
  const metadata = value['metadata'] === undefined ? undefined : parseMetadata(value['metadata']);
  if (value['targetIdentityKey'] !== undefined && targetIdentityKey === null) return null;
  if (value['unresolvedReference'] !== undefined && unresolvedReference === null) return null;
  if (value['evidenceStartLine'] !== undefined && startLine === null) return null;
  if (value['evidenceEndLine'] !== undefined && endLine === null) return null;
  if (value['metadata'] !== undefined && metadata === undefined) return null;
  return {
    identityKey,
    sourceIdentityKey,
    ...(targetIdentityKey === undefined || targetIdentityKey === null ? {} : { targetIdentityKey }),
    relationshipType,
    resolutionState,
    ...(unresolvedReference === undefined || unresolvedReference === null ? {} : { unresolvedReference }),
    evidenceFilePath,
    ...(startLine === undefined || startLine === null ? {} : { evidenceStartLine: startLine }),
    ...(endLine === undefined || endLine === null ? {} : { evidenceEndLine: endLine }),
    extractorName,
    extractorVersion,
    ...(metadata === undefined ? {} : { metadata }),
  };
}

function parseImport(value: unknown): ImportFact | null {
  if (!isRecord(value)) return null;
  const sourceIdentityKey = boundedString(value['sourceIdentityKey']);
  const specifier = boundedString(value['specifier']);
  const startLine = nonNegativeInteger(value['startLine']);
  const itemLanguage = language(value['language']);
  const type = value['relationshipType'];
  const importedNames = value['importedNames'];
  if (
    !sourceIdentityKey || !specifier || startLine === null || !itemLanguage ||
    (type !== 'IMPORTS_FILE' && type !== 'RE_EXPORTS_FILE') ||
    !Array.isArray(importedNames) || !importedNames.every((item) => typeof item === 'string')
  ) return null;
  return { sourceIdentityKey, specifier, importedNames: [...importedNames], startLine, relationshipType: type, language: itemLanguage };
}

function parseExport(value: unknown): ExportFact | null {
  if (!isRecord(value)) return null;
  const exportName = boundedString(value['exportName']);
  const startLine = nonNegativeInteger(value['startLine']);
  if (!exportName || startLine === null) return null;
  const localName = value['localName'] === undefined ? undefined : boundedString(value['localName']);
  const targetIdentityKey = value['targetIdentityKey'] === undefined ? undefined : boundedString(value['targetIdentityKey']);
  const moduleSpecifier = value['moduleSpecifier'] === undefined ? undefined : boundedString(value['moduleSpecifier']);
  const importedName = value['importedName'] === undefined ? undefined : boundedString(value['importedName']);
  if (value['localName'] !== undefined && localName === null) return null;
  if (value['targetIdentityKey'] !== undefined && targetIdentityKey === null) return null;
  if (value['moduleSpecifier'] !== undefined && moduleSpecifier === null) return null;
  if (value['importedName'] !== undefined && importedName === null) return null;
  return {
    exportName,
    ...(localName === undefined || localName === null ? {} : { localName }),
    ...(targetIdentityKey === undefined || targetIdentityKey === null ? {} : { targetIdentityKey }),
    ...(moduleSpecifier === undefined || moduleSpecifier === null ? {} : { moduleSpecifier }),
    ...(importedName === undefined || importedName === null ? {} : { importedName }),
    startLine,
  };
}

function parseHeritage(value: unknown): HeritageFact | null {
  if (!isRecord(value)) return null;
  const sourceIdentityKey = boundedString(value['sourceIdentityKey']);
  const type = value['relationshipType'];
  const targetName = boundedString(value['targetName']);
  const startLine = nonNegativeInteger(value['startLine']);
  const itemLanguage = language(value['language']);
  if (
    !sourceIdentityKey || (type !== 'EXTENDS' && type !== 'IMPLEMENTS') ||
    !targetName || startLine === null || !itemLanguage
  ) return null;
  const targetIdentityKey = value['targetIdentityKey'] === undefined ? undefined : boundedString(value['targetIdentityKey']);
  const targetPath = value['targetPath'] === undefined ? undefined : boundedString(value['targetPath']);
  const moduleSpecifier = value['moduleSpecifier'] === undefined ? undefined : boundedString(value['moduleSpecifier']);
  const importedName = value['importedName'] === undefined ? undefined : boundedString(value['importedName']);
  if (value['targetIdentityKey'] !== undefined && targetIdentityKey === null) return null;
  if (value['targetPath'] !== undefined && targetPath === null) return null;
  if (value['moduleSpecifier'] !== undefined && moduleSpecifier === null) return null;
  if (value['importedName'] !== undefined && importedName === null) return null;
  return {
    sourceIdentityKey,
    relationshipType: type,
    targetName,
    ...(targetIdentityKey === undefined || targetIdentityKey === null ? {} : { targetIdentityKey }),
    ...(targetPath === undefined || targetPath === null ? {} : { targetPath }),
    ...(moduleSpecifier === undefined || moduleSpecifier === null ? {} : { moduleSpecifier }),
    ...(importedName === undefined || importedName === null ? {} : { importedName }),
    startLine,
    language: itemLanguage,
  };
}

function parseCall(value: unknown): CallFact | null {
  if (!isRecord(value)) return null;
  const sourceIdentityKey = boundedString(value['sourceIdentityKey']);
  const targetName = boundedString(value['targetName']);
  const startLine = nonNegativeInteger(value['startLine']);
  const itemLanguage = language(value['language']);
  const targetIdentityKey = value['targetIdentityKey'] === undefined ? undefined : boundedString(value['targetIdentityKey']);
  const targetPath = value['targetPath'] === undefined ? undefined : boundedString(value['targetPath']);
  const moduleSpecifier = value['moduleSpecifier'] === undefined ? undefined : boundedString(value['moduleSpecifier']);
  const importedName = value['importedName'] === undefined ? undefined : boundedString(value['importedName']);
  if (!sourceIdentityKey || !targetName || startLine === null || !itemLanguage) return null;
  if (value['targetIdentityKey'] !== undefined && targetIdentityKey === null) return null;
  if (value['targetPath'] !== undefined && targetPath === null) return null;
  if (value['moduleSpecifier'] !== undefined && moduleSpecifier === null) return null;
  if (value['importedName'] !== undefined && importedName === null) return null;
  return {
    sourceIdentityKey,
    ...(targetIdentityKey === undefined || targetIdentityKey === null ? {} : { targetIdentityKey }),
    ...(targetPath === undefined || targetPath === null ? {} : { targetPath }),
    targetName,
    ...(moduleSpecifier === undefined || moduleSpecifier === null ? {} : { moduleSpecifier }),
    ...(importedName === undefined || importedName === null ? {} : { importedName }),
    startLine,
    language: itemLanguage,
  };
}

function parseEnvironmentReference(value: unknown): EnvironmentReferenceFact | null {
  if (!isRecord(value)) return null;
  const sourceIdentityKey = boundedString(value['sourceIdentityKey']);
  const name = boundedString(value['name']);
  const startLine = nonNegativeInteger(value['startLine']);
  const itemLanguage = language(value['language']);
  if (!sourceIdentityKey || !name || startLine === null || !itemLanguage) return null;
  return { sourceIdentityKey, name, startLine, language: itemLanguage };
}

function parseDiagnostic(value: unknown): ParseDiagnostic | null {
  if (!isRecord(value)) return null;
  const rawCategory = value['category'];
  const category = typeof rawCategory === 'string' ? DIAGNOSTIC_CATEGORY_BY_NAME.get(rawCategory) : undefined;
  if (!category) return null;
  const code = value['code'] === undefined ? undefined : nonNegativeInteger(value['code']);
  const line = value['line'] === undefined ? undefined : nonNegativeInteger(value['line']);
  if (value['code'] !== undefined && code === null) return null;
  if (value['line'] !== undefined && line === null) return null;
  return {
    category,
    ...(code === undefined || code === null ? {} : { code }),
    ...(line === undefined || line === null ? {} : { line }),
  };
}

export function deserializeFileParseFacts(value: unknown): FileParseFacts | null {
  if (!isRecord(value) || value['version'] !== 1) return null;
  const path = boundedString(value['path']);
  const itemLanguage = language(value['language']);
  const fileEntity = parseEntity(value['fileEntity']);
  const entities = value['entities'];
  const relationships = value['relationships'];
  const imports = value['imports'];
  const exportsValue = value['exports'] ?? [];
  const heritageValue = value['heritage'] ?? [];
  const calls = value['calls'];
  const environmentReferences = value['environmentReferences'];
  const diagnostics = value['diagnostics'];
  if (
    !path || !itemLanguage || !fileEntity || !Array.isArray(entities) ||
    !Array.isArray(relationships) || !Array.isArray(imports) ||
    !Array.isArray(exportsValue) || !Array.isArray(heritageValue) ||
    !Array.isArray(calls) || !Array.isArray(environmentReferences) || !Array.isArray(diagnostics)
  ) return null;

  const parsedEntities = entities.map(parseEntity);
  const parsedRelationships = relationships.map(parseRelationship);
  const parsedImports = imports.map(parseImport);
  const parsedExports = exportsValue.map(parseExport);
  const parsedHeritage = heritageValue.map(parseHeritage);
  const parsedCalls = calls.map(parseCall);
  const parsedEnvironment = environmentReferences.map(parseEnvironmentReference);
  const parsedDiagnostics = diagnostics.map(parseDiagnostic);
  if (
    parsedEntities.includes(null) || parsedRelationships.includes(null) ||
    parsedImports.includes(null) || parsedExports.includes(null) ||
    parsedHeritage.includes(null) || parsedCalls.includes(null) ||
    parsedEnvironment.includes(null) || parsedDiagnostics.includes(null)
  ) return null;
  return {
    version: 1,
    path,
    language: itemLanguage,
    fileEntity,
    entities: parsedEntities.filter((item): item is EntityFact => item !== null),
    relationships: parsedRelationships.filter((item): item is RelationshipFact => item !== null),
    imports: parsedImports.filter((item): item is ImportFact => item !== null),
    exports: parsedExports.filter((item): item is ExportFact => item !== null),
    heritage: parsedHeritage.filter((item): item is HeritageFact => item !== null),
    calls: parsedCalls.filter((item): item is CallFact => item !== null),
    environmentReferences: parsedEnvironment.filter((item): item is EnvironmentReferenceFact => item !== null),
    diagnostics: parsedDiagnostics.filter((item): item is ParseDiagnostic => item !== null),
  };
}
