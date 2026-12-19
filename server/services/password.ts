import { timed } from '../lib/timing.ts';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';

const BCRYPT_COST = 12;

function bcryptInput(password: string): string {
  return crypto.createHash('sha256').update(password, 'utf8').digest('base64');
}

export async function hashPassword(password: string): Promise<string> {
  const hash = await timed('password', () => bcrypt.hash(bcryptInput(password), BCRYPT_COST));
  return `$bcrypt-sha256$${hash}`;
}

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  if (storedHash.startsWith('$bcrypt-sha256$')) {
    return timed('password', () => bcrypt.compare(bcryptInput(password), storedHash.slice('$bcrypt-sha256$'.length)));
  }
  return timed('password', () => bcrypt.compare(password, storedHash));
}

export async function needsPasswordRehash(storedHash: string): Promise<boolean> {
  if (!storedHash.startsWith('$bcrypt-sha256$')) return true;
  return bcrypt.getRounds(storedHash.slice('$bcrypt-sha256$'.length)) < BCRYPT_COST;
}

export function isAcceptablePasswordLength(password: string): boolean {
  const bytes = Buffer.byteLength(password, 'utf8');
  return bytes >= 12 && bytes <= 1024;
}
