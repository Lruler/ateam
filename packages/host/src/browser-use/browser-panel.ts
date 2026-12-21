import { createHash } from 'node:crypto';
import type { BrowserPanelCommand } from '@ateam/shared';
import type { Page } from './page.js';
import { checkUrl } from './routing.js';

export async function capture(page: Page, previous?: string, limit = 6 * 1024 * 1024) {
  const { frameTree } = await page.call('Page.getFrameTree');
  checkUrl(frameTree.frame.url);
  const screenshot = async (params: object) => {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        page.call('Page.captureScreenshot', params),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(Error('capture_timeout')), 3500);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  };
  let { data } = await screenshot({
    format: 'jpeg',
    quality: 72,
    fromSurface: true,
  });
  if (data?.length > limit) {
    const { cssVisualViewport: v } = await page.call('Page.getLayoutMetrics');
    const scale = Math.min(0.8, Math.sqrt(limit / data.length) * 0.9);
    ({ data } = await screenshot({
      format: 'jpeg',
      quality: 55,
      fromSurface: true,
      clip: { x: v.pageX, y: v.pageY, width: v.clientWidth, height: v.clientHeight, scale },
    }));
  }
  if (!data || data.length > limit) throw Error('capture_failed');
  const digest = createHash('sha256').update(data).digest('hex');
  return previous === digest ? { digest } : { digest, jpeg: data as string };
}

const codes: Record<string, number> = {
  Backspace: 8,
  Tab: 9,
  Enter: 13,
  Escape: 27,
  ArrowLeft: 37,
  ArrowUp: 38,
  ArrowRight: 39,
  ArrowDown: 40,
  Delete: 46,
};
export async function sendInput(
  page: Page,
  cmd: Extract<BrowserPanelCommand, { type: 'key' | 'pointer' }>,
  valid: () => boolean,
) {
  const { frameTree } = await page.call('Page.getFrameTree');
  checkUrl(frameTree.frame.url);
  if (!valid()) return;
  if (cmd.type === 'key') {
    const key = cmd.key;
    if (cmd.literal || !Object.hasOwn(codes, key)) {
      await page.call('Input.insertText', { text: key });
      return;
    }
    const event = { key, code: key, windowsVirtualKeyCode: codes[key] };
    await page.call('Input.dispatchKeyEvent', {
      ...event,
      type: 'keyDown',
      ...(key === 'Enter' ? { text: '\r' } : {}),
    });
    if (valid()) await page.call('Input.dispatchKeyEvent', { ...event, type: 'keyUp' });
    return;
  }
  const {
    cssVisualViewport: { clientWidth, clientHeight },
  } = await page.call('Page.getLayoutMetrics');
  const point = { x: cmd.x * clientWidth, y: cmd.y * clientHeight };
  if (!valid()) return;
  if (cmd.deltaY !== undefined) {
    await page.call('Input.dispatchMouseEvent', {
      ...point,
      type: 'mouseWheel',
      deltaX: 0,
      deltaY: cmd.deltaY,
    });
    return;
  }
  const click = { ...point, button: 'left', clickCount: 1 };
  await page.call('Input.dispatchMouseEvent', { ...click, type: 'mousePressed', buttons: 1 });
  if (valid())
    await page.call('Input.dispatchMouseEvent', { ...click, type: 'mouseReleased', buttons: 0 });
}
