import { excerptOf, htmlToText, sanitizePostHtml, slugFromTitle } from './text.js';

describe('post slugs', () => {
  it.each([
    ['Жаңы окуу жылы 2026!', 'zhangy-okuu-zhyly-2026'],
    ['Олимпиада по математике', 'olimpiada-po-matematike'],
    ['Үй тапшырмасы — өзгөрүүлөр', 'uy-tapshyrmasy-ozgoruulor'],
    ['Hello, World', 'hello-world'],
    ['Café crème', 'cafe-creme'],
    ['🎉🎉', ''],
  ])('%s → %s', (title, slug) => expect(slugFromTitle(title)).toBe(slug));

  it('stays short and never ends with a dash', () => {
    const s = slugFromTitle('a '.repeat(100));
    expect(s.length).toBeLessThanOrEqual(60);
    expect(s.endsWith('-')).toBe(false);
  });
});

describe('post text', () => {
  it('turns HTML into plain text', () => {
    expect(htmlToText('<h2>Title</h2><p>One &amp; <strong>two</strong></p><ul><li>three</li></ul>')).toBe(
      'Title One & two three',
    );
  });

  it('cuts excerpts at a word', () => {
    expect(excerptOf('short')).toBe('short');
    const long = 'word '.repeat(100);
    const e = excerptOf(long, 50);
    expect(e.endsWith('word…')).toBe(true);
    expect(e.length).toBeLessThanOrEqual(51);
  });
});

describe('post HTML sanitizing', () => {
  const own = (src: string) => src.startsWith('/uploads/schools/abc/');

  it('keeps what the editor makes', () => {
    const html = '<h2>A</h2><p><strong>b</strong> <em>c</em> <u>d</u> <s>e</s></p><ul><li>f</li></ul><ol><li>g</li></ol><blockquote><p>h</p></blockquote><hr>';
    expect(sanitizePostHtml(html, own)).toBe(html.replace('<hr>', '<hr />'));
  });

  it('removes scripts, event handlers, styles and unknown tags', () => {
    const out = sanitizePostHtml(
      '<p onclick="x()" style="color:red">hi<script>alert(1)</script></p><iframe src="https://evil"></iframe><div>text</div>',
      own,
    );
    expect(out).toBe('<p>hi</p>text');
  });

  it('opens links safely and drops javascript: links', () => {
    expect(sanitizePostHtml('<a href="https://x.kg" target="_self">x</a>', own)).toBe(
      '<a href="https://x.kg" target="_blank" rel="noopener noreferrer nofollow">x</a>',
    );
    expect(sanitizePostHtml('<a href="javascript:alert(1)">x</a>', own)).not.toContain('javascript');
  });

  it("keeps only the school's own images", () => {
    expect(sanitizePostHtml('<img src="/uploads/schools/abc/1.webp" alt="a" onerror="x()">', own)).toBe(
      '<img src="/uploads/schools/abc/1.webp" alt="a" />',
    );
    expect(sanitizePostHtml('<img src="https://evil.com/track.gif">', own)).toBe('');
    expect(sanitizePostHtml('<img src="/uploads/schools/other/1.webp">', own)).toBe('');
  });

  it('maps headings the editor lacks', () => {
    expect(sanitizePostHtml('<h1>a</h1><h4>b</h4><b>c</b>', own)).toBe('<h2>a</h2><h3>b</h3><strong>c</strong>');
  });
});
