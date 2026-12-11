import { randomInt } from 'node:crypto';

// No 0/O/1/I/L so references are easy to read out loud or type.
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

export function newOrderRef(): string {
  let s = '';
  for (let i = 0; i < 6; i++) s += ALPHABET[randomInt(ALPHABET.length)];
  return 'PC-' + s;
}

export function normalizeRef(input: string): string {
  const s = input.trim().toUpperCase().replace(/\s+/g, '');
  return s.startsWith('PC-') ? s : 'PC-' + s.replace(/^PC/, '');
}
