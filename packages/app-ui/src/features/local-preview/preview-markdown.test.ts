import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PreviewMarkdown } from './preview-markdown';

describe('file Markdown in the right pane', () => {
  it('renders document markup without loading images or activating chat references', () => {
    const text =
      '# Delivery\n\n![Diagram](https://example.test/diagram.png)\n\n' +
      '<img src="https://example.test/pixel.png">\n\n' +
      '[Project](https://example.test) @frontend #task:123\n\n' +
      '| File | State |\n| --- | --- |\n| index.html | Ready |';
    const html = renderToStaticMarkup(createElement(PreviewMarkdown, { text }));
    expect(html).toContain('<h1>Delivery</h1>');
    expect(html).toContain('<table>');
    expect(html).toContain('Diagram');
    expect(html).toContain('@frontend #task:123');
    expect(html).not.toMatch(/<img|href=|example\.test|data-task-ref=/);
  });
});
