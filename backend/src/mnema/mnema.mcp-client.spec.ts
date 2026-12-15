import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { MnemaMcpClient, MnemaMcpError, type MnemaMcpTool } from './mnema.mcp-client.ts';

const previousApiKey = process.env['MNEMA_API_KEY'];
afterEach(() => {
  if (previousApiKey === undefined) delete process.env['MNEMA_API_KEY'];
  else process.env['MNEMA_API_KEY'] = previousApiKey;
});

describe('MnemaMcpClient', () => {
  it('uses the fixed MCP endpoint, bearer auth, required Accept header and JSON-RPC envelope', async () => {
    process.env['MNEMA_API_KEY'] = 'test-only-key';
    let input = '';
    let init: RequestInit | undefined;
    const client = new MnemaMcpClient({
      fetchImpl: async (url, request) => {
        input = String(url);
        init = request;
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { tools: [] } }));
      },
    });

    assert.deepEqual(await client.listTools(), []);
    assert.equal(input, 'https://api.theboringpeople.in/mcp');
    assert.equal(init?.method, 'POST');
    const headers = new Headers(init?.headers);
    assert.equal(headers.get('accept'), 'application/json, text/event-stream');
    assert.equal(headers.get('content-type'), 'application/json');
    assert.equal(headers.get('authorization'), 'Bearer test-only-key');
    assert.deepEqual(JSON.parse(String(init?.body)), {
      jsonrpc: '2.0', id: 1, method: 'tools/list', params: {},
    });
    assert.equal(init?.redirect, 'manual');
    assert.ok(init?.signal instanceof AbortSignal);
  });

  it('reads tools/list input schemas and validates arguments before calling a tool', async () => {
    process.env['MNEMA_API_KEY'] = 'test-only-key';
    const tool: MnemaMcpTool = {
      name: 'list_docs',
      inputSchema: {
        type: 'object',
        properties: { project_id: { type: 'string' } },
        required: ['project_id'],
      },
    };
    let requestCount = 0;
    const client = new MnemaMcpClient({
      fetchImpl: async () => {
        requestCount += 1;
        return new Response(JSON.stringify({
          jsonrpc: '2.0', id: requestCount,
          result: { structuredContent: { documents: [] } },
        }));
      },
    });

    await assert.rejects(client.callTool(tool, {}), (error: unknown) =>
      error instanceof MnemaMcpError && error.category.startsWith('schema_validation:list_docs:inputSchema:required:'));
    assert.equal(requestCount, 0);
    await client.callTool(tool, { project_id: 'mnema-project-id' });
    assert.equal(requestCount, 1);
  });

  it('follows the MCP tools/list cursor and validates structured responses against outputSchema', async () => {
    process.env['MNEMA_API_KEY'] = 'test-only-key';
    const bodies: Array<Record<string, unknown>> = [];
    const client = new MnemaMcpClient({
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        bodies.push(body);
        const params = body.params as Record<string, unknown>;
        const result = params.cursor === undefined
          ? { tools: [], nextCursor: 'page-2' }
          : { tools: [{ name: 'read', inputSchema: { type: 'object' } }] };
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }));
      },
    });
    assert.equal((await client.listTools()).length, 1);
    assert.deepEqual((bodies[1].params as Record<string, unknown>), { cursor: 'page-2' });

    const tool: MnemaMcpTool = {
      name: 'read',
      inputSchema: { type: 'object' },
      outputSchema: {
        type: 'object',
        properties: { markdown: { type: 'string' } },
        required: ['markdown'],
      },
    };
    const badClient = new MnemaMcpClient({
      fetchImpl: async () => new Response(JSON.stringify({
        jsonrpc: '2.0', id: 1, result: { structuredContent: { markdown: 42 } },
      })),
    });
    await assert.rejects(badClient.callTool(tool, {}), (error: unknown) =>
      error instanceof MnemaMcpError && error.category.startsWith('schema_validation:read:outputSchema:type:'));
  });

  it('inspects project tool schemas with exactly one tools/list request and does not follow the cursor', async () => {
    process.env['MNEMA_API_KEY'] = 'test-only-key';
    let requestCount = 0;
    let requestBody: Record<string, unknown> | undefined;
    const client = new MnemaMcpClient({
      fetchImpl: async (_url, init) => {
        requestCount += 1;
        requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return new Response(JSON.stringify({
          jsonrpc: '2.0', id: 1,
          result: {
            tools: [
              { name: 'list_projects', inputSchema: { type: 'object' }, outputSchema: { type: 'object' } },
              { name: 'get_project', inputSchema: { type: 'object' } },
              { name: 'get_doc', inputSchema: { type: 'object' } },
            ],
            nextCursor: 'not-followed',
          },
        }));
      },
    });

    const result = await client.inspectProjectToolSchemasOnce();
    assert.equal(requestCount, 1);
    assert.deepEqual(requestBody, { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
    assert.deepEqual(result.tools.map((tool) => tool.name), ['list_projects', 'get_project']);
    assert.equal(result.tools[1].outputSchema, undefined);
    assert.equal(result.nextCursorExists, true);
  });

  it('handles JSON-RPC errors and tool execution errors without exposing response text', async () => {
    process.env['MNEMA_API_KEY'] = 'test-only-key';
    const tool: MnemaMcpTool = { name: 'get_doc', inputSchema: { type: 'object' } };
    const responses = [
      { jsonrpc: '2.0', id: 1, error: { code: -32602, message: 'secret response content' } },
      { jsonrpc: '2.0', id: 2, result: { isError: true, content: [{ type: 'text', text: 'sensitive body' }] } },
      { jsonrpc: '2.0', id: 3, result: { structuredContent: { error: 'secret response content' } } },
    ];
    let index = 0;
    const client = new MnemaMcpClient({
      fetchImpl: async () => new Response(JSON.stringify(responses[index++])),
    });

    for (const expected of ['jsonrpc_-32602', 'tool_execution_error:get_doc', 'tool_result_error:get_doc']) {
      await assert.rejects(client.callTool(tool, {}), (error: unknown) => {
        assert.ok(error instanceof MnemaMcpError);
        assert.equal(error.category, expected);
        assert.equal(error.message.includes('secret response content'), false);
        assert.equal(error.message.includes('sensitive body'), false);
        return true;
      });
    }
  });

  it('sanitizes HTTP errors and missing configuration', async () => {
    process.env['MNEMA_API_KEY'] = 'test-only-key';
    const client = new MnemaMcpClient({
      fetchImpl: async () => new Response('sensitive response body', { status: 403 }),
    });
    await assert.rejects(client.listTools(), (error: unknown) =>
      error instanceof MnemaMcpError && error.category === 'forbidden' && !error.message.includes('sensitive'));

    delete process.env['MNEMA_API_KEY'];
    await assert.rejects(client.listTools(), (error: unknown) =>
      error instanceof MnemaMcpError && error.category === 'configuration');
  });
});
