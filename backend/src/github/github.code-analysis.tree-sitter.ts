import { fileURLToPath } from 'node:url';
import { Language, Parser, type Node as TreeSitterNode } from 'web-tree-sitter';
import { wasmURL, type GrammarName } from '@2h2d/tree-sitter-wasms';
import { entityIdentityKey } from './github.code-analysis.identity.js';
import type {
  CallFact,
  CodeLanguage,
  EntityFact,
  FileParseFacts,
  HeritageFact,
  ParseDiagnostic,
  ParseSourceInput,
} from './github.code-analysis.types.js';

const TREE_SITTER_VERSION = 'web-tree-sitter-0.26.11+grammars-0.2.1';
const EXTRACTOR_NAME = 'tree-sitter-structural';

interface LanguageShape {
  grammar: GrammarName;
  functions: readonly string[];
  methods: readonly string[];
  classes: readonly string[];
  interfaces: readonly string[];
  structs: readonly string[];
  enums: readonly string[];
  aliases: readonly string[];
  modules: readonly string[];
  imports: readonly string[];
  calls: readonly string[];
}

const SHAPES: Partial<Record<CodeLanguage, LanguageShape>> = {
  python: {
    grammar: 'python', functions: ['function_definition'], methods: [],
    classes: ['class_definition'], interfaces: [], structs: [], enums: [], aliases: [],
    modules: [], imports: ['import_statement', 'import_from_statement'], calls: ['call'],
  },
  java: {
    grammar: 'java', functions: [], methods: ['method_declaration', 'constructor_declaration'],
    classes: ['class_declaration'], interfaces: ['interface_declaration'], structs: [],
    enums: ['enum_declaration'], aliases: [], modules: ['module_declaration'],
    imports: ['import_declaration'], calls: ['method_invocation', 'object_creation_expression'],
  },
  go: {
    grammar: 'go', functions: ['function_declaration'], methods: ['method_declaration'],
    classes: [], interfaces: [], structs: [], enums: [], aliases: ['type_alias'],
    modules: ['package_clause'], imports: ['import_spec'], calls: ['call_expression'],
  },
  rust: {
    grammar: 'rust', functions: ['function_item'], methods: [], classes: [],
    interfaces: ['trait_item'], structs: ['struct_item'], enums: ['enum_item'],
    aliases: ['type_item'], modules: ['mod_item'], imports: ['use_declaration'], calls: ['call_expression', 'macro_invocation'],
  },
  c: {
    grammar: 'c', functions: ['function_definition'], methods: [], classes: [],
    interfaces: [], structs: ['struct_specifier'], enums: ['enum_specifier'], aliases: ['type_definition'],
    modules: [], imports: ['preproc_include'], calls: ['call_expression'],
  },
  cpp: {
    grammar: 'cpp', functions: ['function_definition'], methods: ['field_declaration'],
    classes: ['class_specifier'], interfaces: [], structs: ['struct_specifier'], enums: ['enum_specifier'],
    aliases: ['alias_declaration', 'type_definition'], modules: ['namespace_definition'],
    imports: ['preproc_include'], calls: ['call_expression'],
  },
  csharp: {
    grammar: 'csharp', functions: [], methods: ['method_declaration', 'constructor_declaration'],
    classes: ['class_declaration'], interfaces: ['interface_declaration'], structs: ['struct_declaration'],
    enums: ['enum_declaration'], aliases: [], modules: ['namespace_declaration'],
    imports: ['using_directive'], calls: ['invocation_expression', 'object_creation_expression'],
  },
};

let runtimeInitialization: Promise<void> | undefined;
const loadedLanguages = new Map<GrammarName, Promise<Language>>();

function findDeclaratorName(node: TreeSitterNode | null): string | null {
  if (!node) return null;
  if (
    node.type === 'identifier' ||
    node.type === 'field_identifier' ||
    node.type === 'type_identifier' ||
    node.type === 'qualified_identifier'
  ) {
    return node.text.trim() || null;
  }
  const nested = node.childForFieldName('declarator') ?? node.childForFieldName('name');
  if (nested) return findDeclaratorName(nested);
  const candidate = node.namedChildren.find((child) =>
    child.type === 'identifier' ||
    child.type === 'field_identifier' ||
    child.type === 'type_identifier' ||
    child.type === 'qualified_identifier',
  );
  return candidate?.text.trim() || null;
}

function nodeName(node: TreeSitterNode): string | null {
  const fieldName = node.childForFieldName('name');
  if (fieldName) return fieldName.text.trim() || null;
  const declarator = node.childForFieldName('declarator');
  if (declarator) {
    const declName = findDeclaratorName(declarator);
    if (declName) return declName;
  }
  const child = node.namedChildren.find((candidate) =>
    candidate.type.endsWith('identifier') || candidate.type === 'identifier',
  );
  return child?.text.trim() || null;
}

function stringLiteral(node: TreeSitterNode): string | null {
  const raw = node.text.trim();
  const quote = raw[0];
  if ((quote === '"' || quote === "'") && raw.endsWith(quote) && raw.length >= 2) {
    const value = raw.slice(1, -1);
    return value.length > 0 && value.length <= 512 ? value : null;
  }
  return null;
}

function importDetails(
  node: TreeSitterNode,
  language: CodeLanguage,
): { specifier: string; importedNames: string[] } | null {
  if (language === 'go') {
    for (const child of node.namedChildren) {
      const value = stringLiteral(child);
      if (value) return { specifier: value, importedNames: [] };
    }
    return null;
  }
  const text = node.text;
  let match: RegExpExecArray | null;
  if (language === 'python') {
    match = /^\s*from\s+([.A-Za-z_][.A-Za-z0-9_]*)\s+import\s+(.+)$/s.exec(text);
    if (match?.[1]) {
      const names = (match[2] ?? '')
        .replace(/[()\n\r]/g, ' ')
        .split(',')
        .map((part) => part.trim().split(/\s+as\s+/)[0]?.trim() ?? '')
        .filter((name) => /^[A-Za-z_*][A-Za-z0-9_]*$/.test(name));
      return { specifier: match[1], importedNames: names };
    }
    match = /^\s*import\s+([A-Za-z_][A-Za-z0-9_.]*)/.exec(text);
    return match?.[1] ? { specifier: match[1], importedNames: [] } : null;
  }
  if (language === 'java') {
    match = /^\s*import\s+(?:static\s+)?([A-Za-z_$][A-Za-z0-9_$.]*)/.exec(text);
    if (!match?.[1]) return null;
    const parts = match[1].split('.');
    const last = parts.at(-1);
    return { specifier: match[1], importedNames: last ? [last] : [] };
  }
  if (language === 'rust') {
    match = /^\s*use\s+([^;]+);/.exec(text);
    if (!match?.[1]) return null;
    const cleaned = match[1].trim();
    const braceMatch = /^(.+?)::\{([^}]+)\}$/.exec(cleaned);
    if (braceMatch?.[1] && braceMatch[2]) {
      const names = braceMatch[2]
        .split(',')
        .map((item) => item.trim().split(/\s+as\s+/)[0]?.trim() ?? '')
        .filter((name) => name.length > 0);
      return { specifier: braceMatch[1], importedNames: names };
    }
    return { specifier: cleaned, importedNames: [] };
  }
  if (language === 'c' || language === 'cpp') {
    const localMatch = /^\s*#\s*include\s*"([^"]+)"/.exec(text);
    if (localMatch?.[1]) return { specifier: localMatch[1], importedNames: [] };
    const systemMatch = /^\s*#\s*include\s*<([^>]+)>/.exec(text);
    return systemMatch?.[1] ? { specifier: `<${systemMatch[1]}>`, importedNames: [] } : null;
  }
  if (language === 'csharp') {
    match = /^\s*using\s+(?:static\s+)?([A-Za-z_][A-Za-z0-9_.]*)\s*;/.exec(text);
    return match?.[1] ? { specifier: match[1], importedNames: [] } : null;
  }
  return null;
}

function entityTypeFor(
  node: TreeSitterNode,
  shape: LanguageShape,
  language: CodeLanguage,
  scopes: string[],
): string | null {
  const nodeType = node.type;
  if (language === 'go' && nodeType === 'type_spec') {
    const typeChild = node.childForFieldName('type');
    if (typeChild?.type === 'struct_type') return 'STRUCT';
    if (typeChild?.type === 'interface_type') return 'INTERFACE';
    return 'TYPE_ALIAS';
  }
  if (language === 'python' && nodeType === 'function_definition' && scopes.length > 0) {
    return 'METHOD';
  }
  if (language === 'rust' && nodeType === 'function_item' && scopes.length > 0) {
    return 'METHOD';
  }
  if (shape.functions.includes(nodeType)) return 'FUNCTION';
  if (shape.methods.includes(nodeType)) return 'METHOD';
  if (shape.classes.includes(nodeType)) return 'CLASS';
  if (shape.interfaces.includes(nodeType)) return 'INTERFACE';
  if (shape.structs.includes(nodeType)) return 'STRUCT';
  if (shape.enums.includes(nodeType)) return 'ENUM';
  if (shape.aliases.includes(nodeType)) return 'TYPE_ALIAS';
  if (shape.modules.includes(nodeType)) return 'MODULE';
  return null;
}

function isContainer(type: string): boolean {
  return ['CLASS', 'INTERFACE', 'STRUCT', 'MODULE', 'TRAIT'].includes(type);
}

function visibilityOf(node: TreeSitterNode, language: CodeLanguage): string {
  const head = node.text.slice(0, 120);
  if (language === 'rust' && /\bpub(?:\([^)]*\))?\b/.test(head)) return 'public';
  if (language === 'python' && !nodeName(node)?.startsWith('_')) return 'module';
  if (language === 'go') {
    const name = nodeName(node);
    if (name && /^[A-Z]/.test(name)) return 'exported';
    return 'package';
  }
  if (/\b(?:public|export)\b/.test(head)) return 'public';
  if (/\b(?:private|protected)\b/.test(head)) return 'restricted';
  return 'internal';
}

function environmentReferences(
  content: string,
  language: CodeLanguage,
  fileKey: string,
): FileParseFacts['environmentReferences'] {
  const patterns: RegExp[] = [];
  if (language === 'python') {
    patterns.push(/\bos\.(?:getenv|environ\.get)\s*\(\s*['"]([A-Za-z_][A-Za-z0-9_]*)['"]/g);
    patterns.push(/\bos\.environ\s*\[\s*['"]([A-Za-z_][A-Za-z0-9_]*)['"]\s*\]/g);
  } else if (language === 'go') {
    patterns.push(/\bos\.Getenv\s*\(\s*"([A-Za-z_][A-Za-z0-9_]*)"\s*\)/g);
  } else if (language === 'java' || language === 'csharp') {
    patterns.push(/\b(?:System\.getenv|Environment\.GetEnvironmentVariable)\s*\(\s*"([A-Za-z_][A-Za-z0-9_]*)"\s*\)/g);
  } else if (language === 'rust') {
    patterns.push(/\b(?:std::)?env::(?:var|var_os)\s*\(\s*"([A-Za-z_][A-Za-z0-9_]*)"\s*\)/g);
    patterns.push(/\b(?:option_)?env!\s*\(\s*"([A-Za-z_][A-Za-z0-9_]*)"\s*\)/g);
  } else if (language === 'c' || language === 'cpp') {
    patterns.push(/\b(?:std::)?getenv\s*\(\s*"([A-Za-z_][A-Za-z0-9_]*)"\s*\)/g);
  }
  const references: FileParseFacts['environmentReferences'] = [];
  for (const pattern of patterns) {
    for (const match of content.matchAll(pattern)) {
      const name = match[1];
      const position = match.index;
      if (!name || position === undefined) continue;
      const line = content.slice(0, position).split('\n').length;
      references.push({ sourceIdentityKey: fileKey, name, startLine: line, language });
    }
  }
  return references;
}

function hasStaticCallName(node: TreeSitterNode): string | null {
  const name = node.childForFieldName('function') ?? node.childForFieldName('name') ?? node.namedChildren[0];
  if (!name) return null;
  const text = name.text.trim();
  const identifier = /(?:^|::|\.|->)([A-Za-z_$][A-Za-z0-9_$]*)$/.exec(text);
  return identifier?.[1] ?? (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(text) ? text : null);
}

function isErrorNode(node: TreeSitterNode): boolean {
  return node.isError || node.type === 'ERROR' || node.isMissing;
}

function extractHeritageForNode(
  node: TreeSitterNode,
  sourceKey: string,
  language: CodeLanguage,
): HeritageFact[] {
  const out: HeritageFact[] = [];
  const line = node.startPosition.row + 1;
  const cleanIdentifier = (raw: string): string | null => {
    const trimmed = raw.trim().replace(/<.*>$/, '').trim();
    const match = /([A-Za-z_$][A-Za-z0-9_$]*)$/.exec(trimmed);
    return match?.[1] ?? null;
  };

  if (language === 'python' && node.type === 'class_definition') {
    const superclasses = node.childForFieldName('superclasses');
    if (superclasses) {
      for (const child of superclasses.namedChildren) {
        const name = cleanIdentifier(child.text);
        if (name) {
          out.push({ sourceIdentityKey: sourceKey, relationshipType: 'EXTENDS', targetName: name, startLine: line, language });
        }
      }
    }
  } else if (language === 'java' && (node.type === 'class_declaration' || node.type === 'interface_declaration')) {
    const superclass = node.childForFieldName('superclass');
    if (superclass) {
      const name = cleanIdentifier(superclass.text);
      if (name) out.push({ sourceIdentityKey: sourceKey, relationshipType: 'EXTENDS', targetName: name, startLine: line, language });
    }
    const interfaces = node.childForFieldName('interfaces') ?? node.namedChildren.find((c) => c.type === 'super_interfaces');
    if (interfaces) {
      for (const child of interfaces.namedChildren) {
        const name = cleanIdentifier(child.text);
        if (name) {
          out.push({
            sourceIdentityKey: sourceKey,
            relationshipType: node.type === 'interface_declaration' ? 'EXTENDS' : 'IMPLEMENTS',
            targetName: name,
            startLine: line,
            language,
          });
        }
      }
    }
  } else if (language === 'csharp' && (node.type === 'class_declaration' || node.type === 'struct_declaration' || node.type === 'interface_declaration')) {
    const baseList = node.namedChildren.find((child) => child.type === 'base_list');
    if (baseList) {
      for (const child of baseList.namedChildren) {
        const name = cleanIdentifier(child.text);
        if (name) {
          const isInterface = /^I[A-Z]/.test(name) && node.type !== 'interface_declaration';
          out.push({
            sourceIdentityKey: sourceKey,
            relationshipType: isInterface ? 'IMPLEMENTS' : 'EXTENDS',
            targetName: name,
            startLine: line,
            language,
          });
        }
      }
    }
  } else if (language === 'cpp' && (node.type === 'class_specifier' || node.type === 'struct_specifier')) {
    const baseClause = node.namedChildren.find((child) => child.type === 'base_class_clause');
    if (baseClause) {
      for (const child of baseClause.namedChildren) {
        if (child.type === 'access_specifier') continue;
        const name = cleanIdentifier(child.text);
        if (name) out.push({ sourceIdentityKey: sourceKey, relationshipType: 'EXTENDS', targetName: name, startLine: line, language });
      }
    }
  }
  return out;
}

function resolveWasmLocation(grammar: GrammarName): string {
  const raw = wasmURL(grammar);
  if (typeof raw === 'string' && !raw.startsWith('file:')) return raw;
  return fileURLToPath(raw);
}

async function languageFor(grammar: GrammarName): Promise<Language> {
  if (!runtimeInitialization) {
    const runtimeWasmPath = fileURLToPath(import.meta.resolve('web-tree-sitter/web-tree-sitter.wasm'));
    runtimeInitialization = Parser.init({ locateFile: () => runtimeWasmPath }).catch((error: unknown) => {
      runtimeInitialization = undefined;
      throw error;
    });
  }
  let language = loadedLanguages.get(grammar);
  if (!language) {
    language = Language.load(resolveWasmLocation(grammar)).catch((error: unknown) => {
      loadedLanguages.delete(grammar);
      throw error;
    });
    loadedLanguages.set(grammar, language);
  }
  await runtimeInitialization;
  return language;
}

export class TreeSitterParserAdapter {
  readonly name = EXTRACTOR_NAME;
  readonly version = TREE_SITTER_VERSION;

  supports(language: CodeLanguage): boolean {
    return SHAPES[language] !== undefined;
  }

  async parse(input: ParseSourceInput): Promise<FileParseFacts> {
    const shape = SHAPES[input.language];
    if (!shape) throw new Error('unsupported_language');
    const language = await languageFor(shape.grammar);
    const parser = new Parser();
    parser.setLanguage(language);
    let tree: ReturnType<Parser['parse']> = null;
    try {
      const fileIdentity = entityIdentityKey('FILE', input.path, input.path, undefined);
      const fileEntity: EntityFact = {
        identityKey: fileIdentity,
        entityType: 'FILE',
        name: input.path.slice(input.path.lastIndexOf('/') + 1),
        qualifiedName: input.path,
        path: input.path,
        language: input.language,
        extractorName: this.name,
        extractorVersion: this.version,
      };
      const facts: FileParseFacts = {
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
      tree = parser.parse(input.content);
      if (!tree) {
        facts.diagnostics.push({ category: 'syntax_error', line: 1 });
        return facts;
      }

      const diagnostics: ParseDiagnostic[] = [];
      const stack: Array<{ node: TreeSitterNode; scopes: string[]; callable: string }> = [
        { node: tree.rootNode, scopes: [], callable: fileIdentity },
      ];
      while (stack.length > 0) {
        const current = stack.pop();
        if (!current) continue;
        const { node, scopes, callable } = current;
        if (isErrorNode(node) && diagnostics.length < 200) {
          diagnostics.push({
            category: 'syntax_error',
            line: node.startPosition.row + 1,
          });
        }

        let nextScopes = scopes;
        let nextCallable = callable;

        if (input.language === 'rust' && node.type === 'impl_item') {
          const typeNode = node.childForFieldName('type');
          const structName = typeNode?.text.trim().replace(/<.*>$/, '').trim();
          if (structName) {
            nextScopes = [...scopes, structName];
            const traitNode = node.childForFieldName('trait');
            if (traitNode) {
              const traitName = traitNode.text.trim().replace(/<.*>$/, '').trim();
              const structKey = facts.entities.find((entity) => entity.name === structName && entity.entityType === 'STRUCT')?.identityKey;
              if (structKey && traitName) {
                facts.heritage.push({
                  sourceIdentityKey: structKey,
                  relationshipType: 'IMPLEMENTS',
                  targetName: traitName,
                  startLine: node.startPosition.row + 1,
                  language: input.language,
                });
              }
            }
          }
        }

        const entityType = entityTypeFor(node, shape, input.language, scopes);
        const name = entityType ? nodeName(node) : null;
        if (entityType && name) {
          const qualifiedName = [...scopes, name].join('.');
          const startLine = node.startPosition.row + 1;
          const endLine = node.endPosition.row + 1;
          const key = entityIdentityKey(entityType, input.path, qualifiedName, startLine);
          const visibility = visibilityOf(node, input.language);
          facts.entities.push({
            identityKey: key,
            entityType,
            name,
            qualifiedName,
            path: input.path,
            startLine,
            endLine,
            language: input.language,
            visibility,
            extractorName: this.name,
            extractorVersion: this.version,
          });
          if (scopes.length === 0 && (visibility === 'public' || visibility === 'exported' || visibility === 'module')) {
            facts.exports.push({
              exportName: name,
              localName: name,
              targetIdentityKey: key,
              startLine,
            });
          }
          facts.heritage.push(...extractHeritageForNode(node, key, input.language));
          if (entityType === 'FUNCTION' || entityType === 'METHOD') nextCallable = key;
          if (isContainer(entityType)) nextScopes = [...scopes, name];
        }

        if (shape.imports.includes(node.type)) {
          const details = importDetails(node, input.language);
          if (details) {
            facts.imports.push({
              sourceIdentityKey: fileIdentity,
              specifier: details.specifier,
              importedNames: details.importedNames,
              startLine: node.startPosition.row + 1,
              relationshipType: 'IMPORTS_FILE',
              language: input.language,
            });
          }
        }

        if (shape.calls.includes(node.type)) {
          const targetName = hasStaticCallName(node);
          if (targetName) {
            const call: CallFact = {
              sourceIdentityKey: nextCallable,
              targetName,
              startLine: node.startPosition.row + 1,
              language: input.language,
            };
            facts.calls.push(call);
          }
        }

        const children = node.children;
        for (let index = children.length - 1; index >= 0; index -= 1) {
          const child = children[index];
          if (child) stack.push({ node: child, scopes: nextScopes, callable: nextCallable });
        }
      }
      if (tree.rootNode.hasError && diagnostics.length === 0) {
        diagnostics.push({ category: 'syntax_error', line: 1 });
      }
      facts.diagnostics.push(...diagnostics);
      facts.environmentReferences.push(...environmentReferences(
        input.content,
        input.language,
        fileIdentity,
      ));
      return facts;
    } finally {
      tree?.delete();
      parser.delete();
    }
  }
}
