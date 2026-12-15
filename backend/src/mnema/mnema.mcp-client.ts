import { default as Ajv, type AnySchema, type ValidateFunction } from 'ajv';
import addFormats from 'ajv-formats';

const MNEMA_MCP_URL = 'https://api.theboringpeople.in/mcp';
const REQUEST_TIMEOUT_MS = 15_000;
const MAX_TOOL_LIST_PAGES = 20;

export interface JsonSchema {
  type?: string | string[];
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema | JsonSchema[] | boolean;
  additionalItems?: boolean | JsonSchema;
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
    readonly diagnostic?: MnemaSchemaDiagnostic,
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

export interface MnemaSchemaDiagnostic {
  tool: string;
  schema: 'inputSchema' | 'outputSchema' | 'transport';
  schemaPath: string;
  keyword: string;
  category: string;
  stage?: string;
}

const validatorCache = new WeakMap<object, ValidateFunction>();

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function safeToken(value: string, fallback: string): string {
  return /^[a-zA-Z0-9_.-]{1,80}$/.test(value) ? value : fallback;
}

function safeSchemaPath(value: string | undefined): string {
  const path = value ?? '#';
  return path.replace(/[^a-zA-Z0-9_.$~#\/\[\]-]/g, '_').slice(0, 240);
}

function validationFunction(schema: JsonSchema): ValidateFunction {
  const cached = validatorCache.get(schema);
  if (cached) return cached;
  const validator = new Ajv({
    allErrors: true,
    allowUnionTypes: true,
    strict: true,
    strictRequired: false,
    strictTuples: false,
    strictTypes: false,
    validateSchema: true,
  });
  addFormats.default(validator);
  const compiled = validator.compile(schema as unknown as AnySchema);
  validatorCache.set(schema, compiled);
  return compiled;
}

function compileFailure(tool: MnemaMcpTool, schemaName: 'inputSchema' | 'outputSchema', error: unknown): MnemaMcpError {
  const message = error instanceof Error ? error.message : '';
  const unknownKeyword = message.match(/unknown keyword[: ]+['"]?([a-zA-Z0-9_$-]+)/i)?.[1];
  const formatFailure = /unknown format/i.test(message);
  const keyword = unknownKeyword ?? (formatFailure ? 'format' : 'schema');
  const safeName = safeToken(tool.name, '[tool]');
  const category = `unsupported_schema:${safeName}:${schemaName}:${keyword}:#`;
  return new MnemaMcpError(category, undefined, {
    tool: safeName,
    schema: schemaName,
    schemaPath: '#',
    keyword,
    category,
  });
}

export function validateJsonSchema(
  value: unknown,
  schema: JsonSchema,
  context?: { tool?: string; schema?: 'inputSchema' | 'outputSchema'; stage?: string },
): void {
  let validate: ValidateFunction;
  try {
    validate = validationFunction(schema);
  } catch (error) {
    if (!context?.tool || !context.schema) throw error;
    throw compileFailure(
      { name: context.tool, inputSchema: schema },
      context.schema,
      error,
    );
  }

  if (validate(value)) return;
  const firstError = validate.errors?.[0];
  const safeName = safeToken(context?.tool ?? '[tool]', '[tool]');
  const schemaPath = safeSchemaPath(firstError?.schemaPath);
  const keyword = safeToken(firstError?.keyword ?? 'validation', 'validation');
  const schemaName = context?.schema ?? 'outputSchema';
  const category = `schema_validation:${safeName}:${schemaName}:${keyword}:${schemaPath}`;
  const diagnostic: MnemaSchemaDiagnostic = {
    tool: safeName,
    schema: schemaName,
    schemaPath,
    keyword,
    category,
    ...(context?.stage ? { stage: safeToken(context.stage, 'pipeline') } : {}),
  };
  throw new MnemaMcpError(category, undefined, diagnostic);
}

export function preflightJsonSchema(
  schema: JsonSchema,
  context: { tool: string; schema: 'inputSchema' | 'outputSchema'; stage?: string },
): void {
  try {
    validationFunction(schema);
  } catch (error) {
    throw compileFailure(
      { name: context.tool, inputSchema: schema },
      context.schema,
      error,
    );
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

  preflightToolContracts(tools: MnemaMcpTool[], requiredNames: string[]): void {
    for (const name of requiredNames) {
      const matches = tools.filter((tool) => tool.name === name);
      if (matches.length !== 1) throw new MnemaMcpError(`tool_${safeToken(name, '[tool]')}_unavailable`);
      const tool = matches[0];
      preflightJsonSchema(tool.inputSchema, { tool: tool.name, schema: 'inputSchema' });
      if (!tool.outputSchema) throw new MnemaMcpError(`output_schema_missing:${safeToken(tool.name, '[tool]')}`);
      preflightJsonSchema(tool.outputSchema, { tool: tool.name, schema: 'outputSchema' });
    }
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
    validateJsonSchema(args, tool.inputSchema, { tool: tool.name, schema: 'inputSchema' });
    let result: Record<string, unknown>;
    try {
      result = await this.request<Record<string, unknown>>('tools/call', {
        name: tool.name,
        arguments: args,
      });
    } catch (error) {
      if (error instanceof MnemaMcpError) {
        throw new MnemaMcpError(error.category, error.status, {
          tool: safeToken(tool.name, '[tool]'),
          schema: 'transport',
          schemaPath: '#',
          keyword: 'transport',
          category: error.category,
        });
      }
      throw error;
    }

    if (result.isError === true) {
      throw new MnemaMcpError(`tool_execution_error:${safeToken(tool.name, '[tool]')}`, undefined, {
        tool: safeToken(tool.name, '[tool]'),
        schema: 'transport',
        schemaPath: '#',
        keyword: 'isError',
        category: 'tool_execution_error',
      });
    }
    if (isObject(result.structuredContent) && typeof result.structuredContent.error === 'string') {
      throw new MnemaMcpError(`tool_result_error:${safeToken(tool.name, '[tool]')}`, undefined, {
        tool: safeToken(tool.name, '[tool]'),
        schema: 'outputSchema',
        schemaPath: '#/properties/error',
        keyword: 'error',
        category: 'tool_result_error',
      });
    }
    if (tool.outputSchema && result.structuredContent === undefined) {
      throw new MnemaMcpError(`structured_content_missing:${safeToken(tool.name, '[tool]')}`, undefined, {
        tool: safeToken(tool.name, '[tool]'),
        schema: 'outputSchema',
        schemaPath: '#',
        keyword: 'structuredContent',
        category: 'structured_content_missing',
      });
    }
    if (tool.outputSchema && result.structuredContent !== undefined) {
      validateJsonSchema(result.structuredContent, tool.outputSchema, {
        tool: tool.name,
        schema: 'outputSchema',
      });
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
