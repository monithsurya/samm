import type { OnApplicationBootstrap } from '@nestjs/common';
import type { MnemaMcpClient, MnemaToolSchemaInspection } from './mnema.mcp-client.js';

const SECRET_KEY_PATTERN = /(?:secret|password|credential|authorization|api[_-]?key|token)/i;
const SECRET_VALUE_PATTERNS = [
  /mnema_api_[A-Za-z0-9_-]{8,}/gi,
  /Bearer\s+[A-Za-z0-9._~+/-]{12,}/gi,
  /(?:sk|rk|pk|ghp|github_pat)_[A-Za-z0-9_-]{16,}/gi,
];

function scrubSecretLikeStrings(value: string): string {
  return SECRET_VALUE_PATTERNS.reduce(
    (text, pattern) => text.replace(pattern, '[REDACTED]'),
    value,
  );
}

function safeSchemaForLog(value: unknown, parentSecretField = false, key = ''): unknown {
  if (typeof value === 'string') {
    return parentSecretField && ['default', 'example', 'examples', 'const'].includes(key.toLowerCase())
      ? '[REDACTED]'
      : scrubSecretLikeStrings(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => safeSchemaForLog(item, parentSecretField, key));
  }
  if (typeof value !== 'object' || value === null) return value;

  const objectValue = value as Record<string, unknown>;
  const safe: Record<string, unknown> = {};
  for (const [childKey, childValue] of Object.entries(objectValue)) {
    const secretField = parentSecretField || SECRET_KEY_PATTERN.test(childKey);
    if (parentSecretField && ['default', 'example', 'examples', 'const', 'description', 'title'].includes(childKey.toLowerCase())) {
      safe[childKey] = '[REDACTED]';
    } else {
      safe[childKey] = safeSchemaForLog(childValue, secretField, childKey);
    }
  }
  return safe;
}

function safeCategory(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'category' in error) {
    const category = error.category;
    if (typeof category === 'string' && /^[a-z0-9_-]{1,80}$/i.test(category)) return category;
  }
  if (typeof error === 'object' && error !== null && 'kind' in error) {
    const kind = error.kind;
    if (typeof kind === 'string' && /^[a-z0-9_-]{1,80}$/i.test(kind)) return kind;
  }
  return 'unexpected_error';
}

export class MnemaToolDiscoveryStartup implements OnApplicationBootstrap {
  private readonly client: MnemaMcpClient;
  private invoked = false;

  constructor(client: MnemaMcpClient) {
    this.client = client;
  }

  async onApplicationBootstrap(): Promise<void> {
    if (this.invoked || process.env['MNEMA_DISCOVER_TOOLS_ON_START'] !== 'true') return;
    this.invoked = true;

    void this.client.inspectProjectToolSchemasOnce().then((inspection) => {
      console.log(JSON.stringify(discoveryLogRecord(inspection)));
    }).catch((error: unknown) => {
      console.log(`Mnema tool discovery failed: ${safeCategory(error)}`);
    });
  }
}

export function discoveryLogRecord(inspection: MnemaToolSchemaInspection): Record<string, unknown> {
  return {
    message: 'Mnema tool schemas discovered',
    tools: inspection.tools.map((tool) => ({
      name: tool.name,
      inputSchema: safeSchemaForLog(tool.inputSchema),
      ...(tool.outputSchema !== undefined
        ? { outputSchema: safeSchemaForLog(tool.outputSchema) }
        : {}),
    })),
    nextCursorExists: inspection.nextCursorExists,
  };
}
