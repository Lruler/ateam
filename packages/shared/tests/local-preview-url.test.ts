import { describe, expect, it } from 'vitest';
import { parseLocalPreviewUrl } from '../src/local-preview-url.js';

describe('local preview addresses', () => {
  it.each([
    'http://127.0.0.1:8765/index.html?theme=light#todos',
    'https://localhost:5173/',
    'http://[::1]:3000/dashboard',
  ])('accepts a canonical loopback URL with page coordinates: %s', (address) => {
    expect(parseLocalPreviewUrl(address)?.href).toBe(address);
  });

  it.each([
    'https://example.com:8765/',
    'http://localhost.example.com:8765/',
    'http://localhost@host.test:8765/',
    'http://user@localhost:8765/',
    'http://0x7f000001:8765/',
    'http://127.0.0.1:0/',
    'http://127.0.0.1:65536/',
    'http://127.0.0.1:8765/\nnext',
    'file:///tmp/index.html',
    'ws://localhost:8765/',
    'localhost:8765',
    null,
  ])('rejects unsupported or ambiguous input: %s', (address) => {
    expect(parseLocalPreviewUrl(address)).toBeNull();
  });
});
