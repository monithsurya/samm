import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseStructuredFile } from './github.code-analysis.extractors.ts';
import {
  entityIdentityKey,
  isSafeRepositoryPath,
  languageForPath,
  relationshipIdentityKey,
} from './github.code-analysis.identity.ts';
import { resolveCommitGraph } from './github.code-analysis.resolver.ts';
import { TypeScriptParserAdapter } from './github.code-analysis.typescript.ts';

describe('GitHub code analysis framework, manifest, and schema extractors', () => {
  it('computes deterministic IDs and validates safe repository paths and languages', () => {
    assert.equal(
      entityIdentityKey('CLASS', 'src/a.ts', 'AppService', 10),
      entityIdentityKey('CLASS', 'src/a.ts', 'AppService', 10),
    );
    assert.notEqual(
      entityIdentityKey('CLASS', 'src/a.ts', 'AppService', 10),
      entityIdentityKey('CLASS', 'src/a.ts', 'AppService', 11),
    );
    assert.equal(
      relationshipIdentityKey('CALLS', 'src', 'tgt', undefined, 'src/a.ts', 5, 'resolver'),
      relationshipIdentityKey('CALLS', 'src', 'tgt', undefined, 'src/a.ts', 5, 'resolver'),
    );
    assert.equal(isSafeRepositoryPath('src/github/controller.ts'), true);
    assert.equal(isSafeRepositoryPath('../secrets.txt'), false);
    assert.equal(isSafeRepositoryPath('/etc/passwd'), false);
    assert.equal(languageForPath('Cargo.toml'), 'toml');
    assert.equal(languageForPath('pnpm-lock.yaml'), 'yaml');
    assert.equal(languageForPath('Dockerfile.prod'), 'text');
    assert.equal(languageForPath('README.md'), null);
  });

  it('extracts NestJS, Express, Fastify, and Next.js App Router endpoints with normalized routes', () => {
    const adapter = new TypeScriptParserAdapter();
    const files = new Map<string, string>([
      [
        'src/users.controller.ts',
        `class Controller {}
         function Get(_p?: string) { return () => undefined; }
         @Controller('users')
         export class UsersController {
           @Get()
           list(): string[] { return []; }
           @Get(':id')
           getOne(): string { return ''; }
         }`,
      ],
      [
        'src/express-routes.ts',
        `import express from 'express';
         const app = express();
         function getHealth() {}
         app.get('/health', getHealth);`,
      ],
      [
        'src/fastify-routes.ts',
        `import fastify from 'fastify';
         const server = fastify();
         server.route({ method: 'POST', url: '/webhooks', handler: async () => ({ ok: true }) });`,
      ],
      [
        'src/app/api/items/route.ts',
        `export async function GET() { return null; }
         export const DELETE = async () => null;`,
      ],
    ]);

    const parsed = adapter.parseProject(files);
    const nest = parsed.get('src/users.controller.ts');
    assert.ok(nest);
    const nestRoutes = nest.entities.filter((e) => e.entityType === 'API_ENDPOINT').map((e) => e.qualifiedName);
    assert.deepEqual(nestRoutes, ['GET /users', 'GET /users/:id']);
    assert.ok(nest.relationships.every((rel) => rel.relationshipType !== 'HANDLED_BY' || rel.resolutionState === 'RESOLVED'));

    const expressFacts = parsed.get('src/express-routes.ts');
    assert.ok(expressFacts?.entities.some((e) => e.qualifiedName === 'GET /health'));

    const fastifyFacts = parsed.get('src/fastify-routes.ts');
    assert.ok(fastifyFacts?.entities.some((e) => e.qualifiedName === 'POST /webhooks'));

    const nextFacts = parsed.get('src/app/api/items/route.ts');
    assert.ok(nextFacts);
    assert.ok(nextFacts.entities.some((e) => e.qualifiedName === 'GET /api/items'));
    assert.ok(nextFacts.entities.some((e) => e.qualifiedName === 'DELETE /api/items'));
  });

  it('extracts Prisma models/relations, SQL tables/foreign keys, OpenAPI, GraphQL, manifests, and Docker/workflows without values', () => {
    const prismaFacts = parseStructuredFile({
      path: 'prisma/schema.prisma',
      language: 'prisma',
      content: `model User {
        id String @id
        posts Post[]
      }
      model Post {
        id String @id
        authorId String
        author User @relation(fields: [authorId], references: [id])
      }`,
    });
    assert.ok(prismaFacts);
    assert.ok(prismaFacts.entities.some((e) => e.entityType === 'DATABASE_MODEL' && e.name === 'User'));
    assert.ok(prismaFacts.relationships.some((r) => r.relationshipType === 'RELATES_TO_MODEL' && r.resolutionState === 'RESOLVED'));

    const sql1 = parseStructuredFile({
      path: 'migrations/001_users.sql',
      language: 'sql',
      content: `CREATE TABLE "users" ("id" TEXT PRIMARY KEY, "email" TEXT NOT NULL);`,
    });
    const sql2 = parseStructuredFile({
      path: 'migrations/002_orders.sql',
      language: 'sql',
      content: `CREATE TABLE "orders" ("id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL);
                ALTER TABLE "orders" ADD CONSTRAINT "orders_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id");`,
    });
    assert.ok(sql1 && sql2);
    const resolvedSql = resolveCommitGraph([sql1, sql2]);
    assert.ok(resolvedSql.relationships.some((r) => r.relationshipType === 'REFERENCES_DATABASE_MODEL' && r.resolutionState === 'RESOLVED'));

    const openapi = parseStructuredFile({
      path: 'docs/openapi.yaml',
      language: 'yaml',
      content: `openapi: 3.0.3\npaths:\n  /orders:\n    get:\n      operationId: listOrders\n`,
    });
    assert.ok(openapi?.entities.some((e) => e.entityType === 'API_ENDPOINT' && e.qualifiedName === 'GET /orders'));

    const graphql = parseStructuredFile({
      path: 'schema.graphql',
      language: 'graphql',
      content: `type Account {\n  id: ID!\n  email: String!\n}\n`,
    });
    assert.ok(graphql?.entities.some((e) => e.entityType === 'API_SCHEMA' && e.name === 'Account'));
    assert.ok(graphql?.entities.some((e) => e.entityType === 'API_SCHEMA_FIELD' && e.qualifiedName === 'Account.email'));

    const workflow = parseStructuredFile({
      path: '.github/workflows/deploy.yml',
      language: 'yaml',
      content: `jobs:\n  build:\n    steps:\n      - uses: actions/checkout@v4\n      - run: echo "\${{ secrets.DEPLOY_TOKEN }}"\n`,
    });
    assert.ok(workflow?.entities.some((e) => e.entityType === 'PACKAGE' && e.name === 'actions/checkout'));
    assert.ok(workflow?.environmentReferences.some((e) => e.name === 'DEPLOY_TOKEN'));
    assert.equal(JSON.stringify(workflow).includes('super-secret'), false);

    const pkgJson = parseStructuredFile({
      path: 'package.json',
      language: 'json',
      content: `{"name":"svc","dependencies":{"express":"^5.0.0"}}`,
    });
    assert.ok(pkgJson?.entities.some((e) => e.entityType === 'PACKAGE' && e.name === 'express'));

    const goMod = parseStructuredFile({
      path: 'go.mod',
      language: 'go',
      content: `module github.com/acme/svc\nrequire github.com/gin-gonic/gin v1.10.0\n`,
    });
    assert.ok(goMod?.entities.some((e) => e.entityType === 'PACKAGE' && e.name === 'github.com/gin-gonic/gin'));
  });
});
