import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import {
  JsonSchemaValidationError,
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

  it('rejects an invalid status enum and invalid nested project values', async () => {
    process.env['MNEMA_API_KEY'] = 'test-only-key';
    let requestCount = 0;
    const client = clientWithResponses([{ projects: [{ id: 42, name: 'Y', slug: 'y' }] }], () => requestCount++);
    const tool = toolDefinition('list_projects', listProjectsInputSchema, listProjectsOutputSchema);

    await assert.rejects(client.callTool(tool, { status: 'deleted' }), (error: unknown) =>
      error instanceof MnemaMcpError && error.category.startsWith('schema_validation:list_projects:inputSchema:enum:'));
    await assert.rejects(client.callTool(tool, { status: 'all' }), (error: unknown) =>
      error instanceof MnemaMcpError && error.category.startsWith('schema_validation:list_projects:outputSchema:anyOf:'));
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
      error instanceof MnemaMcpError && error.category.startsWith('schema_validation:get_project:outputSchema:anyOf:'));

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
    assert.throws(() => validateFixture({ blocked: true }, notSchema), JsonSchemaValidationError);

    process.env['MNEMA_API_KEY'] = 'test-only-key';
    const client = clientWithResponses([{}]);
    const unsupported: MnemaMcpTool = {
      name: 'list_projects',
      inputSchema: { type: 'object', unevaluatedProperties: false } as JsonSchema,
    };
    await assert.rejects(client.callTool(unsupported, {}), (error: unknown) =>
      error instanceof MnemaMcpError
        && error.category === 'unsupported_schema:list_projects:inputSchema:unevaluatedProperties:$');
  });

  it('continues to reject unsupported schema features with a precise keyword', async () => {
    process.env['MNEMA_API_KEY'] = 'test-only-key';
    const unsupportedSchemas: Array<[string, JsonSchema]> = [
      ['$ref', { type: 'object', $ref: '#/definitions/Project' }],
      ['oneOf', { type: 'object', oneOf: [{ type: 'string' }] }],
      ['allOf', { type: 'object', allOf: [{ type: 'string' }] }],
      ['format', { type: 'string', format: 'uuid' }],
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
        result: { structuredContent },
      }));
    },
  });
}

function validateFixture(value: unknown, schema: JsonSchema): void {
  validateJsonSchema(value, schema);
}
