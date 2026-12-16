import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { deserializeFileParseFacts, serializeFileParseFacts } from './github.code-analysis.json.ts';
import { CodeParserRegistry } from './github.code-analysis.parsers.ts';
import { resolveCommitGraph } from './github.code-analysis.resolver.ts';
import { TypeScriptParserAdapter } from './github.code-analysis.typescript.ts';

describe('GitHub code analysis parsers and commit resolution', () => {
  it('resolves TypeScript tsconfig paths, NodeNext .js imports, re-export chains, and calls without false syntax errors', () => {
    const adapter = new TypeScriptParserAdapter();
    const files = new Map<string, string>([
      [
        'tsconfig.json',
        `// tsconfig with comments
        {
          "compilerOptions": {
            "baseUrl": ".",
            "paths": {
              "@core/*": ["src/core/*"]
            }
          }
        }`,
      ],
      [
        'package.json',
        JSON.stringify({ name: '@acme/app', exports: { '.': './src/index.ts' } }),
      ],
      [
        'src/core/base.ts',
        `export interface Runnable { run(): void; }
         export class BaseWorker implements Runnable {
           run(): void {}
         }`,
      ],
      [
        'src/core/math.ts',
        `export function add(a: number, b: number): number { return a + b; }`,
      ],
      [
        'src/core/index.ts',
        `export { add } from './math.js';
         export { BaseWorker } from './base.js';`,
      ],
      [
        'src/app.ts',
        `import { Injectable } from '@nestjs/common';
         import { add, BaseWorker } from '@core/index.js';
         import { missingFn } from './missing-module.js';

         @Injectable()
         export class AppService extends BaseWorker {
           execute(): number {
             const dbUrl = process.env.DATABASE_URL;
             void dbUrl;
             missingFn();
             return add(1, 2);
           }
         }`,
      ],
    ]);

    const analysis = adapter.parseProjectWithCoverage(files);
    assert.equal(analysis.reducedSemanticCoverage, false);

    const appFacts = analysis.factsByPath.get('src/app.ts');
    assert.ok(appFacts);
    assert.equal(appFacts.diagnostics.filter((d) => d.category === 'syntax_error').length, 0);
    assert.ok(appFacts.environmentReferences.some((ref) => ref.name === 'DATABASE_URL'));
    assert.ok(!JSON.stringify(appFacts).includes('dbUrl ='));

    const resolved = resolveCommitGraph([...analysis.factsByPath.values()], files);
    const imports = resolved.relationships.filter(
      (rel) => rel.evidenceFilePath === 'src/app.ts' && rel.relationshipType === 'IMPORTS_FILE',
    );
    assert.equal(imports.find((rel) => rel.unresolvedReference === '@nestjs/common')?.resolutionState, 'EXTERNAL');
    assert.equal(imports.find((rel) => rel.unresolvedReference === './missing-module.js')?.resolutionState, 'UNRESOLVED');
    assert.ok(imports.some((rel) => rel.resolutionState === 'RESOLVED' && rel.targetIdentityKey === analysis.factsByPath.get('src/core/index.ts')?.fileEntity.identityKey));

    const addCall = resolved.relationships.find(
      (rel) => rel.evidenceFilePath === 'src/app.ts' && rel.relationshipType === 'CALLS' && rel.resolutionState === 'RESOLVED',
    );
    assert.ok(addCall);

    const missingCall = resolved.relationships.find(
      (rel) => rel.evidenceFilePath === 'src/app.ts' && rel.relationshipType === 'CALLS' && rel.unresolvedReference === './missing-module.js#missingFn',
    );
    assert.equal(missingCall?.resolutionState, 'UNRESOLVED');

    const extendsRel = resolved.relationships.find(
      (rel) => rel.evidenceFilePath === 'src/app.ts' && rel.relationshipType === 'EXTENDS',
    );
    assert.equal(extendsRel?.resolutionState, 'RESOLVED');
  });

  it('terminates on circular re-exports and preserves ambiguous and non-guessing unresolved references', () => {
    const adapter = new TypeScriptParserAdapter();
    const files = new Map<string, string>([
      [
        'tsconfig.json',
        JSON.stringify({
          compilerOptions: {
            baseUrl: '.',
            paths: { '@ambig/*': ['src/a/*', 'src/b/*'] },
          },
        }),
      ],
      ['src/a/shared.ts', 'export function helper() { return 1; }'],
      ['src/b/shared.ts', 'export function helper() { return 2; }'],
      ['src/cycle-a.ts', `export { loopFn } from './cycle-b.js';`],
      ['src/cycle-b.ts', `export { loopFn } from './cycle-a.js';`],
      ['src/unrelated.ts', 'export function secretStandalone() { return 3; }'],
      [
        'src/consumer.ts',
        `import { helper } from '@ambig/shared';
         import { loopFn } from './cycle-a.js';
         declare function secretStandalone(): number;
         export function run() {
           helper();
           loopFn();
           secretStandalone();
         }`,
      ],
    ]);

    const analysis = adapter.parseProjectWithCoverage(files);
    const resolved = resolveCommitGraph([...analysis.factsByPath.values()], files);

    const ambigImport = resolved.relationships.find(
      (rel) => rel.evidenceFilePath === 'src/consumer.ts' && rel.relationshipType === 'IMPORTS_FILE' && rel.unresolvedReference === '@ambig/shared',
    );
    assert.equal(ambigImport?.resolutionState, 'AMBIGUOUS');

    const loopCall = resolved.relationships.find(
      (rel) => rel.evidenceFilePath === 'src/consumer.ts' && rel.relationshipType === 'CALLS' && rel.unresolvedReference === './cycle-a.js#loopFn',
    );
    assert.equal(loopCall?.resolutionState, 'UNRESOLVED');

    const bareCall = resolved.relationships.find(
      (rel) => rel.evidenceFilePath === 'src/consumer.ts' && rel.relationshipType === 'CALLS' && rel.unresolvedReference === 'secretStandalone',
    );
    assert.equal(bareCall?.resolutionState, 'UNRESOLVED');
  });

  it('recovers from TypeScript syntax errors and reports syntactic fallback limit diagnostics', () => {
    const adapter = new TypeScriptParserAdapter();
    const broken = adapter.parseSyntactic(
      'src/broken.ts',
      `export function healthyOne() { return 1; }
       export function broken( {
       export function healthyTwo() { return 2; }`,
      true,
    );

    assert.ok(broken.diagnostics.some((d) => d.category === 'syntax_error'));
    assert.ok(broken.diagnostics.some((d) => d.category === 'extractor_limit'));
    assert.equal(broken.fileEntity.metadata?.['reducedSemanticCoverage'], true);
    assert.ok(broken.entities.some((entity) => entity.name === 'healthyOne'));
  });

  it('round-trips FileParseFacts through JSON cache serialization and re-resolves shifted target commits', () => {
    const adapter = new TypeScriptParserAdapter();
    const commit1 = new Map<string, string>([
      ['src/target.ts', 'export function ping() { return 1; }'],
      ['src/caller.ts', `import { ping } from './target.js'; export function main() { return ping(); }`],
    ]);
    const facts1 = adapter.parseProject(commit1);
    const callerFacts1 = facts1.get('src/caller.ts');
    assert.ok(callerFacts1);
    const json = serializeFileParseFacts(callerFacts1);
    const roundTripped = deserializeFileParseFacts(json);
    assert.ok(roundTripped);

    const commit2Target = adapter.parseSyntactic(
      'src/target.ts',
      `// shifted by header comment\n// line 2\nexport function ping() { return 1; }`,
    );
    const resolvedCommit2 = resolveCommitGraph([roundTripped, commit2Target]);
    const shiftedPing = commit2Target.entities.find((entity) => entity.name === 'ping');
    assert.ok(shiftedPing);
    const callEdge = resolvedCommit2.relationships.find(
      (rel) => rel.evidenceFilePath === 'src/caller.ts' && rel.relationshipType === 'CALLS',
    );
    assert.equal(callEdge?.resolutionState, 'RESOLVED');
    assert.equal(callEdge?.targetIdentityKey, shiftedPing.identityKey);
  });

  it('parses Python, Go, Rust, Java, C, C++, and C# via tree-sitter WASM adapters', async () => {
    const registry = new CodeParserRegistry();
    const samples: Array<{ path: string; language: 'python' | 'go' | 'rust' | 'java' | 'c' | 'cpp' | 'csharp'; content: string; expectedSymbol: string }> = [
      {
        path: 'app/service.py',
        language: 'python',
        content: `import os\nclass Greeter:\n    def greet(self):\n        return os.getenv('GREETING')\n`,
        expectedSymbol: 'Greeter.greet',
      },
      {
        path: 'pkg/server.go',
        language: 'go',
        content: `package server\nimport "os"\ntype Config struct { Port string }\nfunc Start() string { return os.Getenv("PORT") }\n`,
        expectedSymbol: 'Config',
      },
      {
        path: 'src/lib.rs',
        language: 'rust',
        content: `pub struct Worker;\nimpl Worker {\n    pub fn run(&self) {}\n}\n`,
        expectedSymbol: 'Worker.run',
      },
      {
        path: 'src/Main.java',
        language: 'java',
        content: `package app;\npublic class Main { public void run() {} }\n`,
        expectedSymbol: 'Main.run',
      },
      {
        path: 'src/util.c',
        language: 'c',
        content: `#include "util.h"\nint compute(int x) { return x + 1; }\n`,
        expectedSymbol: 'compute',
      },
      {
        path: 'src/engine.cpp',
        language: 'cpp',
        content: `class Engine { public: void tick() {} };\nint launch() { return 0; }\n`,
        expectedSymbol: 'launch',
      },
      {
        path: 'src/Program.cs',
        language: 'csharp',
        content: `namespace App { public class Program { public static void Main() {} } }\n`,
        expectedSymbol: 'App.Program.Main',
      },
    ];

    for (const sample of samples) {
      const facts = await registry.parse({ path: sample.path, language: sample.language, content: sample.content });
      assert.ok(facts, `expected facts for ${sample.language}`);
      assert.ok(
        facts.entities.some((entity) => entity.qualifiedName === sample.expectedSymbol),
        `expected ${sample.expectedSymbol} in ${sample.language}`,
      );
    }
  });
});
