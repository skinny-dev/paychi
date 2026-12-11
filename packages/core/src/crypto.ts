import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * Encrypts customer credentials at rest with AES-256-GCM.
 * The key comes from PAYCHI_ENCRYPTION_KEY (32 bytes, base64) and never
 * touches the database. Rotate by adding a new version and re-encrypting.
 */
export class SecretBox {
  private readonly key: Buffer;
  constructor(keyBase64: string, readonly keyVersion = 1) {
    const key = Buffer.from(keyBase64, 'base64');
    if (key.length !== 32) throw new Error('PAYCHI_ENCRYPTION_KEY must be 32 bytes, base64-encoded');
    this.key = key;
  }

  static generateKey(): string {
    return randomBytes(32).toString('base64');
  }

  encrypt(plaintext: string, aad: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(Buffer.from(aad));
    const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    return ['v' + this.keyVersion, iv.toString('base64'), cipher.getAuthTag().toString('base64'), body.toString('base64')].join('.');
  }

  decrypt(payload: string, aad: string): string {
    const [, iv, tag, body] = payload.split('.');
    if (!iv || !tag || !body) throw new Error('Malformed secret payload');
    const decipher = createDecipheriv('aes-256-gcm', this.key, Buffer.from(iv, 'base64'));
    decipher.setAAD(Buffer.from(aad));
    decipher.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(body, 'base64')), decipher.final()]).toString('utf8');
  }
}
