'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createStaticNoscriptPlugin, stripStaticNoscript } = require('../lib/staticnoscript');

const BLOCK = '<noscript data-stage-rage-static="1"><h1>StageRage</h1><p>Home text</p></noscript>';
const page = `<html><body>${BLOCK}<div id="root"><h1>Toolkit</h1></div><noscript>other</noscript></body></html>`;

test('an inner page loses the marked block and nothing else', () => {
  const out = stripStaticNoscript(page, 'https://stagerage.online/toolkit/patch');
  assert.ok(!out.includes('data-stage-rage-static') && !out.includes('Home text'));
  assert.ok(out.includes('<h1>Toolkit</h1>') && out.includes('<noscript>other</noscript>'), 'the page and other noscript tags stay');
  assert.equal((out.match(/<h1/g) || []).length, 1, 'one H1 is left');
});

test('the home page keeps its block, with or without a query', () => {
  assert.equal(stripStaticNoscript(page, 'https://stagerage.online/'), page);
  assert.equal(stripStaticNoscript(page, 'https://stagerage.online/?utm=x'), page);
});

test('a page without the block, a non-string and a bad URL are returned as they are', () => {
  assert.equal(stripStaticNoscript('<p>x</p>', 'https://a/b'), '<p>x</p>');
  assert.equal(stripStaticNoscript(undefined, 'https://a/b'), undefined);
  assert.equal(stripStaticNoscript(page, 'not a url'), page);
});

test('the plugin changes only the HTML content, always calls next, and never throws', () => {
  const plugin = createStaticNoscriptPlugin();
  const html = { prerender: { renderType: 'html', url: 'https://stagerage.online/forum', content: page } };
  let called = 0; plugin.beforeSend(html, {}, () => { called += 1; });
  assert.ok(!html.prerender.content.includes('data-stage-rage-static') && called === 1);
  const png = { prerender: { renderType: 'png', url: 'https://stagerage.online/forum', content: page } };
  plugin.beforeSend(png, {}, () => { called += 1; });
  assert.equal(png.prerender.content, page, 'only an HTML answer is touched');
  plugin.beforeSend({}, {}, () => { called += 1; });
  plugin.beforeSend({ get prerender() { throw new Error('boom'); } }, {}, () => { called += 1; });
  assert.equal(called, 4, 'next is always called');
});

test('an unclosed or hostile block cannot make the pattern run away', () => {
  const evil = `<noscript data-stage-rage-static>${'<'.repeat(200000)}`;
  const t = Date.now();
  stripStaticNoscript(evil, 'https://a/b');
  assert.ok(Date.now() - t < 1000, 'linear time');
});
