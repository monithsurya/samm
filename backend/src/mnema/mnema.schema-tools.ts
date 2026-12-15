import { createHash } from 'node:crypto';
import { MnemaMcpError, type JsonSchema, type MnemaMcpTool } from './mnema.mcp-client.js';

export type EntityKind = 'project' | 'folder' | 'document' | 'version';

export interface SchemaRecord {
  value: Record<string, unknown>;
  schema: JsonSchema;
  parentFolderId?: string;
}

const TERM_PATTERNS: Record<string, RegExp[]> = {
  id: [/(^|[_-])id($|[_-])/i, /identifier/i],
  projectId: [/project.*(id|identifier)/i],
  folderId: [/folder.*(id|identifier)/i],
  documentId: [/(document|doc).*(id|identifier)/i],
  name: [/(^|[_-])name($|[_-])/i, /display name/i],
  title: [/(^|[_-])title($|[_-])/i, /document title/i],
  repository: [/repository/i, /repo(?:sitory)?[_-]?(url|remote)?/i, /github/i],
  markdown: [/markdown/i, /full content/i, /document body/i],
  content: [/content/i, /document body/i],
  version: [/version/i, /snapshot/i],
  folder: [/folder/i],
  parent: [/parent/i],
  path: [/(^|[_-])path($|[_-])/i],
  cursor: [/cursor/i, /next page/i],
  updatedAt: [/updated/i, /modified/i],
  createdAt: [/created/i, /saved/i],
  label: [/label/i],
  sourceReference: [/source/i, /reference/i, /url/i],
};

function propertyDescription(schema: JsonSchema): string {
  return `${schema.title ?? ''} ${schema.description ?? ''}`.trim();
}

function propertyMatches(key: string, schema: JsonSchema, semantic: string): boolean {
  const patterns = TERM_PATTERNS[semantic];
  if (!patterns) return false;
  const candidate = `${key} ${propertyDescription(schema)}`;
  if (semantic === 'id') {
    return patterns.some((pattern) => pattern.test(key));
  }
  return patterns.some((pattern) => pattern.test(candidate));
}

export function findProperty(
  schema: JsonSchema,
  semantic: string,
  options: { allowPlainId?: boolean } = {},
): string | undefined {
  const properties = schema.properties ?? {};
  const matches = Object.entries(properties)
    .filter(([key, propertySchema]) => propertyMatches(key, propertySchema, semantic))
    .map(([key]) => key);
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) throw new MnemaMcpError('ambiguous_schema_field');
  if (options.allowPlainId) {
    const ids = Object.entries(properties).filter(([key]) => key === 'id').map(([key]) => key);
    if (ids.length === 1) return ids[0];
  }
  return undefined;
}

export function fieldValue(
  record: Record<string, unknown>,
  schema: JsonSchema,
  semantic: string,
  options: { allowPlainId?: boolean } = {},
): unknown {
  const effective = effectiveSchema(record, schema, schema);
  const key = findProperty(effective, semantic, options);
  return key === undefined ? undefined : record[key];
}

export function recordsOfKind(
  data: unknown,
  schema: JsonSchema,
  kind: EntityKind,
): SchemaRecord[] {
  const records: SchemaRecord[] = [];
  const seen = new WeakSet<object>();

  const visit = (value: unknown, nodeSchema: JsonSchema, parentFolderId?: string, path = '', rootSchema = schema): void => {
    nodeSchema = effectiveSchema(value, nodeSchema, rootSchema);
    if (Array.isArray(value)) {
      for (const [index, item] of value.entries()) {
        const itemSchema = Array.isArray(nodeSchema.items)
          ? nodeSchema.items[index] ?? nodeSchema.additionalItems ?? {}
          : nodeSchema.items ?? {};
        if (itemSchema === false) continue;
        visit(item, itemSchema === true ? {} : itemSchema as JsonSchema, parentFolderId, `${path}[${index}]`, rootSchema);
      }
      return;
    }
    if (typeof value !== 'object' || value === null) return;

    const objectValue = value as Record<string, unknown>;
    if (seen.has(objectValue)) return;
    seen.add(objectValue);

    if (isRecordSchema(nodeSchema, kind, path)) {
      records.push({ value: objectValue, schema: nodeSchema, parentFolderId });
    }

    const currentFolderId = kind === 'document'
      ? resolveFolderId(objectValue, nodeSchema) ?? parentFolderId
      : parentFolderId;
    for (const [key, propertySchema] of Object.entries(nodeSchema.properties ?? {})) {
      visit(objectValue[key], propertySchema, currentFolderId, `${path}.${key}`, rootSchema);
    }
  };

  visit(data, schema, undefined, '$');
  return records;
}

export function hasNonEmptyObjectArray(data: unknown, schema: JsonSchema): boolean {
  schema = effectiveSchema(data, schema, schema);
  if (Array.isArray(data)) {
    if (data.some((item) => typeof item === 'object' && item !== null)) return true;
    return data.some((item, index) => {
      const itemSchema = Array.isArray(schema.items)
        ? schema.items[index] ?? schema.additionalItems ?? {}
        : schema.items ?? {};
      return itemSchema !== false && hasNonEmptyObjectArray(item, itemSchema === true ? {} : itemSchema as JsonSchema);
    });
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return false;
  const record = data as Record<string, unknown>;
  return Object.entries(schema.properties ?? {}).some(([key, propertySchema]) =>
    hasNonEmptyObjectArray(record[key], propertySchema),
  );
}

export function hasNonEmptyArrayMatching(
  data: unknown,
  schema: JsonSchema,
  pattern: RegExp,
): boolean {
  schema = effectiveSchema(data, schema, schema);
  if (Array.isArray(data)) return data.length > 0;
  if (typeof data !== 'object' || data === null) return false;
  const record = data as Record<string, unknown>;
  return Object.entries(schema.properties ?? {}).some(([key, propertySchema]) => {
    const value = record[key];
    return (pattern.test(key) && Array.isArray(value) && value.length > 0)
      || hasNonEmptyArrayMatching(value, propertySchema, pattern);
  });
}

function effectiveSchema(value: unknown, schema: JsonSchema, root: JsonSchema, seen = new Set<string>()): JsonSchema {
  let resolved = schema;
  if (typeof schema.$ref === 'string' && schema.$ref.startsWith('#/') && !seen.has(schema.$ref)) {
    const reference = schema.$ref;
    seen.add(reference);
    let target: unknown = root;
    for (const segment of reference.slice(2).split('/')) {
      const key = segment.replace(/~1/g, '/').replace(/~0/g, '~');
      target = typeof target === 'object' && target !== null ? (target as Record<string, unknown>)[key] : undefined;
    }
    if (typeof target === 'object' && target !== null && !Array.isArray(target)) {
      resolved = { ...(target as JsonSchema), ...schema };
      delete resolved.$ref;
      resolved = effectiveSchema(value, resolved, root, seen);
    }
  }

  const base: JsonSchema = {
    ...resolved,
    ...(resolved.properties ? { properties: { ...resolved.properties } } : {}),
  };
  delete base.anyOf;
  delete base.oneOf;
  delete base.allOf;
  delete base.not;
  const branches = [
    ...(Array.isArray(resolved.anyOf) ? resolved.anyOf : []),
    ...(Array.isArray(resolved.oneOf) ? resolved.oneOf : []),
    ...(Array.isArray(resolved.allOf) ? resolved.allOf : []),
  ];
  for (const branch of branches) {
    if (!schemaShapeMatches(value, branch)) continue;
    const effectiveBranch = effectiveSchema(value, branch, root, new Set(seen));
    base.properties = { ...(base.properties ?? {}), ...(effectiveBranch.properties ?? {}) };
    if (effectiveBranch.items !== undefined) base.items = effectiveBranch.items;
    if (effectiveBranch.additionalItems !== undefined) base.additionalItems = effectiveBranch.additionalItems;
    if (effectiveBranch.required) base.required = [...new Set([...(base.required ?? []), ...effectiveBranch.required])];
    if (base.type === undefined && effectiveBranch.type !== undefined) base.type = effectiveBranch.type;
  }
  if (typeof value === 'object' && value !== null && !Array.isArray(value) && base.properties) {
    const record = value as Record<string, unknown>;
    for (const [key, propertySchema] of Object.entries(base.properties)) {
      if (typeof propertySchema === 'object' && propertySchema !== null && key in record) {
        base.properties[key] = effectiveSchema(record[key], propertySchema, root, new Set(seen));
      }
    }
  }
  return base;
}

function schemaShapeMatches(value: unknown, schema: JsonSchema): boolean {
  const types = schema.type === undefined ? [] : Array.isArray(schema.type) ? schema.type : [schema.type];
  if (types.length > 0) {
    return types.some((type) => type === 'null' ? value === null
      : type === 'array' ? Array.isArray(value)
        : type === 'object' ? typeof value === 'object' && value !== null && !Array.isArray(value)
          : type === 'string' ? typeof value === 'string'
            : type === 'boolean' ? typeof value === 'boolean'
              : type === 'number' ? typeof value === 'number'
                : type === 'integer' ? typeof value === 'number' && Number.isInteger(value)
                  : false);
  }
  if (schema.properties || schema.required) return typeof value === 'object' && value !== null && !Array.isArray(value);
  if (schema.items !== undefined) return Array.isArray(value);
  return true;
}

function isRecordSchema(schema: JsonSchema, kind: EntityKind, path: string): boolean {
  const properties = schema.properties;
  if (!properties) return false;
  const pathMatches = kind === 'project' ? /projects?/i.test(path)
    : kind === 'folder' ? /folders?/i.test(path)
      : kind === 'document' ? /(?:docs?|documents?)/i.test(path)
        : /versions?|snapshots?/i.test(path);
  const hasId = findProperty(schema, kind === 'project' ? 'projectId' : kind === 'folder' ? 'folderId' : kind === 'document' ? 'documentId' : 'id', { allowPlainId: true });
  if (!hasId) return false;

  const explicitId = findProperty(
    schema,
    kind === 'project' ? 'projectId' : kind === 'folder' ? 'folderId' : kind === 'document' ? 'documentId' : 'version',
  );
  if (kind === 'project') return Boolean(findProperty(schema, 'name')) && (pathMatches || explicitId !== undefined);
  if (kind === 'folder') return Boolean(findProperty(schema, 'name')) && (pathMatches || explicitId !== undefined);
  if (kind === 'document') return Boolean(findProperty(schema, 'title') || findProperty(schema, 'name')) && (pathMatches || explicitId !== undefined);
  return pathMatches || explicitId !== undefined;
}

function resolveFolderId(record: Record<string, unknown>, schema: JsonSchema): string | undefined {
  const key = findProperty(schema, 'folderId', { allowPlainId: false });
  const value = key ? record[key] : undefined;
  return typeof value === 'string' ? value : undefined;
}

export function scalarString(
  record: Record<string, unknown>,
  schema: JsonSchema,
  semantic: string,
  options: { allowPlainId?: boolean } = {},
): string | undefined {
  const value = fieldValue(record, schema, semantic, options);
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

export function relatedFolderId(
  record: Record<string, unknown>,
  schema: JsonSchema,
): string | undefined {
  const direct = scalarString(record, schema, 'folderId');
  if (direct) return direct;
  const key = findProperty(schema, 'folder');
  const value = key ? record[key] : undefined;
  const nestedSchema = key ? schema.properties?.[key] : undefined;
  if (typeof value === 'string') return value;
  if (typeof value === 'object' && value !== null && !Array.isArray(value) && nestedSchema) {
    return scalarString(value as Record<string, unknown>, nestedSchema, 'folderId', { allowPlainId: true });
  }
  return undefined;
}

export function projectScopedArgs(
  tool: MnemaMcpTool,
  projectId: string,
  folderIds: string[],
  paths: string[] = [],
): Record<string, unknown> {
  const properties = tool.inputSchema.properties ?? {};
  const args: Record<string, unknown> = {};
  let scoped = false;

  for (const [key, propertySchema] of Object.entries(properties)) {
    const descriptor = `${key} ${propertyDescription(propertySchema)}`;
    if (/project.*(id|identifier)/i.test(descriptor)) {
      if (propertySchema.type !== 'string') throw new MnemaMcpError('unsupported_scope_schema');
      args[key] = projectId;
      scoped = true;
    } else if (/folder.*(id|identifier)/i.test(descriptor) && propertySchema.type === 'string') {
      if (folderIds.length === 1) args[key] = folderIds[0];
      else if (folderIds.length > 1 && tool.inputSchema.required?.includes(key)) {
        throw new MnemaMcpError('unsupported_folder_pagination');
      }
      if (args[key] !== undefined) scoped = true;
    } else if (/(^|[_-])path($|[_-])/i.test(key) && propertySchema.type === 'string') {
      if (paths.length === 1) args[key] = paths[0];
      if (args[key] !== undefined) scoped = true;
    }
  }

  for (const required of tool.inputSchema.required ?? []) {
    if (!(required in args)) throw new MnemaMcpError(scoped ? 'unsupported_tool_arguments' : 'project_scope_unsupported');
  }
  if (!scoped) throw new MnemaMcpError('project_scope_unsupported');
  return args;
}

export function argumentForExternalId(
  tool: MnemaMcpTool,
  externalId: string,
  entity: 'project' | 'document',
): Record<string, unknown> {
  const properties = tool.inputSchema.properties ?? {};
  const wanted = entity === 'project' ? /project.*(id|identifier)/i : /(document|doc).*(id|identifier)/i;
  const candidates = Object.entries(properties)
    .filter(([key, propertySchema]) => propertySchema.type === 'string' && wanted.test(`${key} ${propertyDescription(propertySchema)}`))
    .map(([key]) => key);
  if (candidates.length === 0) {
    const idProperties = Object.entries(properties).filter(([key, propertySchema]) => key === 'id' && propertySchema.type === 'string');
    if (idProperties.length === 1) candidates.push(idProperties[0][0]);
  }
  if (candidates.length !== 1) throw new MnemaMcpError('ambiguous_identifier_argument');
  const args: Record<string, unknown> = { [candidates[0]]: externalId };
  for (const required of tool.inputSchema.required ?? []) {
    if (!(required in args)) throw new MnemaMcpError('unsupported_tool_arguments');
  }
  return args;
}

export function stableHash(value: unknown): string {
  return createHash('sha256').update(stableStringify(value)).digest('hex');
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([key, nested]) => `${JSON.stringify(key)}:${stableStringify(nested)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

export function parseDate(value: unknown): Date | undefined {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

export function asJsonObject(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new MnemaMcpError('invalid_structured_content');
  }
  return value as Record<string, unknown>;
}
