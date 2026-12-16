import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { GitHubIntegrationError } from './github.errors.js';

export const SOURCE_ENCRYPTION_KEY_VERSION = 'v1';

export interface EncryptedSourceContent {
  ciphertext: Buffer;
  iv: Buffer;
  authTag: Buffer;
  encryptionKeyVersion: string;
  contentHashSha256: string;
}

function encryptionKey(): Buffer {
  const encoded = process.env['GITHUB_SOURCE_ENCRYPTION_KEY']?.trim();
  if (!encoded) throw new GitHubIntegrationError('source_encryption_unconfigured');

  const key = Buffer.from(encoded, 'base64');
  if (key.length !== 32 || key.toString('base64') !== encoded) {
    throw new GitHubIntegrationError('source_encryption_unconfigured');
  }
  return key;
}

export function assertSourceEncryptionConfigured(): void {
  encryptionKey().fill(0);
}

export function sha256SourceContent(content: Buffer): string {
  return createHash('sha256').update(content).digest('hex');
}

export function encryptSourceContent(
  repositoryId: string,
  blobSha: string,
  content: Buffer,
): EncryptedSourceContent {
  const iv = randomBytes(12);
  const key = encryptionKey();
  try {
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from(`${repositoryId}\0${blobSha}`, 'utf8'));
    const ciphertext = Buffer.concat([cipher.update(content), cipher.final()]);
    return {
      ciphertext,
      iv,
      authTag: cipher.getAuthTag(),
      encryptionKeyVersion: SOURCE_ENCRYPTION_KEY_VERSION,
      contentHashSha256: sha256SourceContent(content),
    };
  } finally {
    key.fill(0);
  }
}

export function decryptSourceContent(
  repositoryId: string,
  blobSha: string,
  encrypted: {
    ciphertext: Uint8Array;
    iv: Uint8Array;
    authTag: Uint8Array;
    encryptionKeyVersion: string | null;
  },
): Buffer {
  if (encrypted.encryptionKeyVersion !== SOURCE_ENCRYPTION_KEY_VERSION) {
    throw new GitHubIntegrationError('source_decryption_failed');
  }
  let key: Buffer | undefined;
  try {
    key = encryptionKey();
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(encrypted.iv));
    decipher.setAAD(Buffer.from(`${repositoryId}\0${blobSha}`, 'utf8'));
    decipher.setAuthTag(Buffer.from(encrypted.authTag));
    return Buffer.concat([
      decipher.update(Buffer.from(encrypted.ciphertext)),
      decipher.final(),
    ]);
  } catch {
    throw new GitHubIntegrationError('source_decryption_failed');
  } finally {
    key?.fill(0);
  }
}
