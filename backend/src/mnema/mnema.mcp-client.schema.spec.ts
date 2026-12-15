import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import {
  MnemaMcpClient,
  MnemaMcpError,
  type JsonSchema,
  type MnemaMcpTool,
  validateJsonSchema,
} from './mnema.mcp-client.ts';

const previousApiKey = process.env['MNEMA_API_KEY'];
afterEach(() => {
  if (previousApiKey === undefined) delete process.env['MNEMA_API_KEY'];
  else process.env['MNEMA_API_KEY'] = previousApiKey;
});

const projectObjectSchema: JsonSchema = {
  type: 'object',
  properties: {
    id: {},
    name: {},
    slug: {},
  },
};

// Reduced fixtures retain the structures confirmed in Render's tools/list output.
const listProjectsInputSchema: JsonSchema = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  type: 'object',
  properties: {
    status: { type: 'string', enum: ['active', 'paused', 'completed', 'archived', 'all'] },
  },
};

const listProjectsOutputSchema: JsonSchema = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  type: 'object',
  properties: {
    projects: {
      anyOf: [
        { type: 'array', items: projectObjectSchema },
        { type: 'null' },
      ],
    },
  },
};

const getProjectInputSchema: JsonSchema = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  type: 'object',
  properties: { project: { type: 'string' } },
  required: ['project'],
  additionalProperties: false,
};

const getProjectOutputSchema: JsonSchema = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  type: 'object',
  properties: {
    error: { anyOf: [{ type: 'string' }, { type: 'null' }] },
    folders: {
      anyOf: [
        {
          type: 'array',
          items: {
            type: 'object',
          },
        },
        { type: 'null' },
      ],
    },
    project: { anyOf: [projectObjectSchema, { type: 'null' }] },
    recentTasks: {
      anyOf: [
        { type: 'array', items: { type: 'object', additionalProperties: true } },
        { type: 'null' },
      ],
    },
  },
};

describe('Mnema MCP draft-07 schema validation', () => {
  it('accepts list_projects status enum values and nullable projects arrays', async () => {
    process.env['MNEMA_API_KEY'] = 'test-only-key';
    const responses = [
      { projects: [{ id: 'p-1', name: 'Y', slug: 'y' }] },
      { projects: null },
    ];
    let requestCount = 0;
    const client = clientWithResponses(responses, () => requestCount++);
    const tool = toolDefinition('list_projects', listProjectsInputSchema, listProjectsOutputSchema);

    await client.callTool(tool, { status: 'active' });
    await client.callTool(tool, {});
    assert.equal(requestCount, 2);
  });

  it('rejects an invalid status enum and a response outside the nullable array schema', async () => {
    process.env['MNEMA_API_KEY'] = 'test-only-key';
    let requestCount = 0;
    const client = clientWithResponses([{ projects: 'not-an-array' }], () => requestCount++);
    const tool = toolDefinition('list_projects', listProjectsInputSchema, listProjectsOutputSchema);

    await assert.rejects(client.callTool(tool, { status: 'deleted' }), (error: unknown) =>
      error instanceof MnemaMcpError && error.category.startsWith('schema_validation:list_projects:inputSchema:enum:'));
    await assert.rejects(client.callTool(tool, { status: 'all' }), (error: unknown) =>
      error instanceof MnemaMcpError && error.category.startsWith('schema_validation:list_projects:outputSchema:'));
    assert.equal(requestCount, 1);
  });

  it('validates get_project required input and nested nullable project/folder/task structures', async () => {
    process.env['MNEMA_API_KEY'] = 'test-only-key';
    const client = clientWithResponses([{
      error: null,
      project: { id: 'p-1', name: 'Y', slug: 'y' },
      folders: [{ id: 'f-1', name: 'Docs' }],
      recentTasks: [{ arbitrary: 'allowed by the returned schema' }],
    }]);
    const tool = toolDefinition('get_project', getProjectInputSchema, getProjectOutputSchema);

    await assert.rejects(client.callTool(tool, {}), (error: unknown) =>
      error instanceof MnemaMcpError && error.category.startsWith('schema_validation:get_project:inputSchema:required:'));
    await client.callTool(tool, { project: 'y' });
  });

  it('rejects invalid nested folders and unexpected additional properties', async () => {
    process.env['MNEMA_API_KEY'] = 'test-only-key';
    const client = clientWithResponses([{
      error: null,
      project: null,
      folders: 'invalid array',
      recentTasks: null,
    }]);
    const tool = toolDefinition('get_project', getProjectInputSchema, getProjectOutputSchema);
    await assert.rejects(client.callTool(tool, { project: 'y' }), (error: unknown) =>
      error instanceof MnemaMcpError && error.category.startsWith('schema_validation:get_project:outputSchema:'));

    const extraClient = clientWithResponses([{
      error: null,
      project: null,
      folders: [],
      recentTasks: [],
      unexpected: true,
    }]);
    const strictOutput = toolDefinition('get_project', getProjectInputSchema, {
      ...getProjectOutputSchema,
      additionalProperties: false,
    });
    await assert.rejects(extraClient.callTool(strictOutput, { project: 'y' }), (error: unknown) =>
      error instanceof MnemaMcpError && error.category.startsWith('schema_validation:get_project:outputSchema:additionalProperties:'));
  });

  it('supports not schemas and reports unsupported keywords with tool and schema context', async () => {
    const notSchema: JsonSchema = {
      type: 'object',
      not: { required: ['blocked'] },
      additionalProperties: true,
    };
    assert.doesNotThrow(() => validateFixture({ safe: true }, notSchema));
    assert.throws(() => validateFixture({ blocked: true }, notSchema), MnemaMcpError);

    process.env['MNEMA_API_KEY'] = 'test-only-key';
    const client = clientWithResponses([{}]);
    const unsupported: MnemaMcpTool = {
      name: 'list_projects',
      inputSchema: { type: 'object', unevaluatedProperties: false } as JsonSchema,
    };
    await assert.rejects(client.callTool(unsupported, {}), (error: unknown) =>
      error instanceof MnemaMcpError
        && error.category === 'unsupported_schema:list_projects:inputSchema:unevaluatedProperties:#');
  });

  it('supports oneOf, allOf, local definitions and $ref', () => {
    const schema = {
      $schema: 'http://json-schema.org/draft-07/schema#',
      definitions: { projectId: { type: 'string', minLength: 2 } },
      allOf: [
        { properties: { id: { $ref: '#/definitions/projectId' } }, required: ['id'] },
        { properties: { kind: { enum: ['project', 'folder'] } } },
      ],
      properties: {
        value: { oneOf: [{ type: 'string' }, { type: 'integer' }] },
      },
      type: 'object',
    } as unknown as JsonSchema;
    assert.doesNotThrow(() => validateFixture({ id: 'p-1', kind: 'project', value: 2 }, schema));
    assert.throws(() => validateFixture({ id: 'p', kind: 'unknown', value: true }, schema), MnemaMcpError);
  });

  it('supports arrays with omitted items, Draft-07 tuple items and additionalItems', () => {
    assert.doesNotThrow(() => validateFixture([1, 'anything', null], { type: 'array' }));
    assert.doesNotThrow(() => validateFixture([], { type: 'array', items: false }));
    assert.throws(() => validateFixture(['blocked'], { type: 'array', items: false }), MnemaMcpError);
    const tuple = {
      type: 'array',
      items: [{ type: 'string' }, { type: 'integer' }],
      additionalItems: false,
    } as unknown as JsonSchema;
    assert.doesNotThrow(() => validateFixture(['doc-1', 2], tuple));
    assert.throws(() => validateFixture(['doc-1', '2'], tuple), MnemaMcpError);
    assert.throws(() => validateFixture(['doc-1', 2, 3], tuple), MnemaMcpError);
  });

  it('supports nested nullable arrays, objects, date-time and uri formats', () => {
    const schema: JsonSchema = {
      type: 'object',
      required: ['items', 'createdAt', 'source'],
      properties: {
        items: { anyOf: [{ type: 'array', items: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } }, { type: 'null' }] },
        createdAt: { type: 'string', format: 'date-time' },
        source: { type: 'string', format: 'uri' },
      },
    };
    assert.doesNotThrow(() => validateFixture({ items: [{ id: 'd-1' }], createdAt: '2026-01-01T00:00:00Z', source: 'https://example.com/doc' }, schema));
    assert.doesNotThrow(() => validateFixture({ items: null, createdAt: '2026-01-01T00:00:00Z', source: 'https://example.com/doc' }, schema));
    assert.throws(() => validateFixture({ items: [{ id: 9 }], createdAt: 'not-date', source: 'not-uri' }, schema), MnemaMcpError);
  });

  it('validates schema-valued additionalProperties and const', () => {
    const schema: JsonSchema = {
      type: 'object',
      properties: { kind: { const: 'document' } },
      additionalProperties: { type: 'string' },
    };
    assert.doesNotThrow(() => validateFixture({ kind: 'document', label: 'Y' }, schema));
    assert.throws(() => validateFixture({ kind: 'folder', label: 'Y' }, schema), MnemaMcpError);
    assert.throws(() => validateFixture({ kind: 'document', label: 1 }, schema), MnemaMcpError);
  });

  it('preflights schemas before retrieval and reports only sanitized validation diagnostics', async () => {
    const client = clientWithResponses([]);
    const listProjects = toolDefinition('list_projects', listProjectsInputSchema, listProjectsOutputSchema);
    const getProject = toolDefinition('get_project', getProjectInputSchema, getProjectOutputSchema);
    assert.doesNotThrow(() => client.preflightToolContracts([listProjects, getProject], ['list_projects', 'get_project']));

    process.env['MNEMA_API_KEY'] = 'test-only-key';
    const failingClient = clientWithResponses([{ projects: 'SECRET-CONTENT' }]);
    await assert.rejects(failingClient.callTool(listProjects, {}), (error: unknown) => {
      assert.ok(error instanceof MnemaMcpError);
      assert.match(error.category, /list_projects:outputSchema/);
      assert.match(error.category, /schema_validation/);
      assert.equal(error.category.includes('SECRET-CONTENT'), false);
      assert.equal(error.diagnostic?.tool, 'list_projects');
      assert.equal(error.diagnostic?.schema, 'outputSchema');
      assert.ok(error.diagnostic?.schemaPath.startsWith('#/'));
      assert.ok(error.diagnostic?.keyword);
      return true;
    });
  });

  it('reports JSON-RPC failures and missing structuredContent without response details', async () => {
    process.env['MNEMA_API_KEY'] = 'test-only-key';
    const rpcClient = new MnemaMcpClient({
      fetchImpl: async (_input, request) => {
        const body = JSON.parse(String(request?.body)) as { id: number };
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, error: { code: -32000, message: 'private payload' } }));
      },
    });
    const tool = toolDefinition('list_projects', listProjectsInputSchema, listProjectsOutputSchema);
    await assert.rejects(rpcClient.callTool(tool, {}), (error: unknown) =>
      error instanceof MnemaMcpError && error.category.includes('jsonrpc_-32000') && !error.message.includes('private payload'));

    const missingClient = clientWithResponses([undefined]);
    await assert.rejects(missingClient.callTool(tool, {}), (error: unknown) =>
      error instanceof MnemaMcpError && error.category.includes('structured_content_missing:list_projects'));
  });

  it('rejects unknown keywords rather than silently accepting schemas', async () => {
    process.env['MNEMA_API_KEY'] = 'test-only-key';
    const unsupportedSchemas: Array<[string, JsonSchema]> = [
      ['unevaluatedProperties', { type: 'object', unevaluatedProperties: false }],
    ];

    for (const [keyword, inputSchema] of unsupportedSchemas) {
      const client = clientWithResponses([{}]);
      const tool = toolDefinition('get_project', inputSchema, {});
      await assert.rejects(client.callTool(tool, {}), (error: unknown) =>
        error instanceof MnemaMcpError
          && error.category.startsWith(`unsupported_schema:get_project:inputSchema:${keyword}:`));
    }
  });
});

function toolDefinition(name: string, inputSchema: JsonSchema, outputSchema: JsonSchema): MnemaMcpTool {
  return { name, inputSchema, outputSchema };
}

function clientWithResponses(responses: unknown[], onRequest = () => {}): MnemaMcpClient {
  let index = 0;
  return new MnemaMcpClient({
    fetchImpl: async (_input, request) => {
      onRequest();
      const requestBody = JSON.parse(String(request?.body)) as { id: number };
      const structuredContent = responses[index++];
      return new Response(JSON.stringify({
        jsonrpc: '2.0',
        id: requestBody.id,
        result: structuredContent === undefined ? {} : { structuredContent },
      }));
    },
  });
}

function validateFixture(value: unknown, schema: JsonSchema): void {
  validateJsonSchema(value, schema);
}
