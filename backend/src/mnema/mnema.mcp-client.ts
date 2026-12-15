const MNEMA_MCP_URL = 'https://api.theboringpeople.in/mcp';
const REQUEST_TIMEOUT_MS = 15_000;
const MAX_TOOL_LIST_PAGES = 20;

export interface JsonSchema {
  type?: string | string[];
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  enum?: unknown[];
  additionalProperties?: boolean | JsonSchema;
  oneOf?: JsonSchema[];
  anyOf?: JsonSchema[];
  allOf?: JsonSchema[];
  not?: JsonSchema;
  $ref?: string;
  description?: string;
  title?: string;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  minimum?: number;
  maximum?: number;
  minItems?: number;
  maxItems?: number;
  minProperties?: number;
  maxProperties?: number;
  uniqueItems?: boolean;
  const?: unknown;
  format?: string;
  [key: string]: unknown;
}

export interface MnemaMcpTool {
  name: string;
  description?: string;
  inputSchema: JsonSchema;
  outputSchema?: JsonSchema;
}

export interface MnemaToolSchemaInspection {
  tools: Array<{
    name: 'list_projects' | 'get_project';
    inputSchema: JsonSchema;
    outputSchema?: JsonSchema;
  }>;
  nextCursorExists: boolean;
}

interface MnemaMcpEnvelope<T> {
  jsonrpc?: string;
  id?: string | number;
  result?: T;
  error?: { code?: number; message?: string };
}

export class MnemaMcpError extends Error {
  constructor(
    readonly category: string,
    readonly status?: number,
  ) {
    super(category);
    this.name = 'MnemaMcpError';
  }
}

export class JsonSchemaValidationError extends Error {
  constructor(
    readonly kind: 'unsupported' | 'invalid',
    readonly keyword: string,
    readonly schemaPath: string,
  ) {
    super(kind);
    this.name = 'JsonSchemaValidationError';
  }
}

type FetchFunction = typeof fetch;

export interface MnemaMcpClientOptions {
  fetchImpl?: FetchFunction;
  timeoutMs?: number;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const SUPPORTED_SCHEMA_KEYWORDS = new Set([
  '$schema', '$id', 'title', 'description', 'default', 'examples', 'deprecated',
  'readOnly', 'writeOnly', 'type', 'properties', 'required', 'items', 'enum',
  'const', 'additionalProperties', 'oneOf', 'anyOf', 'allOf', '$ref', 'format',
  'minLength', 'maxLength', 'pattern', 'minimum', 'maximum', 'minItems',
  'maxItems', 'uniqueItems', 'minProperties', 'maxProperties', 'not',
]);

const JSON_SCHEMA_TYPES = new Set([
  'object', 'array', 'string', 'number', 'integer', 'boolean', 'null',
]);

function unsupportedSchema(keyword: string, path: string): never {
  throw new JsonSchemaValidationError('unsupported', keyword, path);
}

function invalidSchemaValue(keyword: string, path: string): never {
  throw new JsonSchemaValidationError('invalid', keyword, path);
}

function childPath(path: string, key: string): string {
  const safeKey = /^[a-zA-Z0-9_$.-]{1,80}$/.test(key) ? key : '[field]';
  return `${path}.${safeKey}`;
}

function assertSupportedSchema(schema: JsonSchema, path = '$'): void {
  for (const keyword of Object.keys(schema)) {
    if (!SUPPORTED_SCHEMA_KEYWORDS.has(keyword) && !keyword.startsWith('x-')) {
      unsupportedSchema(keyword, path);
    }
  }

  if ('$ref' in schema) unsupportedSchema('$ref', path);
  if ('oneOf' in schema) unsupportedSchema('oneOf', path);
  if ('allOf' in schema) unsupportedSchema('allOf', path);

  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (types.length === 0) invalidSchemaValue('type', path);
    for (const type of types) {
      if (typeof type !== 'string' || !JSON_SCHEMA_TYPES.has(type)) unsupportedSchema('type', path);
    }
  }
  if (schema.enum !== undefined && (!Array.isArray(schema.enum) || schema.enum.length === 0)) {
    invalidSchemaValue('enum', path);
  }
  if (schema.additionalProperties !== undefined
    && typeof schema.additionalProperties !== 'boolean'
    && !isObject(schema.additionalProperties)) {
    invalidSchemaValue('additionalProperties', path);
  }
  if (schema.format !== undefined && !['date-time', 'uri'].includes(schema.format)) {
    unsupportedSchema('format', path);
  }
  if (schema.anyOf !== undefined) {
    if (!Array.isArray(schema.anyOf) || schema.anyOf.length === 0) invalidSchemaValue('anyOf', path);
    schema.anyOf.forEach((branch, index) => assertSupportedSchema(branch, `${path}.anyOf[${index}]`));
  }
  if (schema.not !== undefined) {
    if (!isObject(schema.not)) invalidSchemaValue('not', path);
    assertSupportedSchema(schema.not, `${path}.not`);
  }
  if (schema.required !== undefined && (!Array.isArray(schema.required) || schema.required.some((key) => typeof key !== 'string'))) {
    invalidSchemaValue('required', path);
  }
  if (schema.properties !== undefined && !isObject(schema.properties)) {
    invalidSchemaValue('properties', path);
  }
  for (const [key, propertySchema] of Object.entries(schema.properties ?? {})) {
    if (!isObject(propertySchema)) invalidSchemaValue('properties', childPath(path, key));
    assertSupportedSchema(propertySchema, childPath(path, key));
  }
  if (schema.items !== undefined) {
    if (!isObject(schema.items)) invalidSchemaValue('items', path);
    assertSupportedSchema(schema.items, `${path}.items`);
  }
  if (isObject(schema.additionalProperties)) {
    assertSupportedSchema(schema.additionalProperties, `${path}.additionalProperties`);
  }
}

export function validateJsonSchema(value: unknown, schema: JsonSchema, path = '$'): void {
  assertSupportedSchema(schema, path);
  validateValue(value, schema, path);
}

function validateValue(value: unknown, schema: JsonSchema, path: string): void {
  if (schema.anyOf) {
    let matched = false;
    for (const branch of schema.anyOf) {
      try {
        validateValue(value, branch, path);
        matched = true;
        break;
      } catch (error) {
        if (!(error instanceof JsonSchemaValidationError) || error.kind !== 'invalid') throw error;
      }
    }
    if (!matched) invalidSchemaValue('anyOf', path);
  }

  if (schema.not) {
    try {
      validateValue(value, schema.not, `${path}.not`);
    } catch (error) {
      if (!(error instanceof JsonSchemaValidationError) || error.kind !== 'invalid') throw error;
      // A value excluded by `not` is valid for the outer schema.
      return validateRemainder(value, schema, path);
    }
    invalidSchemaValue('not', path);
  }

  validateRemainder(value, schema, path);
}

function validateRemainder(value: unknown, schema: JsonSchema, path: string): void {
  const types = schema.type === undefined
    ? []
    : Array.isArray(schema.type) ? schema.type : [schema.type];
  const includesNull = types.includes('null');
  if (types.length > 0 && !(includesNull && value === null) && !types.some((type) => matchesType(value, type))) {
    invalidSchemaValue('type', path);
  }

  if (schema.enum && !schema.enum.some((entry) => jsonEqual(entry, value))) {
    invalidSchemaValue('enum', path);
  }
  if (schema.const !== undefined && !jsonEqual(schema.const, value)) {
    invalidSchemaValue('const', path);
  }

  if (typeof value === 'string') {
    if (schema.minLength !== undefined && value.length < schema.minLength) invalidSchemaValue('minLength', path);
    if (schema.maxLength !== undefined && value.length > schema.maxLength) invalidSchemaValue('maxLength', path);
    if (schema.pattern !== undefined) {
      try {
        if (!new RegExp(schema.pattern).test(value)) invalidSchemaValue('pattern', path);
      } catch (error) {
        if (error instanceof JsonSchemaValidationError) throw error;
        unsupportedSchema('pattern', path);
      }
    }
    if (schema.format === 'date-time' && Number.isNaN(Date.parse(value))) invalidSchemaValue('format', path);
    if (schema.format === 'uri') {
      try { new URL(value); } catch { invalidSchemaValue('format', path); }
    }
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) invalidSchemaValue('minimum', path);
    if (schema.maximum !== undefined && value > schema.maximum) invalidSchemaValue('maximum', path);
  }

  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) invalidSchemaValue('minItems', path);
    if (schema.maxItems !== undefined && value.length > schema.maxItems) invalidSchemaValue('maxItems', path);
    if (schema.uniqueItems && new Set(value.map(canonicalJson)).size !== value.length) {
      invalidSchemaValue('uniqueItems', path);
    }
    if (schema.items) value.forEach((item, index) => validateValue(item, schema.items!, `${path}[${index}]`));
  }

  if (isObject(value)) {
    if (schema.minProperties !== undefined && Object.keys(value).length < schema.minProperties) invalidSchemaValue('minProperties', path);
    if (schema.maxProperties !== undefined && Object.keys(value).length > schema.maxProperties) invalidSchemaValue('maxProperties', path);
    for (const key of schema.required ?? []) {
      if (!(key in value)) invalidSchemaValue('required', childPath(path, key));
    }
    for (const [key, propertyValue] of Object.entries(value)) {
      const propertySchema = schema.properties?.[key];
      if (propertySchema) {
        validateValue(propertyValue, propertySchema, childPath(path, key));
      } else if (schema.additionalProperties === false) {
        invalidSchemaValue('additionalProperties', childPath(path, key));
      } else if (isObject(schema.additionalProperties)) {
        validateValue(propertyValue, schema.additionalProperties, childPath(path, key));
      }
    }
  }
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (isObject(value)) {
    return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
      .map(([key, nested]) => `${JSON.stringify(key)}:${canonicalJson(nested)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function jsonEqual(left: unknown, right: unknown): boolean {
  return canonicalJson(left) === canonicalJson(right);
}

function matchesType(value: unknown, type: string): boolean {
  switch (type) {
    case 'object': return isObject(value);
    case 'array': return Array.isArray(value);
    case 'string': return typeof value === 'string';
    case 'number': return typeof value === 'number' && Number.isFinite(value);
    case 'integer': return typeof value === 'number' && Number.isInteger(value);
    case 'boolean': return typeof value === 'boolean';
    case 'null': return value === null;
    default: unsupportedSchema('type', '$');
  }
}

function toolSchemaError(tool: MnemaMcpTool, schemaName: 'inputSchema' | 'outputSchema', error: unknown): never {
  if (error instanceof JsonSchemaValidationError) {
    const safeName = /^[a-zA-Z0-9_.-]{1,80}$/.test(tool.name) ? tool.name : '[tool]';
    const safeKeyword = /^[a-zA-Z][a-zA-Z0-9_-]{0,40}$/.test(error.keyword)
      ? error.keyword
      : '[keyword]';
    const safePath = error.schemaPath.slice(0, 180);
    const category = error.kind === 'unsupported'
      ? `unsupported_schema:${safeName}:${schemaName}:${safeKeyword}:${safePath}`
      : `schema_validation:${safeName}:${schemaName}:${safeKeyword}:${safePath}`;
    throw new MnemaMcpError(category);
  }
  throw error;
}

export class MnemaMcpClient {
  private readonly fetchImpl: FetchFunction;
  private readonly timeoutMs: number;
  private requestId = 0;

  constructor(options: MnemaMcpClientOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
  }

  async listTools(): Promise<MnemaMcpTool[]> {
    const tools: MnemaMcpTool[] = [];
    let cursor: string | undefined;

    for (let page = 0; page < MAX_TOOL_LIST_PAGES; page += 1) {
      const params = cursor ? { cursor } : {};
      const result = await this.request<{ tools?: unknown; nextCursor?: unknown }>(
        'tools/list',
        params,
      );
      if (!Array.isArray(result.tools)) throw new MnemaMcpError('invalid_tool_list');

      for (const candidate of result.tools) {
        if (!isObject(candidate) || typeof candidate.name !== 'string' || !isObject(candidate.inputSchema)) {
          throw new MnemaMcpError('invalid_tool_definition');
        }
        if (candidate.inputSchema.type !== 'object') {
          throw new MnemaMcpError('invalid_tool_definition');
        }
        tools.push(candidate as unknown as MnemaMcpTool);
      }

      if (result.nextCursor === undefined || result.nextCursor === null || result.nextCursor === '') {
        return tools;
      }
      if (typeof result.nextCursor !== 'string') throw new MnemaMcpError('invalid_tool_list');
      cursor = result.nextCursor;
    }

    throw new MnemaMcpError('tool_list_page_limit');
  }

  /** Makes exactly one tools/list request and does not follow a returned cursor. */
  async inspectProjectToolSchemasOnce(): Promise<MnemaToolSchemaInspection> {
    const result = await this.request<{ tools?: unknown; nextCursor?: unknown }>(
      'tools/list',
      {},
    );
    if (!Array.isArray(result.tools)) throw new MnemaMcpError('invalid_tool_list');

    const names = new Set(['list_projects', 'get_project']);
    const tools: MnemaToolSchemaInspection['tools'] = [];
    for (const candidate of result.tools) {
      if (!isObject(candidate) || typeof candidate.name !== 'string' || !names.has(candidate.name)) continue;
      if (!isObject(candidate.inputSchema) || candidate.inputSchema.type !== 'object') {
        throw new MnemaMcpError('invalid_tool_definition');
      }
      if (candidate.outputSchema !== undefined && candidate.outputSchema !== null && !isObject(candidate.outputSchema)) {
        throw new MnemaMcpError('invalid_tool_definition');
      }
      tools.push({
        name: candidate.name as 'list_projects' | 'get_project',
        inputSchema: candidate.inputSchema as unknown as JsonSchema,
        ...(candidate.outputSchema !== undefined && candidate.outputSchema !== null
          ? { outputSchema: candidate.outputSchema as unknown as JsonSchema }
          : {}),
      });
    }

    return {
      tools,
      nextCursorExists: Object.prototype.hasOwnProperty.call(result, 'nextCursor'),
    };
  }

  async callTool(
    tool: MnemaMcpTool,
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    try {
      validateJsonSchema(args, tool.inputSchema);
    } catch (error) {
      toolSchemaError(tool, 'inputSchema', error);
    }
    const result = await this.request<Record<string, unknown>>('tools/call', {
      name: tool.name,
      arguments: args,
    });

    if (result.isError === true) throw new MnemaMcpError('tool_execution_error');
    if (isObject(result.structuredContent) && typeof result.structuredContent.error === 'string') {
      throw new MnemaMcpError('tool_result_error');
    }
    if (tool.outputSchema && result.structuredContent !== undefined) {
      try {
        validateJsonSchema(result.structuredContent, tool.outputSchema);
      } catch (error) {
        toolSchemaError(tool, 'outputSchema', error);
      }
    }
    return result;
  }

  private async request<T>(method: string, params: Record<string, unknown>): Promise<T> {
    const apiKey = process.env['MNEMA_API_KEY']?.trim();
    if (!apiKey) throw new MnemaMcpError('configuration');
    const requestId = ++this.requestId;

    let response: Response;
    try {
      response = await this.fetchImpl(MNEMA_MCP_URL, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${apiKey}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: requestId,
          method,
          params,
        }),
        signal: AbortSignal.timeout(this.timeoutMs),
        redirect: 'manual',
      });
    } catch (error) {
      throw new MnemaMcpError(
        error instanceof Error && ['TimeoutError', 'AbortError'].includes(error.name)
          ? 'timeout'
          : 'network_error',
      );
    }

    if (!response.ok) {
      const category = response.status === 401 ? 'unauthorized'
        : response.status === 403 ? 'forbidden'
          : response.status === 429 ? 'rate_limited'
            : response.status >= 500 ? 'server_error' : 'upstream_error';
      throw new MnemaMcpError(category, response.status);
    }

    let envelope: MnemaMcpEnvelope<T>;
    try {
      envelope = await response.json() as MnemaMcpEnvelope<T>;
    } catch {
      throw new MnemaMcpError('invalid_response', response.status);
    }
    if (envelope.jsonrpc !== '2.0' || envelope.id !== requestId) {
      throw new MnemaMcpError('invalid_response', response.status);
    }
    if (envelope.error) {
      throw new MnemaMcpError(`jsonrpc_${envelope.error.code ?? 'error'}`);
    }
    if (!isObject(envelope.result)) throw new MnemaMcpError('invalid_response', response.status);
    return envelope.result as T;
  }
}

export { validateJsonSchema };
