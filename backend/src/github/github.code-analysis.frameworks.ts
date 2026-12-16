import ts from 'typescript';
import { entityIdentityKey, relationshipIdentityKey } from './github.code-analysis.identity.js';
import type { CodeMetadata, FileParseFacts, RelationshipFact } from './github.code-analysis.types.js';

const VERSION = '1';
const EXTRACTOR_NAME = 'framework-route-extractor';
const ROUTE_METHODS = new Map<string, string>([
  ['get', 'GET'],
  ['post', 'POST'],
  ['put', 'PUT'],
  ['patch', 'PATCH'],
  ['delete', 'DELETE'],
  ['options', 'OPTIONS'],
  ['head', 'HEAD'],
]);

function nodeLine(sourceFile: ts.SourceFile, node: ts.Node): number {
  return sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile, false)).line + 1;
}

function staticString(node: ts.Expression | undefined): string | null {
  if (node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))) return node.text;
  return null;
}

function decoratorName(decorator: ts.Decorator): string | null {
  const expression = ts.isCallExpression(decorator.expression)
    ? decorator.expression.expression
    : decorator.expression;
  return ts.isIdentifier(expression) ? expression.text : null;
}

function decoratorArgument(decorator: ts.Decorator): string | null {
  if (!ts.isCallExpression(decorator.expression)) return '';
  if (decorator.expression.arguments.length === 0) return '';
  return staticString(decorator.expression.arguments[0]);
}

function decorators(node: ts.Node): readonly ts.Decorator[] {
  return ts.canHaveDecorators(node) ? ts.getDecorators(node) ?? [] : [];
}

function joinRoute(prefix: string, route: string): string {
  const parts = [prefix, route]
    .map((part) => part.trim().replace(/^\/+|\/+$/g, ''))
    .filter((part) => part.length > 0);
  return parts.length === 0 ? '/' : `/${parts.join('/')}`;
}

function typeName(node: ts.TypeNode | undefined, sourceFile: ts.SourceFile): string | null {
  if (!node) return null;
  if (ts.isTypeReferenceNode(node)) return node.typeName.getText(sourceFile);
  if (ts.isArrayTypeNode(node)) return typeName(node.elementType, sourceFile);
  if (ts.isUnionTypeNode(node)) {
    const candidates = node.types
      .map((member) => typeName(member, sourceFile))
      .filter((item): item is string => item !== null);
    return candidates.length === 1 ? (candidates[0] ?? null) : null;
  }
  return null;
}

function addRouteRelationship(
  facts: FileParseFacts,
  sourceIdentityKey: string,
  targetIdentityKey: string | undefined,
  relationshipType: string,
  line: number,
  unresolvedReference?: string,
): void {
  const relationship: RelationshipFact = {
    identityKey: relationshipIdentityKey(
      relationshipType,
      sourceIdentityKey,
      targetIdentityKey,
      unresolvedReference,
      facts.path,
      line,
      EXTRACTOR_NAME,
    ),
    sourceIdentityKey,
    ...(targetIdentityKey ? { targetIdentityKey } : {}),
    relationshipType,
    resolutionState: targetIdentityKey ? 'RESOLVED' : 'UNRESOLVED',
    ...(unresolvedReference ? { unresolvedReference } : {}),
    evidenceFilePath: facts.path,
    evidenceStartLine: line,
    evidenceEndLine: line,
    extractorName: EXTRACTOR_NAME,
    extractorVersion: VERSION,
  };
  facts.relationships.push(relationship);
}

function resolveHandler(
  handler: ts.Expression | undefined,
  checker: ts.TypeChecker | null,
  declarationKeys: WeakMap<ts.Node, string>,
  explicitHandler?: { identityKey?: string; name: string },
): { identityKey?: string; name: string } {
  if (explicitHandler) return explicitHandler;
  if (!handler) return { name: 'unresolved_handler' };
  if (ts.isArrowFunction(handler) || ts.isFunctionExpression(handler)) {
    return { name: 'anonymous_handler' };
  }
  const name = ts.isIdentifier(handler)
    ? handler.text
    : ts.isPropertyAccessExpression(handler)
      ? handler.name.text
      : 'unresolved_handler';
  if (!checker) return { name };
  const symbol = checker.getSymbolAtLocation(handler);
  const resolved = symbol && (symbol.flags & ts.SymbolFlags.Alias) !== 0
    ? checker.getAliasedSymbol(symbol)
    : symbol;
  const declaration = resolved?.getDeclarations()?.find((candidate) => declarationKeys.has(candidate));
  const identityKey = declaration ? declarationKeys.get(declaration) : undefined;
  return identityKey ? { identityKey, name } : { name };
}

function addEndpoint(
  sourceFile: ts.SourceFile,
  facts: FileParseFacts,
  handler: ts.Expression | undefined,
  checker: ts.TypeChecker | null,
  declarationKeys: WeakMap<ts.Node, string>,
  input: {
    method: string;
    path: string;
    framework: string;
    line: number;
    requestTypes?: string[];
    responseType?: string;
    explicitHandler?: { identityKey?: string; name: string };
  },
): void {
  if (!input.path.startsWith('/') || input.path.length > 512 || /[\n\r\0]/.test(input.path)) return;
  const handlerInfo = resolveHandler(handler, checker, declarationKeys, input.explicitHandler);
  const isInlineHandler = Boolean(
    !handlerInfo.identityKey &&
    handler &&
    (ts.isArrowFunction(handler) || ts.isFunctionExpression(handler)),
  );
  const inlineHandlerKey = isInlineHandler && handler
    ? entityIdentityKey(
      'FUNCTION',
      facts.path,
      `${input.framework}:${input.method}:${input.path}:handler`,
      nodeLine(sourceFile, handler),
    )
    : undefined;
  const handlerKey = handlerInfo.identityKey ?? inlineHandlerKey;

  if (inlineHandlerKey && handler && (ts.isArrowFunction(handler) || ts.isFunctionExpression(handler))) {
    facts.entities.push({
      identityKey: inlineHandlerKey,
      entityType: 'FUNCTION',
      name: `${input.method.toLowerCase()}Handler`,
      qualifiedName: `${input.framework}:${input.method}:${input.path}:handler`,
      path: facts.path,
      startLine: nodeLine(sourceFile, handler),
      endLine: sourceFile.getLineAndCharacterOfPosition(Math.max(handler.getEnd() - 1, handler.getStart(sourceFile, false))).line + 1,
      language: facts.language,
      visibility: 'internal',
      extractorName: EXTRACTOR_NAME,
      extractorVersion: VERSION,
      metadata: { anonymousRouteHandler: true },
    });
  }

  const qualifiedName = `${input.method.toUpperCase()} ${input.path}`;
  const identityKey = entityIdentityKey('API_ENDPOINT', facts.path, qualifiedName, input.line);
  const metadata: CodeMetadata = {
    httpMethod: input.method.toUpperCase(),
    routePath: input.path,
    framework: input.framework,
    handlerName: handlerInfo.name,
    ...(input.requestTypes ? { requestTypes: input.requestTypes } : {}),
    ...(input.responseType ? { responseType: input.responseType } : {}),
  };
  facts.entities.push({
    identityKey,
    entityType: 'API_ENDPOINT',
    name: qualifiedName,
    qualifiedName,
    path: facts.path,
    startLine: input.line,
    endLine: input.line,
    language: facts.language,
    extractorName: EXTRACTOR_NAME,
    extractorVersion: VERSION,
    metadata,
  });
  addRouteRelationship(facts, facts.fileEntity.identityKey, identityKey, 'DECLARES_ENDPOINT', input.line);
  addRouteRelationship(
    facts,
    identityKey,
    handlerKey,
    'HANDLED_BY',
    input.line,
    handlerKey ? undefined : handlerInfo.name,
  );
}

function extractNestRoutes(
  sourceFile: ts.SourceFile,
  facts: FileParseFacts,
  checker: ts.TypeChecker | null,
  declarationKeys: WeakMap<ts.Node, string>,
): void {
  for (const statement of sourceFile.statements) {
    if (!ts.isClassDeclaration(statement)) continue;
    const controller = decorators(statement).find((decorator) => decoratorName(decorator) === 'Controller');
    if (!controller) continue;
    const prefix = decoratorArgument(controller);
    if (prefix === null) continue;

    for (const member of statement.members) {
      if (!ts.isMethodDeclaration(member)) continue;
      const route = decorators(member).find((decorator) => {
        const name = decoratorName(decorator) ?? '';
        return ROUTE_METHODS.has(name.toLowerCase()) || name === 'All';
      });
      if (!route) continue;
      const decoratorMethod = decoratorName(route) ?? 'Get';
      const method = decoratorMethod === 'All' ? 'ALL' : decoratorMethod.toUpperCase();
      const suffix = decoratorArgument(route);
      if (suffix === null) continue;

      const parameters = member.parameters
        .map((parameter) => typeName(parameter.type, sourceFile))
        .filter((item): item is string => item !== null);
      const methodKey = declarationKeys.get(member);
      const methodName = ts.isIdentifier(member.name) || ts.isStringLiteral(member.name)
        ? member.name.text
        : member.name.getText(sourceFile);
      const handlerName = statement.name?.text ? `${statement.name.text}.${methodName}` : methodName;

      addEndpoint(sourceFile, facts, undefined, checker, declarationKeys, {
        method,
        path: joinRoute(prefix, suffix),
        framework: 'nestjs',
        line: nodeLine(sourceFile, member),
        requestTypes: parameters.length > 0 ? parameters : undefined,
        responseType: typeName(member.type, sourceFile) ?? undefined,
        explicitHandler: methodKey ? { identityKey: methodKey, name: handlerName } : { name: handlerName },
      });
    }
  }
}

function importSet(facts: FileParseFacts): Set<string> {
  return new Set(facts.imports.map((item) => item.specifier));
}

function collectRouteReceivers(sourceFile: ts.SourceFile, framework: string): Set<string> {
  const candidates = new Set<string>();
  const visit = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && ts.isCallExpression(node.initializer)) {
      const expression = node.initializer.expression;
      const callName = ts.isIdentifier(expression)
        ? expression.text
        : ts.isPropertyAccessExpression(expression)
          ? expression.name.text
          : '';
      if (framework === 'express' && ['express', 'Router'].includes(callName)) candidates.add(node.name.text);
      if (framework === 'fastify' && ['fastify', 'Fastify'].includes(callName)) candidates.add(node.name.text);
    }
    node.forEachChild(visit);
  };
  visit(sourceFile);
  return candidates;
}

function safeReturnTypeName(handler: ts.Expression | undefined, checker: ts.TypeChecker | null): string | undefined {
  if (!handler || !checker) return undefined;
  const signature = checker.getTypeAtLocation(handler).getCallSignatures()[0];
  const symbolName = signature?.getReturnType().getSymbol()?.getName();
  if (!symbolName || symbolName.startsWith('__')) return undefined;
  return symbolName;
}

function extractExpressFastifyRoutes(
  sourceFile: ts.SourceFile,
  facts: FileParseFacts,
  checker: ts.TypeChecker | null,
  declarationKeys: WeakMap<ts.Node, string>,
): void {
  const imports = importSet(facts);
  const express = imports.has('express');
  const fastify = imports.has('fastify');
  if (!express && !fastify) return;

  const frameworks = [
    ...(express ? [{ name: 'express', receivers: collectRouteReceivers(sourceFile, 'express') }] : []),
    ...(fastify ? [{ name: 'fastify', receivers: collectRouteReceivers(sourceFile, 'fastify') }] : []),
  ];

  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const methodName = node.expression.name.text.toLowerCase();
      const httpMethod = ROUTE_METHODS.get(methodName);
      const receiver = node.expression.expression;
      const framework = frameworks.find((candidate) => ts.isIdentifier(receiver) && candidate.receivers.has(receiver.text));
      const route = staticString(node.arguments[0]);
      if (httpMethod && framework && route) {
        const handler = framework.name === 'fastify'
          ? (node.arguments.length >= 3 && node.arguments[1] && ts.isObjectLiteralExpression(node.arguments[1])
              ? node.arguments[2]
              : node.arguments[1])
          : (node.arguments.length >= 2 ? node.arguments[node.arguments.length - 1] : undefined);
        const handlerSignature = handler && checker ? checker.getTypeAtLocation(handler).getCallSignatures()[0] : undefined;
        const requestTypes = handlerSignature?.getParameters().slice(0, 2).map((parameter) => {
          const declaration = parameter.valueDeclaration;
          return declaration && ts.isParameter(declaration) ? typeName(declaration.type, sourceFile) : null;
        }).filter((item): item is string => item !== null);
        addEndpoint(sourceFile, facts, handler, checker, declarationKeys, {
          method: httpMethod,
          path: joinRoute('', route),
          framework: framework.name,
          line: nodeLine(sourceFile, node),
          requestTypes: requestTypes && requestTypes.length > 0 ? requestTypes : undefined,
          responseType: safeReturnTypeName(handler, checker),
        });
      }
      if (framework?.name === 'fastify' && methodName === 'route') {
        const options = node.arguments[0];
        if (options && ts.isObjectLiteralExpression(options)) {
          let method = 'GET';
          let path: string | null = null;
          let handler: ts.Expression | undefined;
          for (const property of options.properties) {
            if (!ts.isPropertyAssignment(property)) continue;
            const key = property.name.getText(sourceFile).replace(/^['"]|['"]$/g, '');
            if (key === 'method') method = (staticString(property.initializer) ?? '').toUpperCase();
            if (key === 'url' || key === 'path') path = staticString(property.initializer);
            if (key === 'handler') handler = property.initializer;
          }
          if (path && /^[A-Z]+$/.test(method)) {
            addEndpoint(sourceFile, facts, handler, checker, declarationKeys, {
              method,
              path: joinRoute('', path),
              framework: 'fastify',
              line: nodeLine(sourceFile, node),
            });
          }
        }
      }
    }
    node.forEachChild(visit);
  };
  visit(sourceFile);
}

function extractNextRoute(
  sourceFile: ts.SourceFile,
  facts: FileParseFacts,
  checker: ts.TypeChecker | null,
  declarationKeys: WeakMap<ts.Node, string>,
): void {
  const appMatch = /(?:^|\/)app\/(.+)$/.exec(facts.path);
  if (!appMatch?.[1]) return;
  const relative = appMatch[1];
  const routeFilePattern = /(?:^|\/)route\.(?:tsx?|jsx?|mjs|cjs)$/;
  if (!routeFilePattern.test(relative)) return;
  const suffix = relative.replace(routeFilePattern, '');
  const routePath = joinRoute('', suffix);

  for (const statement of sourceFile.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name) {
      const method = ROUTE_METHODS.get(statement.name.text.toLowerCase());
      if (!method || !statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)) continue;
      const functionKey = declarationKeys.get(statement);
      addEndpoint(sourceFile, facts, statement.name, checker, declarationKeys, {
        method,
        path: routePath,
        framework: 'nextjs',
        line: nodeLine(sourceFile, statement),
        requestTypes: statement.parameters
          .map((parameter) => typeName(parameter.type, sourceFile))
          .filter((item): item is string => item !== null),
        responseType: typeName(statement.type, sourceFile) ?? undefined,
        explicitHandler: functionKey
          ? { identityKey: functionKey, name: statement.name.text }
          : { name: statement.name.text },
      });
    } else if (
      ts.isVariableStatement(statement) &&
      statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
    ) {
      for (const declaration of statement.declarationList.declarations) {
        if (!ts.isIdentifier(declaration.name)) continue;
        const method = ROUTE_METHODS.get(declaration.name.text.toLowerCase());
        if (!method) continue;
        const variableKey = declarationKeys.get(declaration);
        addEndpoint(sourceFile, facts, declaration.initializer, checker, declarationKeys, {
          method,
          path: routePath,
          framework: 'nextjs',
          line: nodeLine(sourceFile, declaration),
          explicitHandler: variableKey
            ? { identityKey: variableKey, name: declaration.name.text }
            : { name: declaration.name.text },
        });
      }
    }
  }
}

export function extractFrameworkRoutes(
  sourceFile: ts.SourceFile,
  facts: FileParseFacts,
  checker: ts.TypeChecker | null,
  declarationKeys: WeakMap<ts.Node, string>,
): void {
  extractNestRoutes(sourceFile, facts, checker, declarationKeys);
  extractExpressFastifyRoutes(sourceFile, facts, checker, declarationKeys);
  extractNextRoute(sourceFile, facts, checker, declarationKeys);
}
