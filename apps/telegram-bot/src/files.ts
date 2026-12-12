import type { Api } from 'grammy';
import type { FileLoader } from '@paychi/core';

const MIME_BY_EXT: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', pdf: 'application/pdf' };
const MAX_BYTES = 20 * 1024 * 1024; // Bot API download limit

/** Downloads a file we stored as "photo:<file_id>" / "document:<file_id>". */
export function telegramFileLoader(api: Api, token: string): FileLoader {
  return async fileRef => {
    const [, fileId] = fileRef.split(':', 2);
    if (!fileId) return null;
    const file = await api.getFile(fileId);
    if (!file.file_path || (file.file_size ?? 0) > MAX_BYTES) return null;
    const mime = MIME_BY_EXT[file.file_path.split('.').pop()?.toLowerCase() ?? ''];
    if (!mime) return null;
    const res = await fetch(`https://api.telegram.org/file/bot${token}/${file.file_path}`, { signal: AbortSignal.timeout(30_000) });
    if (!res.ok) return null;
    return { bytes: Buffer.from(await res.arrayBuffer()), mime };
  };
}
