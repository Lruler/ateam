import { describe, expect, it } from 'vitest';
import { classifyPreviewFile, isPreviewFilePath } from '../src/preview-file.js';

describe('right-pane file preview', () => {
  it.each([
    ['page.html', 'application/octet-stream', 'html'],
    ['page.html', 'text/plain', 'text'],
    ['notes.md', '', 'markdown'],
    ['component.tsx', '', 'text'],
    ['photo.webp', '', 'image'],
    ['photo.svg', 'image/svg+xml; charset=UTF-8', 'image'],
  ])('classifies %s using the selected file type', (filename, mime, kind) => {
    expect(classifyPreviewFile(filename, mime)?.kind).toBe(kind);
  });

  it('keeps formats without a renderer on their existing file route', () => {
    expect(classifyPreviewFile('document.pdf', 'application/pdf')).toBeNull();
    expect(classifyPreviewFile('archive.zip', 'application/zip')).toBeNull();
    expect(classifyPreviewFile('install.dmg')).toBeNull();
    expect(classifyPreviewFile('sample.constructor')).toBeNull();
  });

  it('recognizes absolute paths as picker suggestions', () => {
    expect(isPreviewFilePath('/Users/done/example/index.html')).toBe(true);
    expect(isPreviewFilePath('C:\\Users\\done\\file.md')).toBe(true);
    expect(isPreviewFilePath('//host/share/file.html')).toBe(false);
    expect(isPreviewFilePath('file:///tmp/page.html')).toBe(false);
    expect(isPreviewFilePath('python3 demo.py')).toBe(false);
  });
});
