import { entityIdentityKey, relationshipIdentityKey } from './github.code-analysis.identity.js';
import type {
  CodeLanguage,
  EntityFact,
  FileParseFacts,
  ParseSourceInput,
  RelationshipFact,
} from './github.code-analysis.types.js';

const VERSION = '1';
const EXTRACTOR_NAME = 'deterministic-manifest-schema';
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

function createFileEntity(path: string, language: CodeLanguage): EntityFact {
  return {
    identityKey: entityIdentityKey('FILE', path, path, undefined),
    entityType: 'FILE',
    name: path.slice(path.lastIndexOf('/') + 1),
    qualifiedName: path,
    path,
    language,
    extractorName: EXTRACTOR_NAME,
    extractorVersion: VERSION,
  };
}

function emptyFacts(input: ParseSourceInput): FileParseFacts {
  return {
    version: 1,
    path: input.path,
    language: input.language,
    fileEntity: createFileEntity(input.path, input.language),
    entities: [],
    relationships: [],
    imports: [],
    exports: [],
    heritage: [],
    calls: [],
    environmentReferences: [],
    diagnostics: [],
  };
}

function lineAt(content: string, offset: number): number {
  return content.slice(0, Math.max(0, offset)).split('\n').length;
}

function addEntity(
  facts: FileParseFacts,
  type: string,
  name: string,
  qualifiedName: string,
  startLine: number | undefined,
  metadata?: EntityFact['metadata'],
): EntityFact {
  const entity: EntityFact = {
    identityKey: entityIdentityKey(type, facts.path, qualifiedName, startLine),
    entityType: type,
    name,
    qualifiedName,
    path: facts.path,
    ...(startLine === undefined ? {} : { startLine, endLine: startLine }),
    language: facts.language,
    extractorName: EXTRACTOR_NAME,
    extractorVersion: VERSION,
    ...(metadata ? { metadata } : {}),
  };
  facts.entities.push(entity);
  return entity;
}

function addRelationship(
  facts: FileParseFacts,
  source: string,
  type: string,
  target: string | undefined,
  resolutionState: RelationshipFact['resolutionState'],
  line: number | undefined,
  unresolvedReference?: string,
  metadata?: RelationshipFact['metadata'],
): void {
  facts.relationships.push({
    identityKey: relationshipIdentityKey(type, source, target, unresolvedReference, facts.path, line, EXTRACTOR_NAME),
    sourceIdentityKey: source,
    ...(target ? { targetIdentityKey: target } : {}),
    relationshipType: type,
    resolutionState,
    ...(unresolvedReference ? { unresolvedReference } : {}),
    evidenceFilePath: facts.path,
    ...(line === undefined ? {} : { evidenceStartLine: line, evidenceEndLine: line }),
    extractorName: EXTRACTOR_NAME,
    extractorVersion: VERSION,
    ...(metadata ? { metadata } : {}),
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function addPackage(facts: FileParseFacts, name: string, constraint: string, kind: string, line?: number): void {
  if (!name || name.length > 512 || name.includes('\0')) return;
  const qualifiedName = `${name}@${constraint}`;
  const entity = addEntity(facts, 'PACKAGE', name, qualifiedName, line, {
    versionConstraint: constraint,
    dependencyKind: kind,
  });
  addRelationship(facts, facts.fileEntity.identityKey, 'DECLARES_PACKAGE', entity.identityKey, 'RESOLVED', line);
}

function parsePackageJson(input: ParseSourceInput, facts: FileParseFacts): boolean {
  if (input.path.slice(input.path.lastIndexOf('/') + 1).toLowerCase() !== 'package.json') return false;
  let value: unknown;
  try {
    value = JSON.parse(input.content);
  } catch {
    facts.diagnostics.push({ category: 'syntax_error' });
    return true;
  }
  if (!isRecord(value)) return true;
  if (typeof value['name'] === 'string' && value['name'].length > 0 && value['name'].length <= 214) {
    facts.fileEntity.metadata = { packageName: value['name'] };
  }
  const sections: Array<[string, string]> = [
    ['dependencies', 'production'],
    ['devDependencies', 'development'],
    ['optionalDependencies', 'optional'],
    ['peerDependencies', 'peer'],
  ];
  for (const [section, kind] of sections) {
    const packages = value[section];
    if (!isRecord(packages)) continue;
    for (const [name, constraint] of Object.entries(packages)) {
      if (typeof constraint === 'string') addPackage(facts, name, constraint, kind);
    }
  }
  return true;
}

function parsePnpmLock(input: ParseSourceInput, facts: FileParseFacts): boolean {
  if (input.path.slice(input.path.lastIndexOf('/') + 1).toLowerCase() !== 'pnpm-lock.yaml') return false;
  let inPackages = false;
  for (const [index, line] of input.content.split('\n').entries()) {
    if (/^packages:\s*$/.test(line)) {
      inPackages = true;
      continue;
    }
    if (inPackages && /^[^\s#][^:]*:\s*$/.test(line)) break;
    if (!inPackages || !/^\s{2,4}['"]?\/?(@?[^:'"]+@[^:'"]+)['"]?:\s*$/.test(line)) continue;
    const match = /^\s{2,4}['"]?\/?(.+?)['"]?:\s*$/.exec(line);
    const rawValue = match?.[1];
    if (!rawValue) continue;
    const value = rawValue.replace(/\([^)]*\)$/, '');
    const separator = value.lastIndexOf('@');
    if (separator <= 0 || separator === value.length - 1) continue;
    const name = value.slice(0, separator);
    const version = value.slice(separator + 1).replace(/^npm:/, '');
    if (name.startsWith('@') && name.indexOf('/') < 0) continue;
    addPackage(facts, name, version, 'locked', index + 1);
  }
  return true;
}

function parseRequirements(input: ParseSourceInput, facts: FileParseFacts): boolean {
  const basename = input.path.slice(input.path.lastIndexOf('/') + 1).toLowerCase();
  if (!['requirements.txt', 'requirements-dev.txt'].includes(basename)) return false;
  for (const [index, line] of input.content.split('\n').entries()) {
    const normalized = line.replace(/\s+#.*$/, '').trim();
    const match = /^([A-Za-z0-9][A-Za-z0-9_.-]*)(.*)$/.exec(normalized);
    if (!match?.[1]) continue;
    const constraint = match[2]?.trim() ?? '';
    if (/^(?:;|#|\[)/.test(constraint)) continue;
    addPackage(facts, match[1], constraint.slice(0, 200), 'python', index + 1);
  }
  return true;
}

function parseTomlDependencies(input: ParseSourceInput, facts: FileParseFacts): boolean {
  const basename = input.path.slice(input.path.lastIndexOf('/') + 1).toLowerCase();
  if (!['pyproject.toml', 'cargo.toml'].includes(basename)) return false;
  let section = '';
  for (const [index, line] of input.content.split('\n').entries()) {
    const header = /^\s*\[([^\]]+)\]\s*(?:#.*)?$/.exec(line);
    if (header?.[1]) {
      section = header[1].toLowerCase();
      continue;
    }
    if (!/(?:^|\.)dependencies(?:\.|$)/.test(section) && !['dependencies', 'dev-dependencies', 'build-dependencies'].includes(section)) continue;
    const assignment = /^\s*([A-Za-z0-9_.-]+)\s*=\s*(.+?)\s*(?:#.*)?$/.exec(line);
    if (!assignment?.[1] || !assignment[2]) continue;
    const constraint = /version\s*=\s*["']([^"']+)["']/.exec(assignment[2])?.[1] ??
      /^['"]([^'"]+)['"]$/.exec(assignment[2])?.[1] ?? '';
    const kind = /dev-dependencies/.test(section) ? 'development' : 'manifest';
    addPackage(facts, assignment[1], constraint, kind, index + 1);
  }
  return true;
}

function parseGoMod(input: ParseSourceInput, facts: FileParseFacts): boolean {
  if (input.path.slice(input.path.lastIndexOf('/') + 1).toLowerCase() !== 'go.mod') return false;
  let inRequire = false;
  for (const [index, line] of input.content.split('\n').entries()) {
    const cleaned = line.replace(/\/\/.*$/, '').trim();
    if (!cleaned) continue;
    const moduleDecl = /^module\s+([^\s]+)$/.exec(cleaned);
    if (moduleDecl?.[1]) {
      facts.fileEntity.metadata = { goModule: moduleDecl[1] };
      continue;
    }
    if (/^require\s*\($/.test(cleaned)) {
      inRequire = true;
      continue;
    }
    if (cleaned === ')') {
      inRequire = false;
      continue;
    }
    const module = /^require\s+([^\s]+)\s+(v[^\s]+)|^([^\s]+)\s+(v[^\s]+)/.exec(cleaned);
    const name = module?.[1] ?? module?.[3];
    const version = module?.[2] ?? module?.[4];
    if (name && version && (inRequire || cleaned.startsWith('require '))) {
      addPackage(facts, name, version, 'go', index + 1);
    }
  }
  return true;
}

function parsePom(input: ParseSourceInput, facts: FileParseFacts): boolean {
  if (input.path.slice(input.path.lastIndexOf('/') + 1).toLowerCase() !== 'pom.xml') return false;
  const content = input.content.replace(/<!--[\s\S]*?-->/g, '');
  const dependencyBlock = /<dependency\b[^>]*>([\s\S]*?)<\/dependency>/gi;
  for (const block of content.matchAll(dependencyBlock)) {
    const body = block[1];
    if (!body) continue;
    const group = /<groupId>\s*([^<\s]+)\s*<\/groupId>/i.exec(body)?.[1];
    const artifact = /<artifactId>\s*([^<\s]+)\s*<\/artifactId>/i.exec(body)?.[1];
    const version = /<version>\s*([^<\s]+)\s*<\/version>/i.exec(body)?.[1] ?? '';
    if (group && artifact) addPackage(facts, `${group}:${artifact}`, version, 'maven');
  }
  return true;
}

function parseGradle(input: ParseSourceInput, facts: FileParseFacts): boolean {
  const basename = input.path.slice(input.path.lastIndexOf('/') + 1).toLowerCase();
  if (!['build.gradle', 'build.gradle.kts'].includes(basename)) return false;
  const declaration = /\b(?:implementation|api|compileOnly|runtimeOnly|testImplementation|testRuntimeOnly)\s*(?:\(\s*)?['"]([^:'"]+):([^:'"]+):([^'"]+)['"]/g;
  for (const match of input.content.matchAll(declaration)) {
    if (match[1] && match[2] && match[3]) {
      addPackage(facts, `${match[1]}:${match[2]}`, match[3], 'gradle', lineAt(input.content, match.index ?? 0));
    }
  }
  return true;
}

function parseCsproj(input: ParseSourceInput, facts: FileParseFacts): boolean {
  if (!input.path.toLowerCase().endsWith('.csproj')) return false;
  const content = input.content.replace(/<!--[\s\S]*?-->/g, '');
  const reference = /<PackageReference\b([^>]*)>/gi;
  for (const match of content.matchAll(reference)) {
    const attributes = match[1] ?? '';
    const name = /\bInclude\s*=\s*["']([^"']+)["']/i.exec(attributes)?.[1];
    const version = /\bVersion\s*=\s*["']([^"']+)["']/i.exec(attributes)?.[1] ?? '';
    if (name) addPackage(facts, name, version, 'nuget', lineAt(content, match.index ?? 0));
  }
  return true;
}

function addEnvironmentReferences(input: ParseSourceInput, facts: FileParseFacts): void {
  const seen = new Set<string>();
  const recordEnv = (name: string, line: number) => {
    if (!ENV_NAME.test(name)) return;
    const dedupe = `${name}:${line}`;
    if (seen.has(dedupe)) return;
    seen.add(dedupe);
    facts.environmentReferences.push({
      sourceIdentityKey: facts.fileEntity.identityKey,
      name,
      startLine: line,
      language: input.language,
    });
  };
  const patterns = [
    /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g,
    /\$\{\{\s*(?:env|secrets)\.([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g,
  ];
  const lowerPath = input.path.toLowerCase();
  if (lowerPath.includes('dockerfile') || lowerPath.includes('compose')) {
    patterns.push(/^\s*ENV\s+([A-Za-z_][A-Za-z0-9_]*)\b/gm);
    patterns.push(/^\s*-\s*([A-Za-z_][A-Za-z0-9_]*)(?:\s*=.*)?\s*$/gm);
  }
  for (const pattern of patterns) {
    for (const match of input.content.matchAll(pattern)) {
      const name = match[1];
      if (name) recordEnv(name, lineAt(input.content, match.index ?? 0));
    }
  }
}

function parsePrismaSchema(input: ParseSourceInput, facts: FileParseFacts): boolean {
  if (!input.path.toLowerCase().endsWith('.prisma')) return false;
  interface ModelInfo {
    name: string;
    kind: 'DATABASE_MODEL' | 'DATABASE_ENUM';
    identityKey: string;
    fields: Map<string, { key: string; type: string; line: number }>;
  }
  const models: ModelInfo[] = [];
  let current: ModelInfo | null = null;
  for (const [index, line] of input.content.split('\n').entries()) {
    const modelStart = /^\s*(model|view|enum)\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{/.exec(line);
    if (modelStart?.[2]) {
      const kind = modelStart[1] === 'enum' ? 'DATABASE_ENUM' : 'DATABASE_MODEL';
      const entity = addEntity(facts, kind, modelStart[2], modelStart[2], index + 1, {
        declarationKind: modelStart[1] ?? 'model',
      });
      current = { name: modelStart[2], kind, identityKey: entity.identityKey, fields: new Map() };
      models.push(current);
      continue;
    }
    if (/^\s*\}\s*(?:\/\/.*)?$/.test(line)) {
      current = null;
      continue;
    }
    if (!current || /^\s*(?:\/\/|@@|$)/.test(line)) continue;
    const field = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s+([A-Za-z_][A-Za-z0-9_]*(?:\[\])?\??)(.*)$/.exec(line);
    if (!field?.[1] || !field[2]) continue;
    const fieldType = field[2].replace(/[?[\]]/g, '');
    const fieldName = field[1];
    const fieldEntity = addEntity(facts, 'DATABASE_FIELD', fieldName, `${current.name}.${fieldName}`, index + 1, {
      fieldType,
      optional: field[2].endsWith('?'),
      list: field[2].includes('[]'),
      primaryKey: /@id\b/.test(field[3] ?? ''),
      unique: /@unique\b/.test(field[3] ?? ''),
      relationField: /@relation\b/.test(field[3] ?? ''),
    });
    current.fields.set(fieldName, { key: fieldEntity.identityKey, type: fieldType, line: index + 1 });
    addRelationship(facts, current.identityKey, 'HAS_FIELD', fieldEntity.identityKey, 'RESOLVED', index + 1);
  }

  const modelsByName = new Map<string, ModelInfo>();
  for (const model of models) {
    if (model.kind === 'DATABASE_MODEL') modelsByName.set(model.name, model);
  }
  const scalarTypes = new Set(['String', 'Boolean', 'Int', 'BigInt', 'Float', 'Decimal', 'DateTime', 'Json', 'Bytes']);
  for (const model of models) {
    if (model.kind !== 'DATABASE_MODEL') continue;
    for (const field of model.fields.values()) {
      if (scalarTypes.has(field.type)) continue;
      const target = modelsByName.get(field.type);
      if (target) {
        addRelationship(
          facts,
          field.key,
          'RELATES_TO_MODEL',
          target.identityKey,
          'RESOLVED',
          field.line,
          undefined,
          { relation: 'Prisma model type reference' },
        );
      } else {
        const enumMatch = models.find((item) => item.kind === 'DATABASE_ENUM' && item.name === field.type);
        if (!enumMatch) {
          addRelationship(
            facts,
            field.key,
            'RELATES_TO_MODEL',
            undefined,
            'UNRESOLVED',
            field.line,
            field.type,
            { relation: 'Prisma model type reference' },
          );
        }
      }
    }
  }
  return true;
}

function stripSqlComments(content: string): string {
  return content
    .replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '))
    .replace(/--[^\n]*/g, (comment) => comment.replace(/[^\n]/g, ' '));
}

function closingParen(content: string, opening: number): number {
  let depth = 0;
  let quote = '';
  for (let index = opening; index < content.length; index += 1) {
    const character = content[index];
    if (quote) {
      if (character === quote && content[index + 1] === quote) index += 1;
      else if (character === quote) quote = '';
      continue;
    }
    if (character === '"' || character === '`' || character === "'") {
      quote = character;
      continue;
    }
    if (character === '(') depth += 1;
    if (character === ')' && --depth === 0) return index;
  }
  return -1;
}

function splitSqlDefinitions(content: string): Array<{ text: string; offset: number }> {
  const definitions: Array<{ text: string; offset: number }> = [];
  let start = 0;
  let depth = 0;
  let quote = '';
  for (let index = 0; index < content.length; index += 1) {
    const character = content[index];
    if (quote) {
      if (character === quote && content[index + 1] === quote) index += 1;
      else if (character === quote) quote = '';
      continue;
    }
    if (character === '"' || character === '`' || character === "'") {
      quote = character;
      continue;
    }
    if (character === '(') depth += 1;
    else if (character === ')') depth -= 1;
    else if (character === ',' && depth === 0) {
      const slice = content.slice(start, index);
      const trimmed = slice.trim();
      if (trimmed) {
        const leadingSpaces = slice.length - slice.trimStart().length;
        definitions.push({ text: trimmed, offset: start + leadingSpaces });
      }
      start = index + 1;
    }
  }
  const tailSlice = content.slice(start);
  const tail = tailSlice.trim();
  if (tail) {
    const leadingSpaces = tailSlice.length - tailSlice.trimStart().length;
    definitions.push({ text: tail, offset: start + leadingSpaces });
  }
  return definitions;
}

function unquoteIdentifier(value: string): string {
  const trimmed = value.trim();
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith('`') && trimmed.endsWith('`'))) {
    return trimmed.slice(1, -1);
  }
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) return trimmed.slice(1, -1);
  return trimmed;
}

function parseSql(input: ParseSourceInput, facts: FileParseFacts): boolean {
  if (!input.path.toLowerCase().endsWith('.sql')) return false;
  const content = stripSqlComments(input.content);
  const createTable = /\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?((?:"[^"]+"|`[^`]+`|\[[^\]]+\]|[A-Za-z_][A-Za-z0-9_$.]*))\s*\(/gi;
  const tableEntities = new Map<string, EntityFact>();
  const fieldsByTable = new Map<string, Map<string, EntityFact>>();
  const deferred: Array<{ fieldKey: string; tableName: string; line: number }> = [];

  for (const match of content.matchAll(createTable)) {
    const rawName = match[1];
    if (!rawName || match.index === undefined) continue;
    const tableName = unquoteIdentifier(rawName.split('.').at(-1) ?? rawName);
    const opening = match.index + match[0].lastIndexOf('(');
    const closing = closingParen(content, opening);
    if (closing < 0) {
      facts.diagnostics.push({ category: 'syntax_error', line: lineAt(content, match.index) });
      continue;
    }
    const tableLine = lineAt(content, match.index);
    const table = addEntity(facts, 'DATABASE_MODEL', tableName, tableName, tableLine, { dialect: 'sql' });
    tableEntities.set(tableName.toLowerCase(), table);
    const definitions = splitSqlDefinitions(content.slice(opening + 1, closing));
    const fields = new Map<string, EntityFact>();
    fieldsByTable.set(tableName.toLowerCase(), fields);

    for (const definitionItem of definitions) {
      const definition = definitionItem.text;
      const definitionLine = lineAt(content, opening + 1 + definitionItem.offset);
      const tableForeign = /^(?:CONSTRAINT\s+(?:"[^"]+"|[A-Za-z0-9_$.]+)\s+)?FOREIGN\s+KEY\s*\(([^)]+)\)\s*REFERENCES\s+([^\s(]+)\s*\(([^)]+)\)/i.exec(definition);
      if (tableForeign?.[1] && tableForeign[2]) {
        const fieldName = unquoteIdentifier(tableForeign[1].split(',')[0] ?? '');
        const field = fields.get(fieldName.toLowerCase());
        if (field) {
          deferred.push({
            fieldKey: field.identityKey,
            tableName: unquoteIdentifier(tableForeign[2].split('.').at(-1) ?? tableForeign[2]),
            line: definitionLine,
          });
        }
        continue;
      }
      if (/^(?:CONSTRAINT|PRIMARY\s+KEY|UNIQUE|CHECK|FOREIGN\s+KEY)\b/i.test(definition)) continue;
      const column = /^((?:"[^"]+"|`[^`]+`|\[[^\]]+\]|[A-Za-z_][A-Za-z0-9_$]*))\s+([A-Za-z_][A-Za-z0-9_$]*(?:\s+(?:varying|precision|with|without|time|zone))*?(?:\s*\([^)]*\))?)/i.exec(definition);
      if (!column?.[1] || !column[2]) continue;
      const fieldName = unquoteIdentifier(column[1]);
      const fieldEntity = addEntity(facts, 'DATABASE_FIELD', fieldName, `${tableName}.${fieldName}`, definitionLine, {
        fieldType: column[2].trim().slice(0, 128),
        primaryKey: /\bPRIMARY\s+KEY\b/i.test(definition),
        nullable: !/\bNOT\s+NULL\b/i.test(definition),
        dialect: 'sql',
      });
      fields.set(fieldName.toLowerCase(), fieldEntity);
      addRelationship(facts, table.identityKey, 'HAS_FIELD', fieldEntity.identityKey, 'RESOLVED', definitionLine);
      const inlineForeign = /\bREFERENCES\s+([^\s(]+)\s*\(/i.exec(definition);
      if (inlineForeign?.[1]) {
        deferred.push({
          fieldKey: fieldEntity.identityKey,
          tableName: unquoteIdentifier(inlineForeign[1].split('.').at(-1) ?? inlineForeign[1]),
          line: definitionLine,
        });
      }
    }
  }

  const alterForeign = /\bALTER\s+TABLE\s+((?:"[^"]+"|`[^`]+`|\[[^\]]+\]|[A-Za-z_][A-Za-z0-9_$.]*))\s+ADD\s+(?:CONSTRAINT\s+(?:"[^"]+"|[A-Za-z0-9_$.]+)\s+)?FOREIGN\s+KEY\s*\(([^)]+)\)\s*REFERENCES\s+([^\s(]+)\s*\(/gi;
  for (const match of content.matchAll(alterForeign)) {
    const rawSourceTable = match[1];
    const rawColumn = match[2];
    const rawTargetTable = match[3];
    if (!rawSourceTable || !rawColumn || !rawTargetTable || match.index === undefined) continue;
    const sourceTableName = unquoteIdentifier(rawSourceTable.split('.').at(-1) ?? rawSourceTable);
    const columnName = unquoteIdentifier(rawColumn.split(',')[0] ?? '');
    const targetTableName = unquoteIdentifier(rawTargetTable.split('.').at(-1) ?? rawTargetTable);
    const line = lineAt(content, match.index);
    const sourceField = fieldsByTable.get(sourceTableName.toLowerCase())?.get(columnName.toLowerCase());
    const sourceKey = sourceField?.identityKey ?? tableEntities.get(sourceTableName.toLowerCase())?.identityKey;
    if (sourceKey) {
      deferred.push({ fieldKey: sourceKey, tableName: targetTableName, line });
    }
  }

  for (const reference of deferred) {
    const target = tableEntities.get(reference.tableName.toLowerCase());
    addRelationship(
      facts,
      reference.fieldKey,
      'REFERENCES_DATABASE_MODEL',
      target?.identityKey,
      target ? 'RESOLVED' : 'UNRESOLVED',
      reference.line,
      target ? undefined : reference.tableName,
      { dialect: 'sql' },
    );
  }
  return true;
}

function parseOpenApiYaml(input: ParseSourceInput, facts: FileParseFacts): boolean {
  if (!/\.ya?ml$/i.test(input.path) || (
    !/(?:^|\/)(?:openapi|swagger)[^/]*\.ya?ml$/i.test(input.path) &&
    !/^\s*openapi\s*:/m.test(input.content)
  )) return false;

  const lines = input.content.split('\n');
  let inPaths = false;
  let pathsIndent = -1;
  let pathIndent = -1;
  let methodIndent = -1;
  let currentPath: string | null = null;
  let currentMethod: string | null = null;
  let methodLine = 1;
  let operationId: string | null = null;
  let requestSchema: string | null = null;
  let responseSchema: string | null = null;
  let inRequest = false;
  let inResponses = false;

  const flushMethod = () => {
    if (!currentPath || !currentMethod) return;
    const qualifiedName = `${currentMethod.toUpperCase()} ${currentPath}`;
    const endpoint = addEntity(facts, 'API_ENDPOINT', qualifiedName, qualifiedName, methodLine, {
      httpMethod: currentMethod.toUpperCase(),
      routePath: currentPath,
      framework: 'openapi',
      ...(operationId ? { operationId } : {}),
      ...(requestSchema ? { requestSchema } : {}),
      ...(responseSchema ? { responseSchema } : {}),
    });
    addRelationship(facts, facts.fileEntity.identityKey, 'DECLARES_ENDPOINT', endpoint.identityKey, 'RESOLVED', methodLine);
    currentMethod = null;
    operationId = null;
    requestSchema = null;
    responseSchema = null;
    inRequest = false;
    inResponses = false;
  };

  for (const [index, line] of lines.entries()) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const indent = line.length - line.trimStart().length;

    if (!inPaths) {
      if (/^paths:\s*(?:#.*)?$/.test(trimmed)) {
        inPaths = true;
        pathsIndent = indent;
      }
      continue;
    }

    if (indent <= pathsIndent) {
      flushMethod();
      inPaths = false;
      currentPath = null;
      continue;
    }

    const pathMatch = /^(\/[^:\s]+):\s*(?:#.*)?$/.exec(trimmed);
    if (pathMatch?.[1] && (pathIndent < 0 || indent <= pathIndent)) {
      flushMethod();
      pathIndent = indent;
      methodIndent = -1;
      currentPath = pathMatch[1];
      continue;
    }

    const methodMatch = /^(get|post|put|patch|delete|options|head):\s*(?:#.*)?$/i.exec(trimmed);
    if (currentPath && methodMatch?.[1] && indent > pathIndent && (methodIndent < 0 || indent <= methodIndent)) {
      flushMethod();
      methodIndent = indent;
      currentMethod = methodMatch[1];
      methodLine = index + 1;
      continue;
    }

    if (currentMethod && indent > methodIndent) {
      if (/^requestBody:\s*/.test(trimmed)) {
        inRequest = true;
        inResponses = false;
      } else if (/^responses:\s*/.test(trimmed)) {
        inResponses = true;
        inRequest = false;
      }
      const id = /^operationId:\s*["']?([A-Za-z0-9_.-]+)/.exec(trimmed)?.[1];
      if (id) operationId = id;
      const schema = /^\$ref:\s*["']?#\/components\/schemas\/([A-Za-z0-9_.-]+)/.exec(trimmed)?.[1];
      if (schema && inRequest) requestSchema = schema;
      if (schema && inResponses) responseSchema = schema;
    }
  }
  flushMethod();
  return true;
}

function parseOpenApiJson(input: ParseSourceInput, facts: FileParseFacts): boolean {
  if (!input.path.toLowerCase().endsWith('.json')) return false;
  let document: unknown;
  try {
    document = JSON.parse(input.content);
  } catch {
    facts.diagnostics.push({ category: 'syntax_error' });
    return true;
  }
  if (!isRecord(document)) return true;
  if (typeof document['openapi'] !== 'string' && typeof document['swagger'] !== 'string') return false;
  if (!isRecord(document['paths'])) return true;
  for (const [routePath, operations] of Object.entries(document['paths'])) {
    if (!isRecord(operations)) continue;
    for (const [method, operation] of Object.entries(operations)) {
      if (!/^(?:get|post|put|patch|delete|options|head)$/i.test(method) || !isRecord(operation)) continue;
      const qualifiedName = `${method.toUpperCase()} ${routePath}`;
      const line = lineAt(input.content, input.content.indexOf(`"${routePath}"`));
      const endpoint = addEntity(facts, 'API_ENDPOINT', qualifiedName, qualifiedName, line, {
        httpMethod: method.toUpperCase(),
        routePath,
        framework: 'openapi',
        ...(typeof operation['operationId'] === 'string' ? { operationId: operation['operationId'] } : {}),
      });
      addRelationship(facts, facts.fileEntity.identityKey, 'DECLARES_ENDPOINT', endpoint.identityKey, 'RESOLVED', line);
    }
  }
  return true;
}

function parseYamlConfiguration(input: ParseSourceInput, facts: FileParseFacts): boolean {
  const lowerPath = input.path.toLowerCase();
  const isYaml = /\.(?:yaml|yml)$/i.test(lowerPath);
  const basename = lowerPath.slice(lowerPath.lastIndexOf('/') + 1);
  const isDockerfile = basename === 'dockerfile' || basename.startsWith('dockerfile.') || basename.endsWith('.dockerfile');
  if ((!isYaml && !isDockerfile) || (isYaml && /(?:openapi|swagger).*\.ya?ml$/i.test(lowerPath))) return false;
  const workflow = lowerPath.includes('.github/workflows/');
  const compose = /^docker-compose(?:\.[^/]+)?\.ya?ml$/.test(basename);
  const render = basename === 'render.yaml';
  const appConfig = /(?:^|\/)(?:application|config)\.[^.]+\.ya?ml$/.test(lowerPath);
  if (!workflow && !isDockerfile && !compose && !render && !appConfig) return false;
  const kind = workflow
    ? 'GitHub Actions workflow'
    : isDockerfile
      ? 'Dockerfile'
      : compose
        ? 'Docker Compose'
        : render
          ? 'Render Blueprint'
          : 'application configuration';
  const config = addEntity(facts, 'CONFIGURATION', kind, `${kind}:${input.path}`, 1, { configurationKind: kind });
  addRelationship(facts, facts.fileEntity.identityKey, 'DECLARES_CONFIGURATION', config.identityKey, 'RESOLVED', 1);
  const lines = input.content.split('\n');
  for (const [index, line] of lines.entries()) {
    if (workflow) {
      const action = /^\s*(?:-\s*)?uses:\s*["']?([^\s"']+)["']?\s*(?:#.*)?$/.exec(line)?.[1];
      if (action) {
        const at = action.lastIndexOf('@');
        addPackage(facts, at > 0 ? action.slice(0, at) : action, at > 0 ? action.slice(at + 1) : '', 'github-action', index + 1);
      }
    }
    if (isDockerfile || compose) {
      const image = /^\s*(?:FROM|image:)\s*["']?([^\s"']+)/i.exec(line)?.[1];
      if (image && !image.startsWith('$')) {
        const at = image.lastIndexOf(':');
        addPackage(
          facts,
          at > image.lastIndexOf('/') ? image.slice(0, at) : image,
          at > image.lastIndexOf('/') ? image.slice(at + 1) : 'latest',
          'container-image',
          index + 1,
        );
      }
    }
  }
  return true;
}

function parseGenericJson(input: ParseSourceInput, facts: FileParseFacts): boolean {
  if (!input.path.toLowerCase().endsWith('.json')) return false;
  if (parseOpenApiJson(input, facts)) return true;
  const basename = input.path.slice(input.path.lastIndexOf('/') + 1).toLowerCase();
  if (/^tsconfig(?:\.[^/]+)?\.json$/.test(basename)) {
    const config = addEntity(facts, 'CONFIGURATION', 'TypeScript config', `tsconfig:${input.path}`, 1, {
      configurationKind: 'tsconfig',
    });
    addRelationship(facts, facts.fileEntity.identityKey, 'DECLARES_CONFIGURATION', config.identityKey, 'RESOLVED', 1);
    return true;
  }
  try {
    JSON.parse(input.content);
  } catch {
    facts.diagnostics.push({ category: 'syntax_error' });
  }
  return true;
}

function parseGraphql(input: ParseSourceInput, facts: FileParseFacts): boolean {
  if (!input.path.toLowerCase().endsWith('.graphql') && !input.path.toLowerCase().endsWith('.gql')) return false;
  let current: EntityFact | null = null;
  for (const [index, line] of input.content.split('\n').entries()) {
    const definition = /^\s*(type|interface|input|enum|scalar|union)\s+([_A-Za-z][_0-9A-Za-z]*)/.exec(line);
    if (definition?.[1] && definition[2]) {
      current = addEntity(facts, 'API_SCHEMA', definition[2], definition[2], index + 1, {
        schemaKind: definition[1],
      });
      continue;
    }
    if (/^\s*\}\s*$/.test(line)) {
      current = null;
      continue;
    }
    if (!current) continue;
    const field = /^\s*([_A-Za-z][_0-9A-Za-z]*)\s*(?:\([^)]*\))?\s*:\s*([_A-Za-z][_0-9A-Za-z[\]!]+)/.exec(line);
    if (field?.[1] && field[2]) {
      const fieldEntity = addEntity(facts, 'API_SCHEMA_FIELD', field[1], `${current.name}.${field[1]}`, index + 1, {
        fieldType: field[2],
      });
      addRelationship(facts, current.identityKey, 'HAS_FIELD', fieldEntity.identityKey, 'RESOLVED', index + 1);
    }
  }
  return true;
}

export function parseStructuredFile(input: ParseSourceInput): FileParseFacts | null {
  const facts = emptyFacts(input);
  const parsed = parsePrismaSchema(input, facts) ||
    parseSql(input, facts) ||
    parsePackageJson(input, facts) ||
    parsePnpmLock(input, facts) ||
    parseRequirements(input, facts) ||
    parseTomlDependencies(input, facts) ||
    parseGoMod(input, facts) ||
    parsePom(input, facts) ||
    parseGradle(input, facts) ||
    parseCsproj(input, facts) ||
    parseOpenApiYaml(input, facts) ||
    parseGraphql(input, facts) ||
    parseGenericJson(input, facts) ||
    parseYamlConfiguration(input, facts);
  if (!parsed) return null;
  addEnvironmentReferences(input, facts);
  return facts;
}
