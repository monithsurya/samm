export type CodeLanguage =
  | 'typescript'
  | 'javascript'
  | 'python'
  | 'java'
  | 'go'
  | 'rust'
  | 'c'
  | 'cpp'
  | 'csharp'
  | 'prisma'
  | 'sql'
  | 'json'
  | 'toml'
  | 'yaml'
  | 'xml'
  | 'gradle'
  | 'graphql'
  | 'text';

export type ResolutionState = 'RESOLVED' | 'EXTERNAL' | 'UNRESOLVED' | 'AMBIGUOUS';

export type CodeMetadata = Record<string, string | number | boolean | null | string[]>;

export interface EntityFact {
  identityKey: string;
  entityType: string;
  name: string;
  qualifiedName?: string;
  path: string;
  startLine?: number;
  endLine?: number;
  language?: string;
  visibility?: string;
  extractorName: string;
  extractorVersion: string;
  metadata?: CodeMetadata;
}

export interface RelationshipFact {
  identityKey: string;
  sourceIdentityKey: string;
  targetIdentityKey?: string;
  relationshipType: string;
  resolutionState: ResolutionState;
  unresolvedReference?: string;
  evidenceFilePath: string;
  evidenceStartLine?: number;
  evidenceEndLine?: number;
  extractorName: string;
  extractorVersion: string;
  metadata?: CodeMetadata;
}

export interface ImportFact {
  sourceIdentityKey: string;
  specifier: string;
  importedNames: string[];
  startLine: number;
  relationshipType: 'IMPORTS_FILE' | 'RE_EXPORTS_FILE';
  language: CodeLanguage;
}

export interface ExportFact {
  exportName: string;
  localName?: string;
  targetIdentityKey?: string;
  moduleSpecifier?: string;
  importedName?: string;
  startLine: number;
}

export interface HeritageFact {
  sourceIdentityKey: string;
  relationshipType: 'EXTENDS' | 'IMPLEMENTS';
  targetName: string;
  targetIdentityKey?: string;
  targetPath?: string;
  moduleSpecifier?: string;
  importedName?: string;
  startLine: number;
  language: CodeLanguage;
}

export interface CallFact {
  sourceIdentityKey: string;
  targetIdentityKey?: string;
  targetPath?: string;
  targetName: string;
  moduleSpecifier?: string;
  importedName?: string;
  startLine: number;
  language: CodeLanguage;
}

export interface EnvironmentReferenceFact {
  sourceIdentityKey: string;
  name: string;
  startLine: number;
  language: CodeLanguage;
}

export interface ParseDiagnostic {
  category: 'syntax_error' | 'unsupported_configuration' | 'extractor_limit';
  code?: number;
  line?: number;
}

export interface FileParseFacts {
  version: 1;
  path: string;
  language: CodeLanguage;
  fileEntity: EntityFact;
  entities: EntityFact[];
  relationships: RelationshipFact[];
  imports: ImportFact[];
  exports: ExportFact[];
  heritage: HeritageFact[];
  calls: CallFact[];
  environmentReferences: EnvironmentReferenceFact[];
  diagnostics: ParseDiagnostic[];
}

export interface ParseSourceInput {
  path: string;
  content: string;
  language: CodeLanguage;
  sourceFiles?: ReadonlyMap<string, string>;
}

export interface LanguageParserAdapter {
  readonly name: string;
  readonly version: string;
  supports(language: CodeLanguage): boolean;
  parse(input: ParseSourceInput): FileParseFacts | Promise<FileParseFacts>;
}
