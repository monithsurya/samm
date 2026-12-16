import { createHash } from 'node:crypto';
import type { CodeLanguage } from './github.code-analysis.types.js';

export const CODE_EXTRACTOR_VERSION = '1';
export const CODE_PIPELINE_VERSION = 'phase3-v1';

export function entityIdentityKey(
  entityType: string,
  path: string,
  qualifiedName: string,
  startLine: number | undefined,
): string {
  return createHash('sha256')
    .update(JSON.stringify([entityType, path, qualifiedName, startLine ?? null]))
    .digest('hex');
}

export function relationshipIdentityKey(
  relationshipType: string,
  sourceIdentityKey: string,
  targetIdentityKey: string | undefined,
  unresolvedReference: string | undefined,
  path: string,
  startLine: number | undefined,
  extractorName: string,
): string {
  return createHash('sha256')
    .update(JSON.stringify([
      relationshipType,
      sourceIdentityKey,
      targetIdentityKey ?? null,
      unresolvedReference ?? null,
      path,
      startLine ?? null,
      extractorName,
    ]))
    .digest('hex');
}

export function isSafeRepositoryPath(path: string): boolean {
  return path.length > 0 && path.length <= 1_024 &&
    !path.startsWith('/') && !path.includes('\\') && !path.includes('\0') &&
    path.split('/').every((part) => part.length > 0 && part !== '.' && part !== '..');
}

export function languageForPath(path: string): CodeLanguage | null {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase();
  if (name === 'package.json') return 'json';
  if (name === 'pnpm-lock.yaml' || name === 'docker-compose.yml' || name === 'docker-compose.yaml') {
    return 'yaml';
  }
  if (/^docker-compose\.[^/]+\.ya?ml$/.test(name)) return 'yaml';
  if (name === 'cargo.toml' || name === 'pyproject.toml') return 'toml';
  if (name === 'go.mod') return 'go';
  if (name === 'pom.xml') return 'xml';
  if (name === 'dockerfile' || name.startsWith('dockerfile.') || name.endsWith('.dockerfile')) {
    return 'text';
  }
  if (['makefile', 'requirements.txt', 'requirements-dev.txt', 'go.sum', 'cargo.lock', 'gradle.properties'].includes(name)) {
    return 'text';
  }

  const dot = name.lastIndexOf('.');
  const extension = dot > 0 ? name.slice(dot) : '';
  if (['.ts', '.tsx', '.mts', '.cts'].includes(extension)) return 'typescript';
  if (['.js', '.jsx', '.mjs', '.cjs'].includes(extension)) return 'javascript';
  if (extension === '.py' || extension === '.pyi') return 'python';
  if (extension === '.java') return 'java';
  if (extension === '.go') return 'go';
  if (extension === '.rs') return 'rust';
  if (extension === '.c' || extension === '.h') return 'c';
  if (['.cc', '.cpp', '.cxx', '.hh', '.hpp', '.hxx'].includes(extension)) return 'cpp';
  if (extension === '.cs') return 'csharp';
  if (extension === '.prisma') return 'prisma';
  if (extension === '.sql') return 'sql';
  if (extension === '.json') return 'json';
  if (extension === '.toml') return 'toml';
  if (extension === '.yaml' || extension === '.yml') return 'yaml';
  if (extension === '.xml' || extension === '.csproj') return 'xml';
  if (extension === '.gradle' || extension === '.kts') return 'gradle';
  if (extension === '.graphql' || extension === '.gql') return 'graphql';
  return null;
}

export function isSourceLanguage(language: CodeLanguage): boolean {
  return [
    'typescript', 'javascript', 'python', 'java', 'go', 'rust', 'c', 'cpp', 'csharp',
  ].includes(language);
}
