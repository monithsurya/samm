import type { GitHubTreeEntry } from './github.ingestion-tree.js';
import { GitHubIntegrationError } from './github.errors.js';

export const MAX_SOURCE_FILE_BYTES = 1_048_576;
export const SECRET_SCANNER_VERSION = 1;

export type SourceSkipReason =
  | 'invalid_path'
  | 'sensitive_path'
  | 'generated'
  | 'unsupported_type'
  | 'unsupported_mode'
  | 'submodule'
  | 'symlink'
  | 'too_large'
  | 'binary_content'
  | 'invalid_text_encoding'
  | 'secret_detected';

export type SourceFileDecision =
  | { eligible: true }
  | { eligible: false; reason: SourceSkipReason };

const SENSITIVE_COMPONENTS = new Set([
  '.aws', '.azure', '.gcloud', '.kube', '.ssh', 'secret', 'secrets',
  'secret-store', 'secret_store', 'secretstore', 'vaults',
  'credential', 'credentials', 'private', 'cert', 'certs', 'certificates',
  'keystore',
]);

const GENERATED_COMPONENTS = new Set([
  '.git', 'node_modules', 'vendor', 'third_party', 'third-party', 'dist', 'build',
  'out', 'target', 'coverage', '.next', '.nuxt', '.turbo', '.cache', '__pycache__',
  '.pytest_cache', '.mypy_cache', '.tox', '.gradle', 'bower_components',
  '.angular', '.output', '.parcel-cache', '.serverless', '.svelte-kit', '.terraform',
  '.vercel', '.vite', 'deriveddata', 'pods', 'release', 'storybook-static',
  'temp', 'tmp', 'obj', 'bin', 'generated', '__generated__',
]);

const SENSITIVE_EXTENSIONS = new Set([
  '.pem', '.key', '.pub', '.p12', '.pfx', '.crt', '.cer', '.der', '.jks', '.keystore',
]);

const BINARY_EXTENSIONS = new Set([
  '.7z', '.a', '.avi', '.bmp', '.class', '.dll', '.dylib', '.eot', '.exe', '.gif',
  '.gz', '.ico', '.jar', '.jpeg', '.jpg', '.mp3', '.mp4', '.o', '.pdf', '.png',
  '.so', '.sqlite', '.sqlite3', '.tar', '.wasm', '.webp', '.woff', '.woff2', '.zip',
]);

const TEXT_EXTENSIONS = new Set([
  '.bash', '.bat', '.bicep', '.c', '.cc', '.cfg', '.clj', '.cmd', '.cmake', '.conf', '.cpp', '.cs',
  '.csproj', '.css', '.cxx', '.dart', '.ex', '.exs', '.fs', '.fsx', '.go', '.graphql',
  '.hcl', '.ipynb',
  '.gql', '.gradle', '.h', '.hh', '.hpp', '.html', '.hxx', '.ini', '.java', '.js',
  '.jsx', '.json', '.kt', '.kts', '.less', '.lock', '.lua', '.m', '.md', '.mdx',
  '.mjs', '.mm', '.php', '.pl', '.prisma', '.properties', '.proto', '.ps1', '.py',
  '.pyi', '.rb', '.rs', '.rst', '.sass', '.scala', '.sc', '.scss', '.sh', '.sql',
  '.sol', '.swift', '.svelte', '.svg', '.tf', '.tfvars', '.toml', '.ts', '.tsx', '.txt',
  '.v', '.vue', '.vy', '.xml', '.yaml', '.yml', '.zsh',
]);

const SAFE_EXTENSIONLESS_FILES = new Set([
  '.dockerignore', '.editorconfig', '.gitattributes', '.gitignore', '.gitmodules',
  '.npmignore', '.prettierignore', '.prettierrc', '.watchmanconfig',
  'cargo.lock', 'cargo.toml', 'changelog', 'codeowners', 'cmakelists.txt',
  'dockerfile', 'gemfile', 'gemfile.lock', 'go.mod', 'go.sum', 'justfile',
  'license', 'makefile', 'notice', 'pipfile', 'pipfile.lock', 'poetry.lock',
  'procfile', 'readme', 'rakefile', 'requirements.txt',
]);

function basename(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1).toLowerCase();
}

function extension(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot) : '';
}

function isSensitivePath(path: string): boolean {
  const lower = path.toLowerCase();
  const name = basename(lower);
  const components = lower.split('/');
  if (components.some((part) => SENSITIVE_COMPONENTS.has(part))) return true;
  if (/^\.env(?:$|[._-])/.test(name)) return true;
  if (/^(?:secret|secrets|credential|credentials|password|passwd|token|access[_-]?token|refresh[_-]?token|client[_-]?secret|api[_-]?key)(?:[._-].*)?$/.test(name)) return true;
  if ([
    '.git-credentials', '.my.cnf', '.netrc', '.npmrc', '.pgpass', '.pypirc',
    'application_default_credentials.json', 'credentials', 'credentials.json',
    'credentials.yml', 'credentials.yaml', 'credentials.yml.enc', 'kubeconfig',
    'secrets.json', 'secrets.yml', 'secrets.yaml', 'secret.yml', 'secret.yaml',
    'terraform.tfstate', 'terraform.tfstate.backup', 'vault.yml', 'vault.yaml',
  ].includes(name)) return true;
  if (/^(?:id_rsa|id_ed25519|id_ecdsa|id_dsa)(?:\.|$)/.test(name)) return true;
  if (/^(?:service[-_]account|firebase-adminsdk).+\.json$/.test(name)) return true;
  return SENSITIVE_EXTENSIONS.has(extension(name));
}

function isGeneratedPath(path: string): boolean {
  const lower = path.toLowerCase();
  const name = basename(lower);
  return lower.split('/').some((part) => GENERATED_COMPONENTS.has(part)) ||
    name.endsWith('.min.js') || name.endsWith('.min.css') || name.endsWith('.map') ||
    name.endsWith('.tsbuildinfo') || /(?:^|[._-])generated(?:[._-]|$)/.test(name) ||
    /\.pb\.(?:go|ts|js)$/.test(name);
}

export function classifySourceFile(entry: GitHubTreeEntry): SourceFileDecision {
  const path = entry.path;
  if (
    path.length === 0 || path.length > 1_024 || path.startsWith('/') ||
    path.includes('\\') || path.includes('\0') ||
    path.split('/').some((part) => part === '' || part === '.' || part === '..')
  ) return { eligible: false, reason: 'invalid_path' };
  if (isSensitivePath(path)) return { eligible: false, reason: 'sensitive_path' };
  if (isGeneratedPath(path)) return { eligible: false, reason: 'generated' };
  if (entry.type === 'commit') return { eligible: false, reason: 'submodule' };
  if (entry.mode === '120000') return { eligible: false, reason: 'symlink' };
  if (entry.type !== 'blob') return { eligible: false, reason: 'unsupported_type' };
  if (entry.mode !== '100644' && entry.mode !== '100755') {
    return { eligible: false, reason: 'unsupported_mode' };
  }
  if (entry.size !== null && entry.size > MAX_SOURCE_FILE_BYTES) {
    return { eligible: false, reason: 'too_large' };
  }

  const name = basename(path);
  const ext = extension(name);
  if (BINARY_EXTENSIONS.has(ext)) return { eligible: false, reason: 'unsupported_type' };
  if (SAFE_EXTENSIONLESS_FILES.has(name)) return { eligible: true };
  if (TEXT_EXTENSIONS.has(ext)) return { eligible: true };
  if (name.startsWith('readme.') || name.startsWith('license.') || name.startsWith('changelog.')) {
    return { eligible: true };
  }
  if (name.startsWith('.')) {
    const dotfileExt = extension(name);
    if (TEXT_EXTENSIONS.has(dotfileExt)) return { eligible: true };
  }
  return { eligible: false, reason: 'unsupported_type' };
}

export interface GitHubBlobContent {
  content: string;
  encoding: string;
  size: number;
}

export type DecodedBlob =
  | { kind: 'text'; bytes: Buffer; text: string }
  | { kind: 'binary' };

export function decodeGitHubBlob(blob: GitHubBlobContent, expectedSize: number | null): DecodedBlob {
  if (blob.encoding !== 'base64' || !Number.isSafeInteger(blob.size) || blob.size < 0) {
    throw new GitHubIntegrationError('invalid_response');
  }
  if (blob.size > MAX_SOURCE_FILE_BYTES || (expectedSize !== null && expectedSize !== blob.size)) {
    throw new GitHubIntegrationError('invalid_response');
  }

  const compact = blob.content.replace(/\s/g, '');
  if (
    compact.length % 4 !== 0 ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(compact)
  ) throw new GitHubIntegrationError('invalid_response');

  const bytes = Buffer.from(compact, 'base64');
  if (bytes.length !== blob.size || bytes.toString('base64') !== compact) {
    bytes.fill(0);
    throw new GitHubIntegrationError('invalid_response');
  }
  if (bytes.includes(0)) {
    bytes.fill(0);
    return { kind: 'binary' };
  }

  let controlBytes = 0;
  for (const byte of bytes) {
    if (byte < 0x09 || (byte > 0x0d && byte < 0x20)) controlBytes += 1;
  }
  if (controlBytes > Math.max(2, Math.floor(bytes.length * 0.01))) {
    bytes.fill(0);
    return { kind: 'binary' };
  }

  try {
    return { kind: 'text', bytes, text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
  } catch {
    bytes.fill(0);
    return { kind: 'binary' };
  }
}

const SECRET_PATTERNS = [
  /-----BEGIN (?:(?:RSA|EC|OPENSSH|DSA|ENCRYPTED) )?PRIVATE KEY-----/i,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/,
  /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{40,}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{20,}\b/,
  /\bAIza[0-9A-Za-z_-]{35}\b/,
  /\b(?:sk|rk)_live_[0-9A-Za-z]{16,}\b/,
  /\bnpm_[A-Za-z0-9]{30,}\b/,
  /\bsk-ant-[A-Za-z0-9_-]{20,}\b/,
  /\b(?:ya29\.[A-Za-z0-9_-]{30,}|1\/\/0\.[A-Za-z0-9_-]{30,})\b/,
  /\bBearer\s+[A-Za-z0-9._~+/-]{20,}={0,2}/i,
  /\b(?:SG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}|key-[A-Za-z0-9]{32,})\b/,
  /\b(?:ghr|glpat|gloas|glrt)-[A-Za-z0-9_-]{20,}\b/,
  /\b(?:dckr_pat|dckr)(?:_[A-Za-z0-9_-]{20,})\b/,
  /-----BEGIN CERTIFICATE-----/i,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
  /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?):\/\/[^\s/:]+:[^\s/@]+@/i,
];

const CREDENTIAL_ASSIGNMENT = /\b[A-Za-z0-9_]*(?:api[_-]?key|access[_-]?key|secret|password|passwd|token|credential|private[_-]?key|client[_-]?secret)[A-Za-z0-9_]*\b\s*[:=]\s*["'`]?([A-Za-z0-9_+/.=-]{16,})/gi;

function shannonEntropy(value: string): number {
  const counts = new Map<string, number>();
  for (const character of value) counts.set(character, (counts.get(character) ?? 0) + 1);
  let entropy = 0;
  for (const count of counts.values()) {
    const probability = count / value.length;
    entropy -= probability * Math.log2(probability);
  }
  return entropy;
}

function isCredentialReference(value: string): boolean {
  return /^(?:process\.env\.[A-Za-z_][A-Za-z0-9_]*|process\[['"`][A-Za-z_][A-Za-z0-9_]*['"`]\]|env\([A-Za-z_][A-Za-z0-9_]*\)|os\.environ(?:\.get)?|system\.getenv|\$\{[A-Za-z_][A-Za-z0-9_]*\})/i.test(value);
}

export function containsLikelySecret(text: string): boolean {
  if (SECRET_PATTERNS.some((pattern) => pattern.test(text))) return true;
  for (const match of text.matchAll(CREDENTIAL_ASSIGNMENT)) {
    const value = match[1];
    if (
      value && !isCredentialReference(value) &&
      (value.length >= 16 || (value.length >= 12 && shannonEntropy(value) >= 3.5))
    ) return true;
  }
  return false;
}
