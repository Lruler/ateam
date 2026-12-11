import type {
  LocalPreviewCapability,
  LocalWorkbenchCapability,
  PickedPreviewFile,
} from '@silverhand/client';
import { classifyPreviewFile, PREVIEW_FILE_BYTE_LIMIT } from '@silverhand/shared';
import { fetchAttachmentBytes } from '@/lib/api';

type Attachment = { id: string; filename: string; content_type: string; size: number };

export type PreviewFileSource =
  | { kind: 'file'; file: PickedPreviewFile }
  | { kind: 'attachment'; attachment: Attachment }
  | { kind: 'folder'; folderId: string; relativePath: string; filename: string; path: string };

export type PreviewFileContent =
  | { kind: 'html' | 'markdown' | 'text'; text: string }
  | { kind: 'image'; blob: Blob };

export type PreviewFileResult =
  | { state: 'ready'; content: PreviewFileContent }
  | { state: 'failed'; reason?: 'size' | 'format' };

export function previewFilename(source: PreviewFileSource): string {
  if (source.kind === 'file') return source.file.filename;
  return source.kind === 'attachment' ? source.attachment.filename : source.filename;
}

export function previewSourceLocation(source: PreviewFileSource): string {
  if (source.kind === 'file') return source.file.path;
  return source.kind === 'folder' ? source.path : source.attachment.filename;
}

export async function readPreviewSource(
  capability: LocalPreviewCapability,
  workbench: LocalWorkbenchCapability | undefined,
  source: PreviewFileSource,
): Promise<PreviewFileResult> {
  let bytes: Uint8Array;
  let name = previewFilename(source);
  let mime: string | null = null;
  if (source.kind === 'attachment') {
    if (source.attachment.size > PREVIEW_FILE_BYTE_LIMIT)
      return { state: 'failed', reason: 'size' };
    const fetched = await fetchAttachmentBytes(source.attachment.id);
    bytes = fetched.bytes;
    name = fetched.filename ?? name;
    mime = fetched.contentType || source.attachment.content_type;
  } else if (source.kind === 'folder' && workbench) {
    const file = await workbench.readFile(source.folderId, source.relativePath);
    if (file.kind === 'size') return { state: 'failed', reason: 'size' };
    bytes = file.bytes;
  } else if (source.kind === 'file') {
    bytes = await capability.readFile(source.file.token);
  } else {
    return { state: 'failed' };
  }

  if (bytes.byteLength > PREVIEW_FILE_BYTE_LIMIT) return { state: 'failed', reason: 'size' };
  const type = classifyPreviewFile(name, mime);
  if (type?.kind === 'image') {
    const blob = new Blob([Uint8Array.from(bytes)], { type: type.mime });
    return { state: 'ready', content: { kind: 'image', blob } };
  }
  try {
    const text = new TextDecoder('utf-8', { fatal: !type }).decode(bytes);
    if (/\u0000/.test(text) || (!type && /[\u0001-\u0008\u000e-\u001f]/.test(text)))
      return { state: 'failed', reason: 'format' };
    return { state: 'ready', content: { kind: type?.kind ?? 'text', text } };
  } catch {
    return { state: 'failed', reason: 'format' };
  }
}
