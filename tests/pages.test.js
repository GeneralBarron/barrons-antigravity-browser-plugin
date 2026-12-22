// Loads each extension page's scripts (sidebar, settings, mic permission) with a stand-in page and browser,
// and checks they start without an error. A crash here leaves the whole page dead (no buttons work).
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { check } = require('./lib');

module.exports = async function () {
  const EXT = path.join(__dirname, '..', 'extension');
  for (const page of ['sidepanel.html', 'settings.html', 'permission.html']) {
    const html = fs.readFileSync(path.join(EXT, page), 'utf8');
    const scripts = [...html.matchAll(/<script src="([^"]+)"><\/script>/g)].map((m) => m[1]);
    const errors = [];
    const mk = () => function () {};
    // stand-in for any page/browser object: every property exists, calls return another stand-in
    // (browser APIs return promises of one)
    const proxied = (base, async) => { base.__props = {}; return new Proxy(base, {
      get(t, k) { if (k in t.__props) return t.__props[k]; if (k === 'then') return undefined; if (k === Symbol.toPrimitive) return () => '';
        if (k === Symbol.iterator) return function* () {}; const v = proxied(mk(), async); t.__props[k] = v; return v; },
      set(t, k, v) { t.__props[k] = v; return true; }, apply() { return async ? Promise.resolve(fakeObj()) : fakeObj(); },
      construct() { return fakeObj(); }, has() { return true; } }); };
    const fakeObj = () => proxied(mk(), false);
    const ctx = {
      console: { log() {}, warn() {}, error: (...a) => errors.push('console.error: ' + a.join(' ')) },
      setTimeout: (f, ms) => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
      URL, URLSearchParams, Promise, JSON, Math, Date, Object, Array, String, Number, Boolean, RegExp, Map, Set, Error,
      encodeURIComponent, decodeURIComponent, parseInt, parseFloat, isNaN,
      document: fakeObj(), chrome: proxied(mk(), true), addEventListener() {}, removeEventListener() {}, navigator: fakeObj(), localStorage: fakeObj(), CSS: fakeObj(),
      location: { search: '?s=1', hash: '', href: 'chrome-extension://x/' + page, reload() {} },
      CustomEvent: function () {}, Event: function () {}, MutationObserver: function () { return { observe() {} }; },
      requestAnimationFrame: () => 0, getComputedStyle: () => fakeObj(), matchMedia: () => fakeObj(),
      fetch: () => new Promise(() => {}),
    };
    ctx.window = ctx; ctx.self = ctx; ctx.globalThis = ctx;
    vm.createContext(ctx);
    for (const s of scripts) {
      try { vm.runInContext(fs.readFileSync(path.join(EXT, s), 'utf8'), ctx, { filename: s }); }
      catch (e) { errors.push(`${s}: ${e.name}: ${e.message}`); }
    }
    await new Promise((r) => setImmediate(r));
    check(`${page} starts without an error`, !errors.length, errors.join(' | '));
  }
};
