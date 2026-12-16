import ts from 'typescript';
import {
  entityIdentityKey,
  isSafeRepositoryPath,
  relationshipIdentityKey,
} from './github.code-analysis.identity.js';
import type {
  CodeLanguage,
  EntityFact,
  FileParseFacts,
  RelationshipFact,
  ResolutionState,
} from './github.code-analysis.types.js';

const RESOLVER_NAME = 'commit-relationship-resolver';
const RESOLVER_VERSION = '1';
const TS_PROBE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.d.ts', '.js', '.jsx', '.mjs', '.cjs', '.json'];
const NODE_NEXT_EXTENSION_MAP = new Map<string, readonly string[]>([
  ['.js', ['.ts', '.tsx', '.d.ts', '.js', '.jsx']],
  ['.jsx', ['.tsx', '.ts', '.jsx', '.js']],
  ['.mjs', ['.mts', '.d.mts', '.mjs']],
  ['.cjs', ['.cts', '.d.cts', '.cjs']],
]);

interface TsConfigResolution {
  dir: string;
  baseUrl?: string;
  paths: Array<{ pattern: string; targets: string[] }>;
}

interface PackageJsonResolution {
  dir: string;
  name?: string;
  main?: string;
  types?: string;
  exports?: unknown;
  imports?: unknown;
}

type ModuleTargetResolution =
  | { state: 'RESOLVED'; targetPath: string }
  | { state: 'AMBIGUOUS'; targetPaths: string[] }
  | { state: 'EXTERNAL' }
  | { state: 'UNRESOLVED'; note?: string };

export interface ResolvedCommitGraph {
  entities: EntityFact[];
  relationships: RelationshipFact[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function directoryOf(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash < 0 ? '' : path.slice(0, slash);
}

function normalizeRelativePath(baseDir: string, relative: string): string | null {
  const cleaned = relative.startsWith('/') ? relative.slice(1) : (baseDir ? `${baseDir}/${relative}` : relative);
  const parts: string[] = [];
  for (const segment of cleaned.split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') {
      if (parts.length === 0) return null;
      parts.pop();
    } else {
      parts.push(segment);
    }
  }
  const normalized = parts.join('/');
  return isSafeRepositoryPath(normalized) ? normalized : null;
}

function parseTsConfigTree(configFiles: ReadonlyMap<string, string>): TsConfigResolution[] {
  const configs: TsConfigResolution[] = [];
  const parseRaw = (path: string): Record<string, unknown> | null => {
    const content = configFiles.get(path);
    if (!content) return null;
    const parsed = ts.parseConfigFileTextToJson(path, content);
    return isRecord(parsed.config) ? parsed.config : null;
  };

  for (const [path] of configFiles) {
    const basename = path.slice(path.lastIndexOf('/') + 1).toLowerCase();
    if (basename !== 'tsconfig.json') continue;
    const chain: Array<{ dir: string; options: Record<string, unknown> }> = [];
    const visited = new Set<string>();
    let currentPath: string | null = path;
    while (currentPath && !visited.has(currentPath) && visited.size < 8) {
      visited.add(currentPath);
      const parsed = parseRaw(currentPath);
      if (!parsed) break;
      const options = parsed['compilerOptions'];
      chain.push({
        dir: directoryOf(currentPath),
        options: isRecord(options) ? options : {},
      });
      const ext = parsed['extends'];
      if (typeof ext === 'string' && ext.startsWith('.')) {
        const next = normalizeRelativePath(directoryOf(currentPath), ext);
        currentPath = next ? (next.endsWith('.json') ? next : `${next}.json`) : null;
      } else {
        currentPath = null;
      }
    }
    if (chain.length === 0) continue;
    const mergedOptions: Record<string, unknown> = {};
    let baseDir = directoryOf(path);
    for (let index = chain.length - 1; index >= 0; index -= 1) {
      const entry = chain[index];
      if (!entry) continue;
      Object.assign(mergedOptions, entry.options);
      if (typeof entry.options['baseUrl'] === 'string') baseDir = entry.dir;
    }
    const rawBaseUrl = typeof mergedOptions['baseUrl'] === 'string' ? mergedOptions['baseUrl'] : undefined;
    const resolvedBaseUrl = rawBaseUrl !== undefined
      ? (rawBaseUrl === '.' || rawBaseUrl === './'
          ? baseDir
          : normalizeRelativePath(baseDir, rawBaseUrl) ?? undefined)
      : undefined;

    const rawPaths = mergedOptions['paths'];
    const paths: Array<{ pattern: string; targets: string[] }> = [];
    if (isRecord(rawPaths)) {
      for (const [pattern, rawTargets] of Object.entries(rawPaths)) {
        if (!Array.isArray(rawTargets)) continue;
        const targets = rawTargets.filter((item): item is string => typeof item === 'string');
        if (targets.length > 0) paths.push({ pattern, targets });
      }
      paths.sort((a, b) => b.pattern.length - a.pattern.length);
    }

    configs.push({
      dir: directoryOf(path),
      ...(resolvedBaseUrl !== undefined ? { baseUrl: resolvedBaseUrl } : {}),
      paths,
    });
  }
  configs.sort((a, b) => b.dir.length - a.dir.length);
  return configs;
}

function parsePackageJsons(configFiles: ReadonlyMap<string, string>): PackageJsonResolution[] {
  const packages: PackageJsonResolution[] = [];
  for (const [path, content] of configFiles) {
    const basename = path.slice(path.lastIndexOf('/') + 1).toLowerCase();
    if (basename !== 'package.json') continue;
    try {
      const parsed: unknown = JSON.parse(content);
      if (!isRecord(parsed)) continue;
      packages.push({
        dir: directoryOf(path),
        name: typeof parsed['name'] === 'string' ? parsed['name'] : undefined,
        main: typeof parsed['main'] === 'string' ? parsed['main'] : undefined,
        types: typeof parsed['types'] === 'string' ? parsed['types'] : undefined,
        exports: parsed['exports'],
        imports: parsed['imports'],
      });
    } catch {
      continue;
    }
  }
  packages.sort((a, b) => b.dir.length - a.dir.length);
  return packages;
}

function parseGoModules(configFiles: ReadonlyMap<string, string>): string[] {
  const modules: string[] = [];
  for (const [path, content] of configFiles) {
    if (path.slice(path.lastIndexOf('/') + 1).toLowerCase() !== 'go.mod') continue;
    for (const line of content.split('\n')) {
      const match = /^\s*module\s+([^\s]+)\s*(?:\/\/.*)?$/.exec(line);
      if (match?.[1]) modules.push(match[1]);
    }
  }
  return modules;
}

function extractExportTargetString(entry: unknown, depth = 0): string | null {
  if (depth > 6) return null;
  if (typeof entry === 'string') return entry;
  if (Array.isArray(entry)) {
    for (const item of entry) {
      const target = extractExportTargetString(item, depth + 1);
      if (target) return target;
    }
    return null;
  }
  if (isRecord(entry)) {
    for (const condition of ['types', 'import', 'node', 'require', 'default']) {
      if (condition in entry) {
        const target = extractExportTargetString(entry[condition], depth + 1);
        if (target) return target;
      }
    }
  }
  return null;
}

function resolvePackageSubpath(pkg: PackageJsonResolution, subpath: string): string[] {
  const candidates: string[] = [];
  const normalizedSubpath = subpath === '.' ? '.' : `./${subpath.replace(/^\.\//, '')}`;
  if (pkg.exports !== undefined) {
    if (typeof pkg.exports === 'string' && normalizedSubpath === '.') {
      candidates.push(pkg.exports);
    } else if (isRecord(pkg.exports)) {
      if (normalizedSubpath in pkg.exports) {
        const direct = extractExportTargetString(pkg.exports[normalizedSubpath]);
        if (direct) candidates.push(direct);
      } else {
        for (const [key, value] of Object.entries(pkg.exports)) {
          const star = key.indexOf('*');
          if (star >= 0) {
            const prefix = key.slice(0, star);
            const suffix = key.slice(star + 1);
            if (normalizedSubpath.startsWith(prefix) && normalizedSubpath.endsWith(suffix)) {
              const matched = normalizedSubpath.slice(prefix.length, normalizedSubpath.length - suffix.length);
              const rawTarget = extractExportTargetString(value);
              if (rawTarget) candidates.push(rawTarget.replaceAll('*', matched));
            }
          }
        }
        if (normalizedSubpath === '.') {
          const rootDirect = extractExportTargetString(pkg.exports);
          if (rootDirect && !Object.keys(pkg.exports).some((key) => key.startsWith('.'))) {
            candidates.push(rootDirect);
          }
        }
      }
    }
  }
  if (candidates.length === 0 && normalizedSubpath === '.') {
    if (pkg.types) candidates.push(pkg.types);
    if (pkg.main) candidates.push(pkg.main);
    if (!pkg.types && !pkg.main) candidates.push('./index');
  }
  return candidates;
}

function matchTsPathPattern(
  specifier: string,
  pattern: string,
): { matched: true; wildcard: string } | { matched: false } {
  const star = pattern.indexOf('*');
  if (star < 0) {
    return specifier === pattern ? { matched: true, wildcard: '' } : { matched: false };
  }
  const prefix = pattern.slice(0, star);
  const suffix = pattern.slice(star + 1);
  if (specifier.length < prefix.length + suffix.length) return { matched: false };
  if (!specifier.startsWith(prefix) || !specifier.endsWith(suffix)) return { matched: false };
  return { matched: true, wildcard: specifier.slice(prefix.length, specifier.length - suffix.length) };
}

export function resolveCommitGraph(
  parsedFiles: readonly FileParseFacts[],
  configFiles: ReadonlyMap<string, string> = new Map(),
  allSnapshotFiles?: ReadonlyMap<string, { status: string; language: CodeLanguage | null }>,
): ResolvedCommitGraph {
  const entitiesByKey = new Map<string, EntityFact>();
  const fileEntityByPath = new Map<string, EntityFact>();
  const factsByPath = new Map<string, FileParseFacts>();
  const entitiesByPath = new Map<string, EntityFact[]>();
  const prismaModelsByName = new Map<string, EntityFact[]>();
  const sqlTablesByLowerName = new Map<string, EntityFact[]>();
  const javaClassesByQualifiedSuffix = new Map<string, EntityFact[]>();
  const csharpNamespacesByName = new Map<string, EntityFact[]>();

  const registerEntity = (entity: EntityFact) => {
    if (entitiesByKey.has(entity.identityKey)) return;
    entitiesByKey.set(entity.identityKey, entity);
    const list = entitiesByPath.get(entity.path) ?? [];
    list.push(entity);
    entitiesByPath.set(entity.path, list);

    if (entity.entityType === 'FILE') {
      fileEntityByPath.set(entity.path, entity);
    } else if (entity.entityType === 'DATABASE_MODEL') {
      if (entity.language === 'prisma') {
        const items = prismaModelsByName.get(entity.name) ?? [];
        items.push(entity);
        prismaModelsByName.set(entity.name, items);
      } else if (entity.language === 'sql') {
        const key = entity.name.toLowerCase();
        const items = sqlTablesByLowerName.get(key) ?? [];
        items.push(entity);
        sqlTablesByLowerName.set(key, items);
      }
    } else if (
      entity.language === 'java' &&
      (entity.entityType === 'CLASS' || entity.entityType === 'INTERFACE' || entity.entityType === 'ENUM')
    ) {
      const items = javaClassesByQualifiedSuffix.get(entity.name) ?? [];
      items.push(entity);
      javaClassesByQualifiedSuffix.set(entity.name, items);
    } else if (entity.language === 'csharp' && entity.entityType === 'MODULE' && entity.qualifiedName) {
      const items = csharpNamespacesByName.get(entity.qualifiedName) ?? [];
      items.push(entity);
      csharpNamespacesByName.set(entity.qualifiedName, items);
    }
  };

  for (const facts of parsedFiles) {
    factsByPath.set(facts.path, facts);
    registerEntity(facts.fileEntity);
    for (const entity of facts.entities) registerEntity(entity);
    for (const envRef of facts.environmentReferences) {
      const envEntity: EntityFact = {
        identityKey: entityIdentityKey('ENVIRONMENT_VARIABLE', facts.path, envRef.name, undefined),
        entityType: 'ENVIRONMENT_VARIABLE',
        name: envRef.name,
        qualifiedName: envRef.name,
        path: facts.path,
        language: envRef.language,
        extractorName: RESOLVER_NAME,
        extractorVersion: RESOLVER_VERSION,
      };
      registerEntity(envEntity);
    }
  }

  const tsConfigs = parseTsConfigTree(configFiles);
  const packageJsons = parsePackageJsons(configFiles);
  const packageByDir = new Map(packageJsons.map((pkg) => [pkg.dir, pkg]));
  const packageByName = new Map(
    packageJsons.filter((pkg): pkg is PackageJsonResolution & { name: string } => Boolean(pkg.name))
      .map((pkg) => [pkg.name, pkg]),
  );
  const goModules = parseGoModules(configFiles);

  const probeCandidateFile = (candidatePath: string): string | null => {
    if (fileEntityByPath.has(candidatePath)) return candidatePath;
    const dot = candidatePath.lastIndexOf('.');
    const slash = candidatePath.lastIndexOf('/');
    const ext = dot > slash ? candidatePath.slice(dot).toLowerCase() : '';
    const mappedExtensions = NODE_NEXT_EXTENSION_MAP.get(ext);
    if (mappedExtensions) {
      const stem = candidatePath.slice(0, dot);
      for (const nextExt of mappedExtensions) {
        const probe = `${stem}${nextExt}`;
        if (fileEntityByPath.has(probe)) return probe;
      }
    }
    for (const probeExt of TS_PROBE_EXTENSIONS) {
      const probe = `${candidatePath}${probeExt}`;
      if (fileEntityByPath.has(probe)) return probe;
    }
    const nestedPkg = packageByDir.get(candidatePath);
    if (nestedPkg) {
      for (const rel of resolvePackageSubpath(nestedPkg, '.')) {
        const target = normalizeRelativePath(candidatePath, rel);
        if (target) {
          const hit = probeCandidateFile(target);
          if (hit) return hit;
        }
      }
    }
    for (const probeExt of TS_PROBE_EXTENSIONS) {
      if (probeExt === '.json') continue;
      const probe = `${candidatePath}/index${probeExt}`;
      if (fileEntityByPath.has(probe)) return probe;
    }
    return null;
  };

  const resolveTsSpecifier = (fromPath: string, specifier: string): ModuleTargetResolution => {
    if (specifier.startsWith('./') || specifier.startsWith('../') || specifier.startsWith('/')) {
      const candidate = normalizeRelativePath(directoryOf(fromPath), specifier);
      if (!candidate) return { state: 'UNRESOLVED' };
      const hit = probeCandidateFile(candidate);
      if (hit) return { state: 'RESOLVED', targetPath: hit };
      if (allSnapshotFiles?.has(candidate)) {
        return { state: 'UNRESOLVED', note: 'non_parsed_repository_file' };
      }
      return { state: 'UNRESOLVED' };
    }

    if (specifier.startsWith('#')) {
      const pkg = packageJsons.find((item) => fromPath === item.dir || fromPath.startsWith(item.dir ? `${item.dir}/` : ''));
      if (pkg && isRecord(pkg.imports) && specifier in pkg.imports) {
        const targetStr = extractExportTargetString(pkg.imports[specifier]);
        if (targetStr) {
          const candidate = normalizeRelativePath(pkg.dir, targetStr);
          const hit = candidate ? probeCandidateFile(candidate) : null;
          if (hit) return { state: 'RESOLVED', targetPath: hit };
        }
      }
      return { state: 'UNRESOLVED' };
    }

    const nearestConfig = tsConfigs.find((cfg) =>
      cfg.dir === '' || fromPath.startsWith(`${cfg.dir}/`),
    );
    if (nearestConfig) {
      for (const mapping of nearestConfig.paths) {
        const match = matchTsPathPattern(specifier, mapping.pattern);
        if (!match.matched) continue;
        const hits = new Set<string>();
        const base = nearestConfig.baseUrl ?? nearestConfig.dir;
        for (const targetPattern of mapping.targets) {
          const replaced = targetPattern.replaceAll('*', match.wildcard);
          const candidate = normalizeRelativePath(base, replaced);
          if (!candidate) continue;
          const hit = probeCandidateFile(candidate);
          if (hit) hits.add(hit);
        }
        if (hits.size === 1) {
          const [only] = hits;
          return only ? { state: 'RESOLVED', targetPath: only } : { state: 'UNRESOLVED' };
        }
        if (hits.size > 1) return { state: 'AMBIGUOUS', targetPaths: [...hits].sort() };
        return { state: 'UNRESOLVED' };
      }

      if (nearestConfig.baseUrl !== undefined) {
        const candidate = normalizeRelativePath(nearestConfig.baseUrl, specifier);
        const hit = candidate ? probeCandidateFile(candidate) : null;
        if (hit) return { state: 'RESOLVED', targetPath: hit };
      }
    }

    const parts = specifier.split('/');
    const pkgName = specifier.startsWith('@') && parts.length >= 2
      ? `${parts[0]}/${parts[1]}`
      : (parts[0] ?? '');
    const workspacePkg = packageByName.get(pkgName);
    if (workspacePkg) {
      const subpath = specifier.length > pkgName.length
        ? specifier.slice(pkgName.length + 1)
        : '.';
      const hits = new Set<string>();
      for (const relTarget of resolvePackageSubpath(workspacePkg, subpath)) {
        const candidate = normalizeRelativePath(workspacePkg.dir, relTarget);
        const hit = candidate ? probeCandidateFile(candidate) : null;
        if (hit) hits.add(hit);
      }
      if (hits.size === 1) {
        const [only] = hits;
        return only ? { state: 'RESOLVED', targetPath: only } : { state: 'UNRESOLVED' };
      }
      if (hits.size > 1) return { state: 'AMBIGUOUS', targetPaths: [...hits].sort() };
      return { state: 'UNRESOLVED' };
    }

    return { state: 'EXTERNAL' };
  };

  const resolveImportSpecifier = (
    fromPath: string,
    specifier: string,
    language: CodeLanguage,
  ): ModuleTargetResolution => {
    if (language === 'typescript' || language === 'javascript') {
      return resolveTsSpecifier(fromPath, specifier);
    }

    if (language === 'python') {
      if (specifier.startsWith('.')) {
        const dotMatch = /^(\.+)(.*)$/.exec(specifier);
        const dots = dotMatch?.[1]?.length ?? 1;
        let dir = directoryOf(fromPath);
        for (let up = 1; up < dots; up += 1) {
          if (!dir) return { state: 'UNRESOLVED' };
          dir = directoryOf(dir);
        }
        const modulePart = (dotMatch?.[2] ?? '').replaceAll('.', '/');
        const base = modulePart ? (dir ? `${dir}/${modulePart}` : modulePart) : dir;
        for (const candidate of [`${base}.py`, `${base}.pyi`, `${base}/__init__.py`]) {
          if (fileEntityByPath.has(candidate)) return { state: 'RESOLVED', targetPath: candidate };
        }
        return { state: 'UNRESOLVED' };
      }
      const modPath = specifier.replaceAll('.', '/');
      const hits = new Set<string>();
      for (const candidate of [`${modPath}.py`, `${modPath}/__init__.py`, `src/${modPath}.py`, `src/${modPath}/__init__.py`]) {
        if (fileEntityByPath.has(candidate)) hits.add(candidate);
      }
      if (hits.size === 1) {
        const [only] = hits;
        return only ? { state: 'RESOLVED', targetPath: only } : { state: 'EXTERNAL' };
      }
      if (hits.size > 1) return { state: 'AMBIGUOUS', targetPaths: [...hits].sort() };
      return { state: 'EXTERNAL' };
    }

    if (language === 'go') {
      const matchedModule = goModules.find((mod) => specifier === mod || specifier.startsWith(`${mod}/`));
      if (matchedModule) {
        const relDir = specifier === matchedModule ? '' : specifier.slice(matchedModule.length + 1);
        const filesInDir = [...fileEntityByPath.keys()]
          .filter((filePath) => filePath.endsWith('.go') && directoryOf(filePath) === relDir)
          .sort();
        if (filesInDir.length === 1) {
          const only = filesInDir[0];
          return only ? { state: 'RESOLVED', targetPath: only } : { state: 'UNRESOLVED' };
        }
        if (filesInDir.length > 1) return { state: 'AMBIGUOUS', targetPaths: filesInDir };
        return { state: 'UNRESOLVED' };
      }
      return { state: 'EXTERNAL' };
    }

    if (language === 'c' || language === 'cpp') {
      if (specifier.startsWith('<')) return { state: 'EXTERNAL' };
      const rel = normalizeRelativePath(directoryOf(fromPath), specifier);
      if (rel && fileEntityByPath.has(rel)) return { state: 'RESOLVED', targetPath: rel };
      const includeRel = normalizeRelativePath('include', specifier);
      if (includeRel && fileEntityByPath.has(includeRel)) return { state: 'RESOLVED', targetPath: includeRel };
      return { state: 'UNRESOLVED' };
    }

    if (language === 'rust') {
      if (specifier.startsWith('crate::')) {
        const clean = specifier.slice('crate::'.length).split('::');
        const rel = clean.join('/');
        for (const candidate of [`src/${rel}.rs`, `src/${rel}/mod.rs`]) {
          if (fileEntityByPath.has(candidate)) return { state: 'RESOLVED', targetPath: candidate };
        }
        if (clean.length > 1) {
          const parentRel = clean.slice(0, -1).join('/');
          for (const candidate of [`src/${parentRel}.rs`, `src/${parentRel}/mod.rs`]) {
            if (fileEntityByPath.has(candidate)) return { state: 'RESOLVED', targetPath: candidate };
          }
        }
        return { state: 'UNRESOLVED' };
      }
      if (specifier.startsWith('self::') || specifier.startsWith('super::')) {
        let dir = directoryOf(fromPath);
        const segments = specifier.split('::');
        let index = 0;
        while (index < segments.length) {
          if (segments[index] === 'self') {
            index += 1;
          } else if (segments[index] === 'super') {
            if (!dir) return { state: 'UNRESOLVED' };
            dir = directoryOf(dir);
            index += 1;
          } else {
            break;
          }
        }
        const rest = segments.slice(index);
        if (rest.length > 0) {
          const rel = rest.join('/');
          const base = dir ? `${dir}/${rel}` : rel;
          for (const candidate of [`${base}.rs`, `${base}/mod.rs`]) {
            if (fileEntityByPath.has(candidate)) return { state: 'RESOLVED', targetPath: candidate };
          }
        }
        return { state: 'UNRESOLVED' };
      }
      return { state: 'EXTERNAL' };
    }

    if (language === 'java') {
      const className = specifier.split('.').at(-1);
      const pathSuffix = `${specifier.replaceAll('.', '/')}.java`;
      const candidates = className ? (javaClassesByQualifiedSuffix.get(className) ?? []) : [];
      const matchingFiles = [...new Set(
        candidates.filter((entity) => entity.path.endsWith(pathSuffix)).map((entity) => entity.path),
      )].sort();
      if (matchingFiles.length === 1 && matchingFiles[0]) {
        return { state: 'RESOLVED', targetPath: matchingFiles[0] };
      }
      if (matchingFiles.length > 1) return { state: 'AMBIGUOUS', targetPaths: matchingFiles };
      return { state: 'EXTERNAL' };
    }

    if (language === 'csharp') {
      const matches = csharpNamespacesByName.get(specifier) ?? [];
      const matchingFiles = [...new Set(matches.map((entity) => entity.path))].sort();
      if (matchingFiles.length === 1 && matchingFiles[0]) {
        return { state: 'RESOLVED', targetPath: matchingFiles[0] };
      }
      if (matchingFiles.length > 1) return { state: 'AMBIGUOUS', targetPaths: matchingFiles };
      return { state: 'EXTERNAL' };
    }

    return { state: 'EXTERNAL' };
  };

  const resolveExportedTargets = (
    filePath: string,
    symbolName: string,
    visited: Set<string>,
  ): EntityFact[] => {
    const visitKey = `${filePath}\0${symbolName}`;
    if (visited.has(visitKey)) return [];
    visited.add(visitKey);

    const facts = factsByPath.get(filePath);
    if (!facts) return [];

    const results: EntityFact[] = [];
    for (const exp of facts.exports) {
      if (exp.exportName === symbolName) {
        if (exp.targetIdentityKey) {
          const entity = entitiesByKey.get(exp.targetIdentityKey);
          if (entity) results.push(entity);
        } else if (exp.moduleSpecifier) {
          const targetModule = resolveImportSpecifier(filePath, exp.moduleSpecifier, facts.language);
          if (targetModule.state === 'RESOLVED') {
            results.push(...resolveExportedTargets(
              targetModule.targetPath,
              exp.importedName ?? symbolName,
              visited,
            ));
          }
        }
      } else if (exp.exportName === '*' && exp.moduleSpecifier) {
        const targetModule = resolveImportSpecifier(filePath, exp.moduleSpecifier, facts.language);
        if (targetModule.state === 'RESOLVED') {
          results.push(...resolveExportedTargets(targetModule.targetPath, symbolName, visited));
        }
      }
    }

    if (results.length === 0) {
      const fallback = (entitiesByPath.get(filePath) ?? []).filter((entity) =>
        entity.entityType !== 'FILE' &&
        entity.entityType !== 'ENVIRONMENT_VARIABLE' &&
        entity.name === symbolName &&
        entity.visibility !== 'private',
      );
      results.push(...fallback);
    }

    const deduped = new Map<string, EntityFact>();
    for (const entity of results) deduped.set(entity.identityKey, entity);
    return [...deduped.values()];
  };

  const relationshipsByKey = new Map<string, RelationshipFact>();
  const pushRelationship = (relationship: RelationshipFact) => {
    if (!entitiesByKey.has(relationship.sourceIdentityKey)) return;
    if (relationship.resolutionState === 'RESOLVED') {
      if (!relationship.targetIdentityKey || !entitiesByKey.has(relationship.targetIdentityKey)) {
        const downgraded: RelationshipFact = {
          ...relationship,
          resolutionState: 'UNRESOLVED',
          unresolvedReference: relationship.unresolvedReference ?? relationship.targetIdentityKey ?? 'missing_target',
        };
        delete downgraded.targetIdentityKey;
        downgraded.identityKey = relationshipIdentityKey(
          downgraded.relationshipType,
          downgraded.sourceIdentityKey,
          undefined,
          downgraded.unresolvedReference,
          downgraded.evidenceFilePath,
          downgraded.evidenceStartLine,
          downgraded.extractorName,
        );
        relationshipsByKey.set(downgraded.identityKey, downgraded);
        return;
      }
    }
    relationshipsByKey.set(relationship.identityKey, relationship);
  };

  const makeResolvedOrUnresolved = (params: {
    sourceIdentityKey: string;
    relationshipType: string;
    targetIdentityKey?: string;
    resolutionState: ResolutionState;
    unresolvedReference?: string;
    evidenceFilePath: string;
    evidenceStartLine?: number;
    extractorName?: string;
    metadata?: RelationshipFact['metadata'];
  }): RelationshipFact => {
    const extractorName = params.extractorName ?? RESOLVER_NAME;
    const targetIdentityKey = params.resolutionState === 'RESOLVED' ? params.targetIdentityKey : undefined;
    const unresolvedReference = params.resolutionState === 'RESOLVED' ? undefined : params.unresolvedReference;
    return {
      identityKey: relationshipIdentityKey(
        params.relationshipType,
        params.sourceIdentityKey,
        targetIdentityKey,
        unresolvedReference,
        params.evidenceFilePath,
        params.evidenceStartLine,
        extractorName,
      ),
      sourceIdentityKey: params.sourceIdentityKey,
      ...(targetIdentityKey ? { targetIdentityKey } : {}),
      relationshipType: params.relationshipType,
      resolutionState: params.resolutionState,
      ...(unresolvedReference ? { unresolvedReference } : {}),
      evidenceFilePath: params.evidenceFilePath,
      ...(params.evidenceStartLine === undefined ? {} : {
        evidenceStartLine: params.evidenceStartLine,
        evidenceEndLine: params.evidenceStartLine,
      }),
      extractorName,
      extractorVersion: RESOLVER_VERSION,
      ...(params.metadata ? { metadata: params.metadata } : {}),
    };
  };

  for (const facts of parsedFiles) {
    for (const rel of facts.relationships) {
      if (rel.relationshipType === 'RELATES_TO_MODEL' && rel.resolutionState === 'UNRESOLVED' && rel.unresolvedReference) {
        const matches = prismaModelsByName.get(rel.unresolvedReference) ?? [];
        if (matches.length === 1 && matches[0]) {
          pushRelationship(makeResolvedOrUnresolved({
            sourceIdentityKey: rel.sourceIdentityKey,
            relationshipType: rel.relationshipType,
            targetIdentityKey: matches[0].identityKey,
            resolutionState: 'RESOLVED',
            evidenceFilePath: rel.evidenceFilePath,
            evidenceStartLine: rel.evidenceStartLine,
            extractorName: rel.extractorName,
            metadata: rel.metadata,
          }));
          continue;
        }
        if (matches.length > 1) {
          pushRelationship(makeResolvedOrUnresolved({
            sourceIdentityKey: rel.sourceIdentityKey,
            relationshipType: rel.relationshipType,
            resolutionState: 'AMBIGUOUS',
            unresolvedReference: rel.unresolvedReference,
            evidenceFilePath: rel.evidenceFilePath,
            evidenceStartLine: rel.evidenceStartLine,
            extractorName: rel.extractorName,
            metadata: rel.metadata,
          }));
          continue;
        }
      }

      if (rel.relationshipType === 'REFERENCES_DATABASE_MODEL' && rel.resolutionState === 'UNRESOLVED' && rel.unresolvedReference) {
        const matches = sqlTablesByLowerName.get(rel.unresolvedReference.toLowerCase()) ?? [];
        if (matches.length === 1 && matches[0]) {
          pushRelationship(makeResolvedOrUnresolved({
            sourceIdentityKey: rel.sourceIdentityKey,
            relationshipType: rel.relationshipType,
            targetIdentityKey: matches[0].identityKey,
            resolutionState: 'RESOLVED',
            evidenceFilePath: rel.evidenceFilePath,
            evidenceStartLine: rel.evidenceStartLine,
            extractorName: rel.extractorName,
            metadata: rel.metadata,
          }));
          continue;
        }
        if (matches.length > 1) {
          pushRelationship(makeResolvedOrUnresolved({
            sourceIdentityKey: rel.sourceIdentityKey,
            relationshipType: rel.relationshipType,
            resolutionState: 'AMBIGUOUS',
            unresolvedReference: rel.unresolvedReference,
            evidenceFilePath: rel.evidenceFilePath,
            evidenceStartLine: rel.evidenceStartLine,
            extractorName: rel.extractorName,
            metadata: rel.metadata,
          }));
          continue;
        }
      }

      pushRelationship(rel);
    }

    for (const imp of facts.imports) {
      const resolution = resolveImportSpecifier(facts.path, imp.specifier, imp.language);
      if (resolution.state === 'RESOLVED') {
        const targetFile = fileEntityByPath.get(resolution.targetPath);
        if (targetFile) {
          pushRelationship(makeResolvedOrUnresolved({
            sourceIdentityKey: imp.sourceIdentityKey,
            relationshipType: imp.relationshipType,
            targetIdentityKey: targetFile.identityKey,
            resolutionState: 'RESOLVED',
            evidenceFilePath: facts.path,
            evidenceStartLine: imp.startLine,
            metadata: imp.importedNames.length > 0 ? { importedNames: imp.importedNames } : undefined,
          }));
          continue;
        }
      }
      pushRelationship(makeResolvedOrUnresolved({
        sourceIdentityKey: imp.sourceIdentityKey,
        relationshipType: imp.relationshipType,
        resolutionState: resolution.state === 'AMBIGUOUS' ? 'AMBIGUOUS' : resolution.state === 'EXTERNAL' ? 'EXTERNAL' : 'UNRESOLVED',
        unresolvedReference: imp.specifier,
        evidenceFilePath: facts.path,
        evidenceStartLine: imp.startLine,
        metadata: {
          ...(imp.importedNames.length > 0 ? { importedNames: imp.importedNames } : {}),
          ...(resolution.state === 'AMBIGUOUS' ? { candidatePaths: resolution.targetPaths.slice(0, 10) } : {}),
          ...(resolution.state === 'UNRESOLVED' && resolution.note ? { note: resolution.note } : {}),
        },
      }));
    }

    const resolveSymbolReference = (params: {
      sourceIdentityKey: string;
      relationshipType: string;
      targetName: string;
      targetIdentityKey?: string;
      targetPath?: string;
      moduleSpecifier?: string;
      importedName?: string;
      startLine: number;
      language: CodeLanguage;
      allowedTypes?: ReadonlySet<string>;
    }) => {
      const isValidCurrentTarget = Boolean(
        params.targetIdentityKey &&
        entitiesByKey.has(params.targetIdentityKey) &&
        (!params.targetPath || fileEntityByPath.has(params.targetPath)),
      );
      if (isValidCurrentTarget && params.targetIdentityKey) {
        const targetEntity = entitiesByKey.get(params.targetIdentityKey);
        if (targetEntity && (!params.targetPath || targetEntity.path === params.targetPath)) {
          pushRelationship(makeResolvedOrUnresolved({
            sourceIdentityKey: params.sourceIdentityKey,
            relationshipType: params.relationshipType,
            targetIdentityKey: targetEntity.identityKey,
            resolutionState: 'RESOLVED',
            evidenceFilePath: facts.path,
            evidenceStartLine: params.startLine,
          }));
          return;
        }
      }

      if (params.moduleSpecifier) {
        const modResolution = resolveImportSpecifier(facts.path, params.moduleSpecifier, params.language);
        const symbolLookup = params.importedName === '*' || !params.importedName
          ? params.targetName
          : params.importedName;
        if (modResolution.state === 'EXTERNAL') {
          pushRelationship(makeResolvedOrUnresolved({
            sourceIdentityKey: params.sourceIdentityKey,
            relationshipType: params.relationshipType,
            resolutionState: 'EXTERNAL',
            unresolvedReference: `${params.moduleSpecifier}#${symbolLookup}`,
            evidenceFilePath: facts.path,
            evidenceStartLine: params.startLine,
          }));
          return;
        }
        if (modResolution.state === 'AMBIGUOUS') {
          pushRelationship(makeResolvedOrUnresolved({
            sourceIdentityKey: params.sourceIdentityKey,
            relationshipType: params.relationshipType,
            resolutionState: 'AMBIGUOUS',
            unresolvedReference: `${params.moduleSpecifier}#${symbolLookup}`,
            evidenceFilePath: facts.path,
            evidenceStartLine: params.startLine,
            metadata: { candidatePaths: modResolution.targetPaths.slice(0, 10) },
          }));
          return;
        }
        if (modResolution.state === 'RESOLVED') {
          const targets = resolveExportedTargets(modResolution.targetPath, symbolLookup, new Set());
          const filtered = params.allowedTypes
            ? targets.filter((entity) => params.allowedTypes?.has(entity.entityType))
            : targets;
          if (filtered.length === 1 && filtered[0]) {
            pushRelationship(makeResolvedOrUnresolved({
              sourceIdentityKey: params.sourceIdentityKey,
              relationshipType: params.relationshipType,
              targetIdentityKey: filtered[0].identityKey,
              resolutionState: 'RESOLVED',
              evidenceFilePath: facts.path,
              evidenceStartLine: params.startLine,
            }));
            return;
          }
          if (filtered.length > 1) {
            pushRelationship(makeResolvedOrUnresolved({
              sourceIdentityKey: params.sourceIdentityKey,
              relationshipType: params.relationshipType,
              resolutionState: 'AMBIGUOUS',
              unresolvedReference: `${params.moduleSpecifier}#${symbolLookup}`,
              evidenceFilePath: facts.path,
              evidenceStartLine: params.startLine,
            }));
            return;
          }
        }
        pushRelationship(makeResolvedOrUnresolved({
          sourceIdentityKey: params.sourceIdentityKey,
          relationshipType: params.relationshipType,
          resolutionState: 'UNRESOLVED',
          unresolvedReference: `${params.moduleSpecifier}#${symbolLookup}`,
          evidenceFilePath: facts.path,
          evidenceStartLine: params.startLine,
        }));
        return;
      }

      const localMatches = (entitiesByPath.get(facts.path) ?? []).filter((entity) =>
        entity.name === params.targetName &&
        entity.entityType !== 'FILE' &&
        entity.entityType !== 'ENVIRONMENT_VARIABLE' &&
        (!params.allowedTypes || params.allowedTypes.has(entity.entityType)),
      );
      if (localMatches.length === 1 && localMatches[0]) {
        pushRelationship(makeResolvedOrUnresolved({
          sourceIdentityKey: params.sourceIdentityKey,
          relationshipType: params.relationshipType,
          targetIdentityKey: localMatches[0].identityKey,
          resolutionState: 'RESOLVED',
          evidenceFilePath: facts.path,
          evidenceStartLine: params.startLine,
        }));
      } else if (localMatches.length > 1) {
        pushRelationship(makeResolvedOrUnresolved({
          sourceIdentityKey: params.sourceIdentityKey,
          relationshipType: params.relationshipType,
          resolutionState: 'AMBIGUOUS',
          unresolvedReference: params.targetName,
          evidenceFilePath: facts.path,
          evidenceStartLine: params.startLine,
        }));
      } else {
        pushRelationship(makeResolvedOrUnresolved({
          sourceIdentityKey: params.sourceIdentityKey,
          relationshipType: params.relationshipType,
          resolutionState: 'UNRESOLVED',
          unresolvedReference: params.targetName,
          evidenceFilePath: facts.path,
          evidenceStartLine: params.startLine,
        }));
      }
    };

    for (const heritage of facts.heritage) {
      resolveSymbolReference({
        sourceIdentityKey: heritage.sourceIdentityKey,
        relationshipType: heritage.relationshipType,
        targetName: heritage.targetName,
        targetIdentityKey: heritage.targetIdentityKey,
        targetPath: heritage.targetPath,
        moduleSpecifier: heritage.moduleSpecifier,
        importedName: heritage.importedName,
        startLine: heritage.startLine,
        language: heritage.language,
        allowedTypes: new Set(['CLASS', 'INTERFACE', 'STRUCT', 'TRAIT']),
      });
    }

    for (const call of facts.calls) {
      resolveSymbolReference({
        sourceIdentityKey: call.sourceIdentityKey,
        relationshipType: 'CALLS',
        targetName: call.targetName,
        targetIdentityKey: call.targetIdentityKey,
        targetPath: call.targetPath,
        moduleSpecifier: call.moduleSpecifier,
        importedName: call.importedName,
        startLine: call.startLine,
        language: call.language,
      });
    }

    for (const envRef of facts.environmentReferences) {
      const envKey = entityIdentityKey('ENVIRONMENT_VARIABLE', facts.path, envRef.name, undefined);
      const sourceKey = entitiesByKey.has(envRef.sourceIdentityKey)
        ? envRef.sourceIdentityKey
        : facts.fileEntity.identityKey;
      pushRelationship(makeResolvedOrUnresolved({
        sourceIdentityKey: sourceKey,
        relationshipType: 'USES_ENV',
        targetIdentityKey: envKey,
        resolutionState: 'RESOLVED',
        evidenceFilePath: facts.path,
        evidenceStartLine: envRef.startLine,
      }));
    }
  }

  return {
    entities: [...entitiesByKey.values()],
    relationships: [...relationshipsByKey.values()],
  };
}
