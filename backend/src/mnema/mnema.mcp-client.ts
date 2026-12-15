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

type FetchFunction = typeof fetch;

export interface MnemaMcpClientOptions {
  fetchImpl?: FetchFunction;
  timeoutMs?: number;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validateJsonSchema(value: unknown, schema: JsonSchema, path = '$'): void {
  const supportedKeywords = new Set([
    '$schema', '$id', 'title', 'description', 'default', 'examples', 'deprecated',
    'readOnly', 'writeOnly', 'type', 'properties', 'required', 'items', 'enum',
    'const', 'additionalProperties', 'oneOf', 'anyOf', 'allOf', '$ref', 'format',
    'minLength', 'maxLength', 'pattern', 'minimum', 'maximum', 'minItems',
    'maxItems', 'uniqueItems', 'minProperties', 'maxProperties',
  ]);
  for (const key of Object.keys(schema)) {
    if (!supportedKeywords.has(key) && !key.startsWith('x-')) {
      throw new MnemaMcpError('unsupported_schema');
    }
  }
  if (schema.$ref || schema.oneOf || schema.anyOf || schema.allOf) {
    throw new MnemaMcpError('unsupported_schema');
  }

  const types = schema.type === undefined
    ? []
    : Array.isArray(schema.type) ? schema.type : [schema.type];
  if (types.length > 0 && !types.some((type) => matchesType(value, type))) {
    throw new MnemaMcpError('schema_validation');
  }

  if (schema.enum && !schema.enum.some((entry) => Object.is(entry, value))) {
    throw new MnemaMcpError('schema_validation');
  }
  if (schema.const !== undefined && !Object.is(schema.const, value)) {
    throw new MnemaMcpError('schema_validation');
  }

  if (typeof value === 'string') {
    if (schema.minLength !== undefined && value.length < schema.minLength) throw new MnemaMcpError('schema_validation');
    if (schema.maxLength !== undefined && value.length > schema.maxLength) throw new MnemaMcpError('schema_validation');
    if (schema.pattern !== undefined) {
      try {
        if (!new RegExp(schema.pattern).test(value)) throw new MnemaMcpError('schema_validation');
      } catch (error) {
        if (error instanceof MnemaMcpError) throw error;
        throw new MnemaMcpError('unsupported_schema');
      }
    }
    if (schema.format === 'date-time' && Number.isNaN(Date.parse(value))) throw new MnemaMcpError('schema_validation');
    if (schema.format === 'uri') {
      try { new URL(value); } catch { throw new MnemaMcpError('schema_validation'); }
    }
    if (schema.format && !['date-time', 'uri'].includes(schema.format)) throw new MnemaMcpError('unsupported_schema');
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) throw new MnemaMcpError('schema_validation');
    if (schema.maximum !== undefined && value > schema.maximum) throw new MnemaMcpError('schema_validation');
  }

  if (Array.isArray(value) && schema.items) {
    if (schema.minItems !== undefined && value.length < schema.minItems) throw new MnemaMcpError('schema_validation');
    if (schema.maxItems !== undefined && value.length > schema.maxItems) throw new MnemaMcpError('schema_validation');
    value.forEach((item, index) => validateJsonSchema(item, schema.items!, `${path}[${index}]`));
    if (schema.uniqueItems) {
      const values = value.map((item) => JSON.stringify(item));
      if (new Set(values).size !== values.length) throw new MnemaMcpError('schema_validation');
    }
  }

  if (isObject(value)) {
    if (schema.minProperties !== undefined && Object.keys(value).length < schema.minProperties) throw new MnemaMcpError('schema_validation');
    if (schema.maxProperties !== undefined && Object.keys(value).length > schema.maxProperties) throw new MnemaMcpError('schema_validation');
    for (const key of schema.required ?? []) {
      if (!(key in value)) throw new MnemaMcpError('schema_validation');
    }
    for (const [key, propertyValue] of Object.entries(value)) {
      const propertySchema = schema.properties?.[key];
      if (propertySchema) {
        validateJsonSchema(propertyValue, propertySchema, `${path}.${key}`);
      } else if (schema.additionalProperties === false) {
        throw new MnemaMcpError('schema_validation');
      } else if (isObject(schema.additionalProperties)) {
        validateJsonSchema(propertyValue, schema.additionalProperties, `${path}.${key}`);
      }
    }
  }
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
    default: throw new MnemaMcpError('unsupported_schema');
  }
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
    validateJsonSchema(args, tool.inputSchema);
    const result = await this.request<Record<string, unknown>>('tools/call', {
      name: tool.name,
      arguments: args,
    });

    if (result.isError === true) throw new MnemaMcpError('tool_execution_error');
    if (isObject(result.structuredContent) && typeof result.structuredContent.error === 'string') {
      throw new MnemaMcpError('tool_result_error');
    }
    if (tool.outputSchema && result.structuredContent !== undefined) {
      validateJsonSchema(result.structuredContent, tool.outputSchema);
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
