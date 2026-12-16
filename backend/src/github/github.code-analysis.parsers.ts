import { CODE_EXTRACTOR_VERSION } from './github.code-analysis.identity.js';
import { parseStructuredFile } from './github.code-analysis.extractors.js';
import { TreeSitterParserAdapter } from './github.code-analysis.tree-sitter.js';
import {
  TypeScriptParserAdapter,
  TYPESCRIPT_PARSER_VERSION,
  type TypeScriptProjectAnalysis,
} from './github.code-analysis.typescript.js';
import type { CodeLanguage, FileParseFacts, ParseSourceInput } from './github.code-analysis.types.js';

export class CodeParserRegistry {
  private readonly typescript = new TypeScriptParserAdapter();
  private readonly treeSitter = new TreeSitterParserAdapter();

  versions(): Record<string, string> {
    return {
      pipeline: 'phase3-v1',
      extractor: CODE_EXTRACTOR_VERSION,
      typescriptCompiler: TYPESCRIPT_PARSER_VERSION,
      treeSitterRuntime: 'web-tree-sitter-0.26.11',
      treeSitterGrammars: '@2h2d/tree-sitter-wasms-0.2.1',
      structuredExtractors: '1',
      frameworkExtractors: '1',
    };
  }

  parserVersion(language: CodeLanguage): string {
    if (language === 'typescript' || language === 'javascript') return TYPESCRIPT_PARSER_VERSION;
    if (this.treeSitter.supports(language)) return this.treeSitter.version;
    return `structured-${CODE_EXTRACTOR_VERSION}`;
  }

  async parse(input: ParseSourceInput): Promise<FileParseFacts | null> {
    const structured = parseStructuredFile(input);
    if (structured) return structured;
    if (input.language === 'typescript' || input.language === 'javascript') {
      return this.typescript.parse(input);
    }
    if (this.treeSitter.supports(input.language)) return this.treeSitter.parse(input);
    return null;
  }

  parseTypeScriptProject(sourceFiles: ReadonlyMap<string, string>): Map<string, FileParseFacts> {
    return this.typescript.parseProject(sourceFiles);
  }

  parseTypeScriptProjectWithCoverage(sourceFiles: ReadonlyMap<string, string>): TypeScriptProjectAnalysis {
    return this.typescript.parseProjectWithCoverage(sourceFiles);
  }

  parseTypeScriptSyntactic(path: string, content: string, reducedSemanticCoverage = false): FileParseFacts {
    return this.typescript.parseSyntactic(path, content, reducedSemanticCoverage);
  }

  isTreeSitterLanguage(language: CodeLanguage): boolean {
    return this.treeSitter.supports(language);
  }
}
