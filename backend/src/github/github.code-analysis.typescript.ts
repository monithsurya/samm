import ts from 'typescript';
import { entityIdentityKey, isSafeRepositoryPath } from './github.code-analysis.identity.js';
import { extractFrameworkRoutes } from './github.code-analysis.frameworks.js';
import type {
  CallFact,
  CodeLanguage,
  EntityFact,
  ExportFact,
  FileParseFacts,
  HeritageFact,
  ImportFact,
  ParseDiagnostic,
  ParseSourceInput,
} from './github.code-analysis.types.js';

const EXTRACTOR_NAME = 'typescript-compiler-api';
export const TYPESCRIPT_PARSER_VERSION = `typescript-${ts.version}`;
export const MAX_TS_PROGRAM_FILES = 1_500;
export const MAX_TS_PROGRAM_BYTES = 24 * 1024 * 1024;
const REPOSITORY_ROOT = '/repository';
const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']);

interface ImportBinding {
  specifier: string;
  importedName: string;
}

export interface TypeScriptProjectAnalysis {
  factsByPath: Map<string, FileParseFacts>;
  reducedSemanticCoverage: boolean;
}

function virtualPath(path: string): string {
  return `${REPOSITORY_ROOT}/${path}`;
}

function repositoryPath(path: string): string | null {
  const normalized = path.replaceAll('\\', '/');
  const prefix = `${REPOSITORY_ROOT}/`;
  return normalized.startsWith(prefix) ? normalized.slice(prefix.length) : null;
}

function extension(path: string): string {
  const dot = path.lastIndexOf('.');
  return dot < 0 ? '' : path.slice(dot).toLowerCase();
}

function languageForTsPath(path: string): CodeLanguage {
  return ['.js', '.jsx', '.mjs', '.cjs'].includes(extension(path)) ? 'javascript' : 'typescript';
}

function scriptKind(path: string): ts.ScriptKind {
  const suffix = extension(path);
  if (suffix === '.tsx') return ts.ScriptKind.TSX;
  if (suffix === '.jsx') return ts.ScriptKind.JSX;
  if (suffix === '.js' || suffix === '.mjs' || suffix === '.cjs') return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

function lineOf(sourceFile: ts.SourceFile, position: number): number {
  return sourceFile.getLineAndCharacterOfPosition(position).line + 1;
}

function sourceSpan(sourceFile: ts.SourceFile, node: ts.Node): { startLine: number; endLine: number } {
  return {
    startLine: lineOf(sourceFile, node.getStart(sourceFile, false)),
    endLine: lineOf(sourceFile, Math.max(node.getEnd() - 1, node.getStart(sourceFile, false))),
  };
}

function nodeName(node: ts.Node | undefined): string | null {
  if (!node) return null;
  if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) return node.text;
  if (ts.isStringLiteral(node) || ts.isNumericLiteral(node)) return node.text;
  if (ts.isComputedPropertyName(node)) {
    return ts.isStringLiteral(node.expression) || ts.isNumericLiteral(node.expression)
      ? node.expression.text
      : null;
  }
  return null;
}

function modifiers(node: ts.Node): readonly ts.Modifier[] {
  return ts.canHaveModifiers(node) ? ts.getModifiers(node) ?? [] : [];
}

function hasModifier(node: ts.Node, kind: ts.SyntaxKind): boolean {
  return modifiers(node).some((modifier) => modifier.kind === kind);
}

function literalModuleSpecifier(node: ts.Expression | undefined): string | null {
  if (!node) return null;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  return null;
}

function symbolType(node: ts.Node): { entityType: string; callable: boolean; name: string | null } | null {
  if (ts.isFunctionDeclaration(node)) return { entityType: 'FUNCTION', callable: true, name: nodeName(node.name) };
  if (ts.isMethodDeclaration(node)) return { entityType: 'METHOD', callable: true, name: nodeName(node.name) };
  if (ts.isConstructorDeclaration(node)) return { entityType: 'CONSTRUCTOR', callable: true, name: 'constructor' };
  if (ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node)) {
    return { entityType: 'METHOD', callable: true, name: nodeName(node.name) };
  }
  if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) {
    return { entityType: 'CLASS', callable: false, name: nodeName(node.name) };
  }
  if (ts.isInterfaceDeclaration(node)) return { entityType: 'INTERFACE', callable: false, name: nodeName(node.name) };
  if (ts.isEnumDeclaration(node)) return { entityType: 'ENUM', callable: false, name: nodeName(node.name) };
  if (ts.isTypeAliasDeclaration(node)) return { entityType: 'TYPE_ALIAS', callable: false, name: nodeName(node.name) };
  if (ts.isModuleDeclaration(node)) return { entityType: 'NAMESPACE', callable: false, name: nodeName(node.name) };
  if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
    const isFn = Boolean(
      node.initializer && (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer)),
    );
    return { entityType: isFn ? 'FUNCTION' : 'VARIABLE', callable: isFn, name: node.name.text };
  }
  return null;
}

function variableVisibility(node: ts.VariableDeclaration): string {
  const declarationList = node.parent;
  if (!ts.isVariableDeclarationList(declarationList)) return 'internal';
  const statement = declarationList.parent;
  if (ts.isVariableStatement(statement) && hasModifier(statement, ts.SyntaxKind.ExportKeyword)) {
    return 'exported';
  }
  if ((declarationList.flags & ts.NodeFlags.Const) !== 0) return 'constant';
  if ((declarationList.flags & ts.NodeFlags.Let) !== 0) return 'block';
  return 'function';
}

function declarationVisibility(node: ts.Node): string {
  if (ts.isVariableDeclaration(node)) return variableVisibility(node);
  if (hasModifier(node, ts.SyntaxKind.DefaultKeyword)) return 'default';
  if (hasModifier(node, ts.SyntaxKind.ExportKeyword)) return 'exported';
  if (hasModifier(node, ts.SyntaxKind.PrivateKeyword)) return 'private';
  if (hasModifier(node, ts.SyntaxKind.ProtectedKeyword)) return 'protected';
  if (hasModifier(node, ts.SyntaxKind.PublicKeyword)) return 'public';
  return 'internal';
}

function isContainer(type: string): boolean {
  return ['CLASS', 'INTERFACE', 'NAMESPACE', 'FUNCTION', 'METHOD', 'CONSTRUCTOR'].includes(type);
}

function collectImportsAndExports(
  sourceFile: ts.SourceFile,
  language: CodeLanguage,
): { facts: ImportFact[]; exports: ExportFact[]; bindings: Map<string, ImportBinding> } {
  const facts: ImportFact[] = [];
  const exports: ExportFact[] = [];
  const bindings = new Map<string, ImportBinding>();
  const sourcePath = repositoryPath(sourceFile.fileName) ?? sourceFile.fileName;
  const fileKey = entityIdentityKey('FILE', sourcePath, sourcePath, undefined);
  const addImport = (
    specifier: string,
    startLine: number,
    relationshipType: ImportFact['relationshipType'],
    importedNames: string[],
  ) => facts.push({
    sourceIdentityKey: fileKey,
    specifier,
    importedNames,
    startLine,
    relationshipType,
    language,
  });

  for (const statement of sourceFile.statements) {
    const startLine = lineOf(sourceFile, statement.getStart(sourceFile, false));
    if (ts.isImportDeclaration(statement)) {
      const specifier = literalModuleSpecifier(statement.moduleSpecifier);
      if (specifier === null) continue;
      const importedNames: string[] = [];
      const clause = statement.importClause;
      if (clause?.name) {
        importedNames.push('default');
        bindings.set(clause.name.text, { specifier, importedName: 'default' });
      }
      if (clause?.namedBindings && ts.isNamespaceImport(clause.namedBindings)) {
        importedNames.push('*');
        bindings.set(clause.namedBindings.name.text, { specifier, importedName: '*' });
      } else if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings)) {
        for (const element of clause.namedBindings.elements) {
          const importedName = element.propertyName?.text ?? element.name.text;
          importedNames.push(importedName);
          bindings.set(element.name.text, { specifier, importedName });
        }
      }
      addImport(specifier, startLine, 'IMPORTS_FILE', importedNames);
    } else if (ts.isExportDeclaration(statement)) {
      const specifier = literalModuleSpecifier(statement.moduleSpecifier);
      if (specifier !== null) {
        const importedNames = statement.exportClause && ts.isNamedExports(statement.exportClause)
          ? statement.exportClause.elements.map((element) => element.propertyName?.text ?? element.name.text)
          : ['*'];
        addImport(specifier, startLine, 'RE_EXPORTS_FILE', importedNames);
        if (statement.exportClause && ts.isNamedExports(statement.exportClause)) {
          for (const element of statement.exportClause.elements) {
            exports.push({
              exportName: element.name.text,
              moduleSpecifier: specifier,
              importedName: element.propertyName?.text ?? element.name.text,
              startLine,
            });
          }
        } else if (statement.exportClause && ts.isNamespaceExport(statement.exportClause)) {
          exports.push({
            exportName: statement.exportClause.name.text,
            moduleSpecifier: specifier,
            importedName: '*',
            startLine,
          });
        } else {
          exports.push({
            exportName: '*',
            moduleSpecifier: specifier,
            importedName: '*',
            startLine,
          });
        }
      } else if (statement.exportClause && ts.isNamedExports(statement.exportClause)) {
        for (const element of statement.exportClause.elements) {
          exports.push({
            exportName: element.name.text,
            localName: element.propertyName?.text ?? element.name.text,
            startLine,
          });
        }
      }
    } else if (ts.isExportAssignment(statement) && !statement.isExportEquals) {
      if (ts.isIdentifier(statement.expression)) {
        exports.push({
          exportName: 'default',
          localName: statement.expression.text,
          startLine,
        });
      }
    } else if (ts.isImportEqualsDeclaration(statement) && ts.isExternalModuleReference(statement.moduleReference)) {
      const specifier = literalModuleSpecifier(statement.moduleReference.expression);
      if (specifier !== null) {
        bindings.set(statement.name.text, { specifier, importedName: '*' });
        addImport(specifier, startLine, 'IMPORTS_FILE', ['*']);
      }
    } else if (
      ts.isVariableStatement(statement) &&
      !hasModifier(statement, ts.SyntaxKind.ExportKeyword)
    ) {
      for (const declaration of statement.declarationList.declarations) {
        if (!declaration.initializer || !ts.isCallExpression(declaration.initializer)) continue;
        const call = declaration.initializer;
        if (!ts.isIdentifier(call.expression) || call.expression.text !== 'require' || call.arguments.length === 0) {
          continue;
        }
        const specifier = literalModuleSpecifier(call.arguments[0]);
        if (specifier === null) continue;
        if (ts.isIdentifier(declaration.name)) {
          bindings.set(declaration.name.text, { specifier, importedName: '*' });
        } else if (ts.isObjectBindingPattern(declaration.name)) {
          for (const element of declaration.name.elements) {
            if (!ts.isIdentifier(element.name)) continue;
            const importedName = element.propertyName && ts.isIdentifier(element.propertyName)
              ? element.propertyName.text
              : element.name.text;
            bindings.set(element.name.text, { specifier, importedName });
          }
        }
      }
    }
  }

  const visitDynamic = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      const isDynamicImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire = ts.isIdentifier(node.expression) && node.expression.text === 'require';
      if ((isDynamicImport || isRequire) && node.arguments.length > 0) {
        const specifier = literalModuleSpecifier(node.arguments[0]);
        if (specifier !== null) {
          addImport(specifier, lineOf(sourceFile, node.getStart(sourceFile, false)), 'IMPORTS_FILE', ['*']);
        }
      }
    }
    node.forEachChild(visitDynamic);
  };
  visitDynamic(sourceFile);
  return { facts, exports, bindings };
}

function environmentName(node: ts.Node): string | null {
  if (ts.isPropertyAccessExpression(node)) {
    const object = node.expression;
    if (
      ts.isPropertyAccessExpression(object) && ts.isIdentifier(object.expression) &&
      object.expression.text === 'process' && object.name.text === 'env' &&
      /^[A-Za-z_][A-Za-z0-9_]*$/.test(node.name.text)
    ) return node.name.text;
    if (
      ts.isPropertyAccessExpression(object) && ts.isMetaProperty(object.expression) &&
      object.name.text === 'env' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(node.name.text)
    ) return node.name.text;
  }
  if (
    ts.isElementAccessExpression(node) && ts.isPropertyAccessExpression(node.expression) &&
    ts.isIdentifier(node.expression.expression) && node.expression.expression.text === 'process' &&
    node.expression.name.text === 'env'
  ) {
    const key = literalModuleSpecifier(node.argumentExpression);
    return key && /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) ? key : null;
  }
  if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
    const call = node.expression;
    if (
      ts.isIdentifier(call.expression) && call.expression.text === 'process' && call.name.text === 'env' &&
      node.arguments.length === 1
    ) {
      const key = literalModuleSpecifier(node.arguments[0]);
      return key && /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) ? key : null;
    }
  }
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseJsonConfig(path: string, content: string): Record<string, unknown> | null {
  const parsed = ts.parseConfigFileTextToJson(path, content);
  return isRecord(parsed.config) ? parsed.config : null;
}

function resolveTsConfigExtendsPath(fromPath: string, extendsSpec: string): string | null {
  if (!extendsSpec.startsWith('.')) return null;
  const baseDir = fromPath.includes('/') ? fromPath.slice(0, fromPath.lastIndexOf('/')) : '';
  const combined = baseDir ? `${baseDir}/${extendsSpec}` : extendsSpec;
  const parts: string[] = [];
  for (const segment of combined.split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') {
      if (parts.length === 0) return null;
      parts.pop();
    } else {
      parts.push(segment);
    }
  }
  const candidate = parts.join('/');
  return candidate.endsWith('.json') ? candidate : `${candidate}.json`;
}

function loadMergedTsCompilerOptions(sourceFiles: ReadonlyMap<string, string>): Record<string, unknown> {
  const merged: Record<string, unknown> = {};
  const visited = new Set<string>();
  const chain: Array<Record<string, unknown>> = [];
  let currentPath: string | null = 'tsconfig.json';
  while (currentPath && !visited.has(currentPath) && visited.size < 8) {
    visited.add(currentPath);
    const content = sourceFiles.get(currentPath);
    if (!content) break;
    const config = parseJsonConfig(currentPath, content);
    if (!config) break;
    chain.push(config);
    const extendsField = config['extends'];
    currentPath = typeof extendsField === 'string'
      ? resolveTsConfigExtendsPath(currentPath, extendsField)
      : null;
  }
  for (let index = chain.length - 1; index >= 0; index -= 1) {
    const options = chain[index]?.['compilerOptions'];
    if (isRecord(options)) Object.assign(merged, options);
  }
  return merged;
}

function createProgram(sourceFiles: ReadonlyMap<string, string>): ts.Program | null {
  const rootNames = [...sourceFiles.keys()]
    .filter((path) => SOURCE_EXTENSIONS.has(extension(path)))
    .map(virtualPath);
  if (rootNames.length === 0) return null;

  const rawOptions = loadMergedTsCompilerOptions(sourceFiles);
  const converted = ts.convertCompilerOptionsFromJson(rawOptions, REPOSITORY_ROOT);
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.Latest,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    resolvePackageJsonExports: true,
    allowJs: true,
    checkJs: false,
    noEmit: true,
    noLib: true,
    skipLibCheck: true,
    ...converted.options,
    noEmit: true,
    noLib: true,
    allowJs: true,
    checkJs: false,
  };
  const host = ts.createCompilerHost(options, true);
  const available = new Map([...sourceFiles].map(([path, content]) => [virtualPath(path), content]));
  const directories = new Set<string>([REPOSITORY_ROOT]);
  for (const path of available.keys()) {
    let parent = path.slice(0, path.lastIndexOf('/'));
    while (parent.length >= REPOSITORY_ROOT.length) {
      directories.add(parent);
      const next = parent.slice(0, parent.lastIndexOf('/'));
      if (next === parent) break;
      parent = next;
    }
  }
  host.useCaseSensitiveFileNames = () => true;
  host.getCanonicalFileName = (fileName) => fileName;
  host.getCurrentDirectory = () => REPOSITORY_ROOT;
  host.fileExists = (fileName) => available.has(fileName.replaceAll('\\', '/'));
  host.readFile = (fileName) => available.get(fileName.replaceAll('\\', '/'));
  host.directoryExists = (directoryName) => directories.has(directoryName.replaceAll('\\', '/'));
  host.getDirectories = (directoryName) => {
    const parent = directoryName.replaceAll('\\', '/');
    const prefix = `${parent.replace(/\/$/, '')}/`;
    return [...directories]
      .filter((directory) => directory.startsWith(prefix))
      .map((directory) => directory.slice(prefix.length))
      .filter((segment) => segment.length > 0 && !segment.includes('/'));
  };
  host.readDirectory = (rootDir, extensions, excludes, includes) => {
    const root = rootDir.replaceAll('\\', '/').replace(/\/$/, '');
    return [...available.keys()].filter((fileName) => {
      if (!fileName.startsWith(`${root}/`)) return false;
      if (extensions && extensions.length > 0 && !extensions.some((item) => fileName.endsWith(item))) return false;
      if (includes && includes.length > 0 && !includes.some((pattern) => fileName.includes(pattern.replaceAll('*', '')))) return false;
      if (excludes && excludes.some((pattern) => fileName.includes(pattern.replaceAll('*', '')))) return false;
      return true;
    });
  };
  host.realpath = (path) => path.replaceAll('\\', '/');
  host.getSourceFile = (fileName, languageVersionOrOptions) => {
    const content = available.get(fileName.replaceAll('\\', '/'));
    if (content === undefined) return undefined;
    const languageVersion = typeof languageVersionOrOptions === 'object'
      ? languageVersionOrOptions.languageVersion
      : languageVersionOrOptions;
    return ts.createSourceFile(fileName, content, languageVersion ?? ts.ScriptTarget.Latest, true, scriptKind(fileName));
  };
  return ts.createProgram({ rootNames, options, host });
}

function emptyFileFacts(input: ParseSourceInput): FileParseFacts {
  const identityKey = entityIdentityKey('FILE', input.path, input.path, undefined);
  const fileEntity: EntityFact = {
    identityKey,
    entityType: 'FILE',
    name: input.path.slice(input.path.lastIndexOf('/') + 1),
    qualifiedName: input.path,
    path: input.path,
    language: input.language,
    extractorName: EXTRACTOR_NAME,
    extractorVersion: TYPESCRIPT_PARSER_VERSION,
  };
  return {
    version: 1,
    path: input.path,
    language: input.language,
    fileEntity,
    entities: [],
    relationships: [],
    imports: [],
    exports: [],
    heritage: [],
    calls: [],
    environmentReferences: [],
    diagnostics: [],
  };
}

function extractHeritageExpressionName(expression: ts.Expression): { targetName: string; rootIdentifier: string | null } {
  if (ts.isIdentifier(expression)) return { targetName: expression.text, rootIdentifier: expression.text };
  if (ts.isPropertyAccessExpression(expression)) {
    const root = ts.isIdentifier(expression.expression) ? expression.expression.text : null;
    return { targetName: expression.name.text, rootIdentifier: root };
  }
  return { targetName: 'unknown', rootIdentifier: null };
}

function extractSingleFileFacts(
  path: string,
  sourceFile: ts.SourceFile,
  content: string,
  checker: ts.TypeChecker | null,
  declarationKeys: WeakMap<ts.Node, string>,
  diagnosticsSource: readonly ts.Diagnostic[],
  reducedSemanticCoverage: boolean,
): {
  facts: FileParseFacts;
  bindings: Map<string, ImportBinding>;
  callNodes: Map<CallFact, ts.CallExpression | ts.NewExpression>;
  heritageNodes: Map<HeritageFact, ts.ExpressionWithTypeArguments>;
} {
  const language = languageForTsPath(path);
  const facts = emptyFileFacts({ path, language, content });
  if (reducedSemanticCoverage) {
    facts.fileEntity.metadata = { reducedSemanticCoverage: true };
    facts.diagnostics.push({ category: 'extractor_limit' });
  }
  const { facts: imports, exports, bindings } = collectImportsAndExports(sourceFile, language);
  facts.imports.push(...imports);
  facts.exports.push(...exports);
  const localSymbolKeys = new Map<string, string>();
  const callNodes = new Map<CallFact, ts.CallExpression | ts.NewExpression>();
  const heritageNodes = new Map<HeritageFact, ts.ExpressionWithTypeArguments>();

  const visit = (node: ts.Node, scopes: string[], currentCallable: string): void => {
    const descriptor = symbolType(node);
    let nextScopes = scopes;
    let nextCallable = currentCallable;
    if (descriptor?.name) {
      const qualifiedName = [...scopes, descriptor.name].join('.');
      const span = sourceSpan(sourceFile, node);
      const key = entityIdentityKey(descriptor.entityType, path, qualifiedName, span.startLine);
      const visibility = declarationVisibility(node);
      const fact: EntityFact = {
        identityKey: key,
        entityType: descriptor.entityType,
        name: descriptor.name,
        qualifiedName,
        path,
        startLine: span.startLine,
        endLine: span.endLine,
        language,
        visibility,
        extractorName: EXTRACTOR_NAME,
        extractorVersion: TYPESCRIPT_PARSER_VERSION,
      };
      facts.entities.push(fact);
      declarationKeys.set(node, key);
      if (scopes.length === 0) localSymbolKeys.set(descriptor.name, key);
      if (scopes.length === 0 && (visibility === 'exported' || visibility === 'default')) {
        facts.exports.push({
          exportName: visibility === 'default' ? 'default' : descriptor.name,
          localName: descriptor.name,
          targetIdentityKey: key,
          startLine: span.startLine,
        });
      }
      if (isContainer(descriptor.entityType)) nextScopes = [...scopes, descriptor.name];
      if (descriptor.callable) nextCallable = key;

      if ((ts.isClassDeclaration(node) || ts.isClassExpression(node) || ts.isInterfaceDeclaration(node)) && node.heritageClauses) {
        for (const clause of node.heritageClauses) {
          const relationshipType = clause.token === ts.SyntaxKind.ImplementsKeyword ? 'IMPLEMENTS' : 'EXTENDS';
          for (const typeRef of clause.types) {
            const { targetName, rootIdentifier } = extractHeritageExpressionName(typeRef.expression);
            const binding = rootIdentifier ? bindings.get(rootIdentifier) : undefined;
            const localKey = localSymbolKeys.get(targetName);
            const heritageFact: HeritageFact = {
              sourceIdentityKey: key,
              relationshipType,
              targetName,
              ...(localKey ? { targetIdentityKey: localKey, targetPath: path } : {}),
              ...(binding ? { moduleSpecifier: binding.specifier, importedName: binding.importedName } : {}),
              startLine: lineOf(sourceFile, typeRef.getStart(sourceFile, false)),
              language,
            };
            facts.heritage.push(heritageFact);
            heritageNodes.set(heritageFact, typeRef);
          }
        }
      }
    }

    const environmentVariable = environmentName(node);
    if (environmentVariable) {
      facts.environmentReferences.push({
        sourceIdentityKey: nextCallable || facts.fileEntity.identityKey,
        name: environmentVariable,
        startLine: lineOf(sourceFile, node.getStart(sourceFile, false)),
        language,
      });
    }

    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const expression = node.expression;
      const callName = ts.isIdentifier(expression)
        ? expression.text
        : ts.isPropertyAccessExpression(expression)
          ? expression.name.text
          : ts.isElementAccessExpression(expression) && expression.argumentExpression
            ? nodeName(expression.argumentExpression) ?? 'dynamic'
            : 'dynamic';
      const localName = ts.isIdentifier(expression)
        ? expression.text
        : ts.isPropertyAccessExpression(expression) && ts.isIdentifier(expression.expression)
          ? expression.expression.text
          : null;
      const binding = localName ? bindings.get(localName) : undefined;
      let localTarget: string | undefined;
      if (checker) {
        const signature = ts.isCallExpression(node) ? checker.getResolvedSignature(node) : undefined;
        const declaration = signature?.getDeclaration();
        const directSymbol = checker.getSymbolAtLocation(expression);
        const targetDeclaration = declaration ?? directSymbol?.valueDeclaration;
        localTarget = targetDeclaration ? declarationKeys.get(targetDeclaration) : undefined;
      }
      const callFact: CallFact = {
        sourceIdentityKey: nextCallable || facts.fileEntity.identityKey,
        ...(localTarget ? { targetIdentityKey: localTarget } : {}),
        targetName: callName,
        ...(binding ? {
          moduleSpecifier: binding.specifier,
          importedName: binding.importedName,
        } : {}),
        startLine: lineOf(sourceFile, node.getStart(sourceFile, false)),
        language,
      };
      facts.calls.push(callFact);
      callNodes.set(callFact, node);
    }

    node.forEachChild((child) => visit(child, nextScopes, nextCallable));
  };

  visit(sourceFile, [], facts.fileEntity.identityKey);

  for (const exp of facts.exports) {
    if (!exp.targetIdentityKey && exp.localName) {
      const key = localSymbolKeys.get(exp.localName);
      if (key) exp.targetIdentityKey = key;
    }
  }

  const diagnostics: ParseDiagnostic[] = diagnosticsSource
    .filter((diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error)
    .slice(0, 200)
    .map((diagnostic) => ({
      category: 'syntax_error',
      code: diagnostic.code,
      ...(diagnostic.start === undefined
        ? {}
        : { line: lineOf(sourceFile, diagnostic.start) }),
    }));
  facts.diagnostics.push(...diagnostics);
  return { facts, bindings, callNodes, heritageNodes };
}

export class TypeScriptParserAdapter {
  readonly name = EXTRACTOR_NAME;
  readonly version = TYPESCRIPT_PARSER_VERSION;

  parseProjectWithCoverage(sourceFiles: ReadonlyMap<string, string>): TypeScriptProjectAnalysis {
    let tsJsFiles = 0;
    let tsJsBytes = 0;
    for (const [path, content] of sourceFiles) {
      if (SOURCE_EXTENSIONS.has(extension(path))) {
        tsJsFiles += 1;
        tsJsBytes += Buffer.byteLength(content, 'utf8');
      }
    }
    if (tsJsFiles > MAX_TS_PROGRAM_FILES || tsJsBytes > MAX_TS_PROGRAM_BYTES) {
      const output = new Map<string, FileParseFacts>();
      for (const [path, content] of sourceFiles) {
        if (!SOURCE_EXTENSIONS.has(extension(path))) continue;
        output.set(path, this.parseSyntactic(path, content, true));
      }
      return { factsByPath: output, reducedSemanticCoverage: true };
    }

    const program = createProgram(sourceFiles);
    const output = new Map<string, FileParseFacts>();
    if (!program) return { factsByPath: output, reducedSemanticCoverage: false };

    const checker = program.getTypeChecker();
    const files = new Map<string, ts.SourceFile>();
    for (const sourceFile of program.getSourceFiles()) {
      const path = repositoryPath(sourceFile.fileName);
      if (path && sourceFiles.has(path) && SOURCE_EXTENSIONS.has(extension(path))) {
        files.set(path, sourceFile);
      }
    }

    const declarationKeys = new WeakMap<ts.Node, string>();
    const allCallNodes = new Map<string, Map<CallFact, ts.CallExpression | ts.NewExpression>>();
    const allHeritageNodes = new Map<string, Map<HeritageFact, ts.ExpressionWithTypeArguments>>();

    for (const [path, sourceFile] of files) {
      const extracted = extractSingleFileFacts(
        path,
        sourceFile,
        sourceFiles.get(path) ?? '',
        checker,
        declarationKeys,
        program.getSyntacticDiagnostics(sourceFile),
        false,
      );
      output.set(path, extracted.facts);
      allCallNodes.set(path, extracted.callNodes);
      allHeritageNodes.set(path, extracted.heritageNodes);
    }

    for (const [path, facts] of output) {
      const sourceFile = files.get(path);
      if (!sourceFile) continue;
      extractFrameworkRoutes(sourceFile, facts, checker, declarationKeys);

      const callNodes = allCallNodes.get(path);
      if (callNodes) {
        for (const call of facts.calls) {
          const node = callNodes.get(call);
          if (!node) continue;
          const symbol = checker.getSymbolAtLocation(node.expression);
          const aliased = symbol && (symbol.flags & ts.SymbolFlags.Alias) !== 0
            ? checker.getAliasedSymbol(symbol)
            : symbol;
          const target = aliased?.getDeclarations()?.find((declaration) => {
            const targetPath = repositoryPath(declaration.getSourceFile().fileName);
            return targetPath !== null && isSafeRepositoryPath(targetPath);
          });
          if (target) {
            const resolvedKey = declarationKeys.get(target);
            const targetPath = repositoryPath(target.getSourceFile().fileName);
            if (resolvedKey && targetPath) {
              call.targetIdentityKey = resolvedKey;
              call.targetPath = targetPath;
            }
          }
        }
      }

      const heritageNodes = allHeritageNodes.get(path);
      if (heritageNodes) {
        for (const item of facts.heritage) {
          const node = heritageNodes.get(item);
          if (!node) continue;
          const symbol = checker.getSymbolAtLocation(node.expression);
          const aliased = symbol && (symbol.flags & ts.SymbolFlags.Alias) !== 0
            ? checker.getAliasedSymbol(symbol)
            : symbol;
          const target = aliased?.getDeclarations()?.find((declaration) => {
            const targetPath = repositoryPath(declaration.getSourceFile().fileName);
            return targetPath !== null && isSafeRepositoryPath(targetPath);
          });
          if (target) {
            const resolvedKey = declarationKeys.get(target);
            const targetPath = repositoryPath(target.getSourceFile().fileName);
            if (resolvedKey && targetPath) {
              item.targetIdentityKey = resolvedKey;
              item.targetPath = targetPath;
            }
          }
        }
      }
    }

    return { factsByPath: output, reducedSemanticCoverage: false };
  }

  parseProject(sourceFiles: ReadonlyMap<string, string>): Map<string, FileParseFacts> {
    return this.parseProjectWithCoverage(sourceFiles).factsByPath;
  }

  parseSyntactic(path: string, content: string, reducedSemanticCoverage = false): FileParseFacts {
    const fileName = virtualPath(path);
    const options: ts.CompilerOptions = {
      target: ts.ScriptTarget.Latest,
      module: ts.ModuleKind.NodeNext,
      allowJs: true,
      checkJs: false,
      noEmit: true,
      noLib: true,
      noResolve: true,
      skipLibCheck: true,
    };
    const host = ts.createCompilerHost(options, true);
    host.useCaseSensitiveFileNames = () => true;
    host.getCanonicalFileName = (name) => name;
    host.fileExists = (name) => name === fileName;
    host.readFile = (name) => (name === fileName ? content : undefined);
    host.getSourceFile = (name, languageVersionOrOptions) => {
      if (name !== fileName) return undefined;
      const languageVersion = typeof languageVersionOrOptions === 'object'
        ? languageVersionOrOptions.languageVersion
        : languageVersionOrOptions;
      return ts.createSourceFile(name, content, languageVersion ?? ts.ScriptTarget.Latest, true, scriptKind(name));
    };
    const program = ts.createProgram({ rootNames: [fileName], options, host });
    const sourceFile = program.getSourceFile(fileName)
      ?? ts.createSourceFile(fileName, content, ts.ScriptTarget.Latest, true, scriptKind(fileName));
    const declarationKeys = new WeakMap<ts.Node, string>();
    const { facts } = extractSingleFileFacts(
      path,
      sourceFile,
      content,
      null,
      declarationKeys,
      program.getSyntacticDiagnostics(sourceFile),
      reducedSemanticCoverage,
    );
    extractFrameworkRoutes(sourceFile, facts, null, declarationKeys);
    return facts;
  }

  parse(input: ParseSourceInput): FileParseFacts {
    if (input.sourceFiles) {
      return this.parseProject(input.sourceFiles).get(input.path) ?? emptyFileFacts(input);
    }
    return this.parseSyntactic(input.path, input.content, false);
  }
}
