import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  argumentForExternalId,
  projectScopedArgs,
  recordsOfKind,
  scalarString,
} from './mnema.schema-tools.ts';
import { MnemaMcpError, type JsonSchema, type MnemaMcpTool } from './mnema.mcp-client.ts';

describe('Mnema schema-driven normalization', () => {
  it('unwraps nullable anyOf array branches before finding project records', () => {
    const schema = {
      type: 'object',
      properties: {
        projects: {
          anyOf: [
            {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  id: { type: 'string' },
                  name: { type: 'string' },
                  slug: { type: 'string' },
                },
                required: ['id', 'name'],
              },
            },
            { type: 'null' },
          ],
        },
      },
    } as JsonSchema;
    const records = recordsOfKind({ projects: [{ id: 'p-1', name: 'Y', slug: 'y' }] }, schema, 'project');
    assert.equal(records.length, 1);
    assert.equal(scalarString(records[0].value, records[0].schema, 'name'), 'Y');
    assert.doesNotThrow(() => recordsOfKind({ projects: null }, schema, 'project'));
  });

  it('treats arrays without items as valid but does not infer record fields', () => {
    const schema = { type: 'object', properties: { docs: { type: 'array' } } } as JsonSchema;
    assert.deepEqual(recordsOfKind({ docs: [{ id: 'd-1', title: 'Y' }] }, schema, 'document'), []);
  });

  it('extracts records only through fields declared in the returned JSON schema', () => {
    const schema = {
      type: 'object',
      properties: {
        documents: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              document_id: { type: 'string', description: 'Document identifier' },
              title: { type: 'string' },
            },
            required: ['document_id', 'title'],
          },
        },
      },
    } as JsonSchema;
    const data = { documents: [{ document_id: 'd-1', title: 'Y runbook' }] };
    const records = recordsOfKind(data, schema, 'document');
    assert.equal(records.length, 1);
    assert.equal(scalarString(records[0].value, records[0].schema, 'title'), 'Y runbook');
    assert.equal(scalarString(records[0].value, records[0].schema, 'documentId'), 'd-1');
  });

  it('uses actual tool schema property names for project and document arguments', () => {
    const projectTool: MnemaMcpTool = {
      name: 'get_project',
      inputSchema: {
        type: 'object',
        properties: { project_identifier: { type: 'string' } },
        required: ['project_identifier'],
      },
    };
    assert.deepEqual(argumentForExternalId(projectTool, 'p-1', 'project'), {
      project_identifier: 'p-1',
    });

    const listTool: MnemaMcpTool = {
      name: 'list_docs',
      inputSchema: {
        type: 'object',
        properties: { project_id: { type: 'string' }, folder_id: { type: 'string' } },
        required: ['project_id', 'folder_id'],
      },
    };
    assert.deepEqual(projectScopedArgs(listTool, 'p-1', ['f-1']), {
      project_id: 'p-1', folder_id: 'f-1',
    });
  });

  it('fails closed when the schema is ambiguous or cannot scope listing to Y', () => {
    const ambiguous: MnemaMcpTool = {
      name: 'get_doc',
      inputSchema: {
        type: 'object',
        properties: { document_id: { type: 'string' }, doc_identifier: { type: 'string' } },
        required: ['document_id'],
      },
    };
    assert.throws(() => argumentForExternalId(ambiguous, 'd-1', 'document'), (error: unknown) =>
      error instanceof MnemaMcpError && error.category === 'ambiguous_identifier_argument');

    const unscoped: MnemaMcpTool = { name: 'list_docs', inputSchema: { type: 'object' } };
    assert.throws(() => projectScopedArgs(unscoped, 'p-1', []), (error: unknown) =>
      error instanceof MnemaMcpError && error.category === 'project_scope_unsupported');
  });
});
