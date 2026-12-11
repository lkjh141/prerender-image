'use strict';

// StageRage's single-page shell carries a <noscript data-stage-rage-static> block with the HOME page's text and its one H1, for visitors
// without JavaScript. The app removes it at start on every page that is not the home page, but a render that ends before that code has
// run (a timeout, a script error) would hand a crawler a second H1 on, say, /toolkit/anything. This plugin removes the block from the
// finished HTML of every URL whose path is not "/", so a rendered copy of an inner page never carries the home page's heading.
// It touches nothing but that one marked block, only in an HTML answer, and never changes the answer's status or headers.
// (StageRage plan 2026-12-10, item O17.)

const BLOCK = /<noscript\b[^>]*\bdata-stage-rage-static\b[^>]*>[\s\S]*?<\/noscript\s*>/gi;

function pathOf(url) {
  try { return new URL(url).pathname; } catch { return null; }
}

/** The HTML without the marked block, or the same string when it is the home page, has no block, or is not a string. */
function stripStaticNoscript(html, url) {
  if (typeof html !== 'string' || html.indexOf('data-stage-rage-static') === -1) return html;
  const path = pathOf(url);
  if (path === null || path === '/' || path === '') return html;
  return html.replace(BLOCK, '');
}

function createStaticNoscriptPlugin() {
  return {
    beforeSend: (req, res, next) => {
      try {
        const state = req.prerender;
        if (state && state.renderType === 'html' && typeof state.content === 'string') state.content = stripStaticNoscript(state.content, state.url);
      } catch { /* a failed clean-up must never change the answer */ }
      next();
    },
  };
}

module.exports = { createStaticNoscriptPlugin, stripStaticNoscript };
