import { extOfFilename, isGenericMimeHint, mimeFromFilename } from './mime.js';

export const PREVIEW_FILE_BYTE_LIMIT = 16 * 1024 * 1024;

const SOURCE_EXTENSIONS = new Set([
  'css',
  'go',
  'java',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'py',
  'rs',
  'sh',
  'sql',
  'toml',
  'ts',
  'tsx',
  'xml',
  'yaml',
  'yml',
]);

export type PreviewFileKind = 'html' | 'markdown' | 'text' | 'image';

export function classifyPreviewFile(
  filename: string,
  contentType?: string | null,
): { kind: PreviewFileKind; mime: string } | null {
  const supplied = contentType?.split(';', 1)[0]?.trim().toLowerCase();
  const mime = !isGenericMimeHint(supplied) ? supplied : mimeFromFilename(filename);
  if (mime === 'text/html') return { kind: 'html', mime };
  if (mime === 'text/markdown') return { kind: 'markdown', mime };
  if (mime?.startsWith('image/')) return { kind: 'image', mime };
  if (
    mime?.startsWith('text/') ||
    mime === 'application/json' ||
    mime === 'application/xml' ||
    mime === 'application/javascript' ||
    mime === 'application/typescript'
  ) {
    return { kind: 'text', mime };
  }
  const extension = extOfFilename(filename);
  return !mime && extension && SOURCE_EXTENSIONS.has(extension)
    ? { kind: 'text', mime: 'text/plain' }
    : null;
}

/** A path in a message can suggest an OS picker location. It never authorizes a read. */
export function isPreviewFilePath(value: string): boolean {
  return (
    value.length <= 1024 &&
    /^(?:\/(?!\/)|[a-z]:[\\/])/i.test(value) &&
    !/[\u0000-\u001f\u007f]/.test(value) &&
    classifyPreviewFile(value.split(/[\\/]/).pop() ?? '') !== null
  );
}
