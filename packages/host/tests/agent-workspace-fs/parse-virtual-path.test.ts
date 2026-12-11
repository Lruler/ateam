import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  parseAndResolveVirtualPath,
  validateVirtualPathShape,
} from '../../src/daemon/agent-workspace-fs/index.js';

/**
 * Unit tests for the segment-shape validator and the realpath resolver
 * (#task:811). These are the same rules the daemon's two new file
 * handlers rely on; the goal is to lock down each defense layer
 * independently so a future refactor can't relax one without breaking
 * a test.
 *
 * Five layers we exercise:
 *   1. Segment-shape validation (empty / `.` / `..` / dotfile / NUL /
 *      backslash / leading or trailing `/`).
 *   2. Per-segment lstat walk (rejects symlinks intermediate or leaf).
 *   3. Realpath boundary (final realpath must stay inside the realpath
 *      of the agent home base).
 *   4. Trailing-separator → empty segment → forbidden.
 *   5. Untyped error coalescing (graceful ENOENT/ENOTDIR vs. anything
 *      else propagates to the caller).
 */

describe('validateVirtualPathShape', () => {
  it('rejects empty path by default', () => {
    expect(validateVirtualPathShape('').ok).toBe(false);
  });

  it('accepts empty path when allowRoot is set', () => {
    const r = validateVirtualPathShape('', { allowRoot: true });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.segments).toEqual([]);
  });

  it('accepts a normal multi-segment path', () => {
    const r = validateVirtualPathShape('notes/work-log.md');
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.segments).toEqual(['notes', 'work-log.md']);
  });

  it.each([
    ['leading slash', '/MEMORY.md'],
    ['trailing slash', 'notes/'],
    ['dot segment', 'notes/./foo.md'],
    ['parent segment at start', '../etc/passwd'],
    ['parent segment in middle', 'notes/../etc/passwd'],
    ['parent segment at end', 'notes/..'],
    ['dotfile leaf', 'notes/.git'],
    ['dotfile intermediate', '.git/config'],
    ['nul byte', 'notes/foo\u0000.md'],
    ['backslash', 'notes\\foo.md'],
    ['empty middle segment', 'notes//foo.md'],
  ])('rejects %s (%s)', (_label, p) => {
    expect(validateVirtualPathShape(p).ok).toBe(false);
  });

  it('rejects non-string input as forbidden_path (defense in depth)', () => {
    // The intent schema already forces a string at the wire boundary,
    // but the helper itself must not assume that — a bypass through a
    // future call site mustn't cause an exception.
    // @ts-expect-error — intentional misuse
    const r = validateVirtualPathShape(42);
    expect(r.ok).toBe(false);
  });
});

describe('parseAndResolveVirtualPath', () => {
  let baseDir = '';
  beforeEach(() => {
    baseDir = mkdtempSync(join(tmpdir(), 'wsfs-base-'));
  });
  afterEach(() => {
    try {
      rmSync(baseDir, { recursive: true, force: true });
    } catch {
      /* best-effort */
    }
  });

  it('resolves a real file under the base', async () => {
    writeFileSync(join(baseDir, 'MEMORY.md'), 'hello');
    const r = await parseAndResolveVirtualPath('MEMORY.md', baseDir);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.lstat.isFile()).toBe(true);
      // The helper realpaths the base before walking, so on macOS
      // `/tmp/...` becomes `/private/tmp/...`. Compare against the
      // realpath of the join target rather than the raw join.
      expect(r.real).toBe(realpathSync(join(baseDir, 'MEMORY.md')));
    }
  });

  it('resolves a nested path through a real intermediate directory', async () => {
    mkdirSync(join(baseDir, 'notes'));
    writeFileSync(join(baseDir, 'notes', 'a.md'), 'note');
    const r = await parseAndResolveVirtualPath('notes/a.md', baseDir);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.lstat.isFile()).toBe(true);
  });

  it('returns not_found for a missing leaf', async () => {
    const r = await parseAndResolveVirtualPath('MEMORY.md', baseDir);
    expect(r).toEqual({ ok: false, code: 'not_found' });
  });

  it('returns not_found for a missing intermediate dir', async () => {
    const r = await parseAndResolveVirtualPath('notes/a.md', baseDir);
    expect(r).toEqual({ ok: false, code: 'not_found' });
  });

  it('returns not_found when an intermediate is a file (not a dir)', async () => {
    writeFileSync(join(baseDir, 'notes'), 'oops, a file');
    const r = await parseAndResolveVirtualPath('notes/a.md', baseDir);
    expect(r).toEqual({ ok: false, code: 'not_found' });
  });

  it('refuses a leaf symlink even when the target is inside the base', async () => {
    writeFileSync(join(baseDir, 'real.md'), 'real');
    symlinkSync(join(baseDir, 'real.md'), join(baseDir, 'link.md'));
    const r = await parseAndResolveVirtualPath('link.md', baseDir);
    expect(r).toEqual({ ok: false, code: 'forbidden_path' });
  });

  it('refuses an intermediate symlink even when the leaf is inside the base', async () => {
    // baseDir/real-notes/inner.md exists; baseDir/notes -> real-notes.
    // A leaf-only check would let `notes/inner.md` through; per-segment
    // lstat walk catches the intermediate symlink.
    mkdirSync(join(baseDir, 'real-notes'));
    writeFileSync(join(baseDir, 'real-notes', 'inner.md'), 'inner');
    symlinkSync(join(baseDir, 'real-notes'), join(baseDir, 'notes'));
    const r = await parseAndResolveVirtualPath('notes/inner.md', baseDir);
    expect(r).toEqual({ ok: false, code: 'forbidden_path' });
  });

  it('refuses a symlink whose target escapes the base', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'wsfs-outside-'));
    try {
      writeFileSync(join(outside, 'secret'), 'oops');
      symlinkSync(join(outside, 'secret'), join(baseDir, 'leak'));
      const r = await parseAndResolveVirtualPath('leak', baseDir);
      // The lstat walk catches it as a symlink; we never even get to
      // the realpath boundary check.
      expect(r).toEqual({ ok: false, code: 'forbidden_path' });
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('rejects shape-bad input as forbidden_path before any I/O', async () => {
    // No fs setup at all — these never touch disk.
    for (const p of ['../etc/passwd', '/etc/passwd', '.', '..', 'notes/../x']) {
      const r = await parseAndResolveVirtualPath(p, baseDir);
      expect(r).toEqual({ ok: false, code: 'forbidden_path' });
    }
  });

  it('returns not_found when the base dir itself does not exist', async () => {
    const missing = join(baseDir, 'nope');
    const r = await parseAndResolveVirtualPath('MEMORY.md', missing);
    expect(r).toEqual({ ok: false, code: 'not_found' });
  });

  it('refuses when the base dir itself is a symlink (root-symlink rejection)', async () => {
    // Cindy round-1 P1 #2 — pre-fix, `parseAndResolveVirtualPath` did
    // `fs.realpath(baseDir)` directly, which silently followed a
    // symlink at the agent home dir and trusted the target as the
    // base. Now it lstat()s first and refuses.
    const target = mkdtempSync(join(tmpdir(), 'wsfs-target-'));
    try {
      writeFileSync(join(target, 'MEMORY.md'), 'leak');
      const linkBase = join(baseDir, 'link-as-base');
      symlinkSync(target, linkBase);
      const r = await parseAndResolveVirtualPath('MEMORY.md', linkBase);
      expect(r).toEqual({ ok: false, code: 'forbidden_path' });
    } finally {
      rmSync(target, { recursive: true, force: true });
    }
  });

  it('accepts the empty path as the base when allowRoot is set', async () => {
    const r = await parseAndResolveVirtualPath('', baseDir, {
      allowRoot: true,
    });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.lstat.isDirectory()).toBe(true);
  });
});
