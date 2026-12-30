import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import { Markdown } from '../../packages/dashboard/src/Markdown'

const html = (text: string) => renderToStaticMarkup(createElement(Markdown, { text })).replace(/^<div class="md" dir="auto">|<\/div>$/g, '')

const item = (mark: string, text: string, depth = 0) => `<li${depth ? ` style="margin-left:${depth * 1.3}em"` : ''}><span>${mark}</span><div>${text}</div></li>`

test('the usual signs become real formatting', () => {
  expect(html('**Yes.** Use `npm test` now.')).toBe('<p><b>Yes.</b> Use <code>npm test</code> now.</p>')
  expect(html('Two things:\n- one\n- **two**\n  more')).toBe(`<p>Two things:</p><ul>${item('•', 'one')}${item('•', '<b>two</b> more')}</ul>`)
  expect(html('## Title\ntext')).toBe('<h4>Title</h4><p>text</p>')
  expect(html('```ts\nconst a = "**x**"\n```')).toBe('<pre>const a = &quot;**x**&quot;</pre>')
  expect(html('| A | B |\n|---|---|\n| 1 | 2 |')).toContain('<th>A</th><th>B</th></tr><tr><td>1</td><td>2</td>')
})

test('choices keep the numbers that Claude wrote', () => {
  expect(html('1. Use X\n   - fast\n   - cheap\n2. Use Y')).toBe(`<ul>${item('1.', 'Use X')}${item('•', 'fast', 1)}${item('•', 'cheap', 1)}${item('2.', 'Use Y')}</ul>`)
  expect(html('- note\n\n3. c\n4. d')).toBe(`<ul>${item('•', 'note')}</ul><ul>${item('3.', 'c')}${item('4.', 'd')}</ul>`)
})

test('commands, paths and sums keep their stars', () => {
  for (const text of ['rm -rf build/*.o dist/*.js', 'web/**/*.ts and server/**/*.ts', '2 * 3 * 4', 'a ** b ** c']) expect(html(text)).toBe(`<p>${text}</p>`)
})

test('very long text does not stop the page', () => {
  const start = performance.now()
  expect(html('# a\n'.repeat(20_000)).length).toBeGreaterThan(100_000)
  html('['.repeat(20_000)); html('**a '.repeat(10_000)); html('`'.repeat(20_000))
  expect(performance.now() - start).toBeLessThan(5000)
})

test('text from an agent cannot add code or a dangerous link', () => {
  expect(html('<script>alert(1)</script> [go](javascript:alert(1))')).not.toMatch(/<script|<a /)
  expect(html('[docs](https://example.com/a)')).toBe('<p><a href="https://example.com/a" title="https://example.com/a" target="_blank" rel="noreferrer">docs</a></p>')
})
