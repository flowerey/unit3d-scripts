// ==UserScript==
// @name         UNIT3D Toolkit
// @namespace    MultiTracker
// @version      3.0.0
// @description  All-in-one UNIT3D toolbox: IMDb specs/parental guide, IMDb/RT/MC/Letterboxd ratings, Wikidata metadata, JustWatch streaming links, encode analysis, Blu-ray.com link, title copy, keybinds, seeding time, torrent filters/sorting, resolution filters, poster zoom, search-by-link, TMDB ID autofill, chat bot hider and forum bookmarks.
// @author       Kat, lsr, dantayy, Audionut, daylight, MiM, blueberry (merged & rewritten)
// @license      MIT
// @match        *://*/torrents*
// @match        *://*/requests*
// @match        *://*/upload*
// @match        *://*/forums*
// @match        *://*/forum/*
// @match        *://*/chat*
// @match        *://*/chatbox*
// @icon         https://www.google.com/s2/favicons?sz=64&domain=unit3d.dev
// @grant        GM.xmlHttpRequest
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_listValues
// @grant        GM_addStyle
// @grant        GM_registerMenuCommand
// @connect      caching.graphql.imdb.com
// @connect      letterboxd.com
// @connect      www.omdbapi.com
// @connect      api.themoviedb.org
// @connect      query.wikidata.org
// @connect      apis.justwatch.com
// @connect      www.blu-ray.com
// @run-at       document-idle
// @noframes
// ==/UserScript==

/*
 * Every module is independent and idempotent, and each one tolerates a missing
 * page element: UNIT3D themes differ between trackers, so selectors are tried
 * in order and a miss simply disables that module on that page.
 * Feature toggles and API keys live in the "UNIT3D Toolkit" menu entry.
 */

(() => {
  'use strict';

  const NS = 'u3dtk';
  const SETTINGS_KEY = `${NS}:settings:v1`;
  const IMDB_TTL = 14 * 24 * 60 * 60 * 1000;
  const LB_TTL = 7 * 24 * 60 * 60 * 1000;
  const WD_TTL = 7 * 24 * 60 * 60 * 1000;
  const JW_TTL = 24 * 60 * 60 * 1000;
  const BR_TTL = 24 * 60 * 60 * 1000;
  const warn = (...a) => console.warn(`[${NS}]`, ...a);

  /* ------------------------------------------------------------------ *
   * Storage, settings, cache
   * ------------------------------------------------------------------ */

  const store = {
    get(key, fallback) {
      try {
        if (typeof GM_getValue === 'function') {
          const raw = GM_getValue(key, null);
          if (raw != null) return typeof raw === 'string' ? JSON.parse(raw) : raw;
        }
      } catch { /* fall through */ }
      try {
        const raw = localStorage.getItem(key);
        return raw == null ? fallback : JSON.parse(raw);
      } catch {
        return fallback;
      }
    },
    set(key, value) {
      const raw = JSON.stringify(value);
      try {
        if (typeof GM_setValue === 'function') { GM_setValue(key, raw); return; }
      } catch { /* ignore */ }
      try { localStorage.setItem(key, raw); } catch { /* quota */ }
    },
    del(key) {
      try { if (typeof GM_deleteValue === 'function') GM_deleteValue(key); } catch { /* ignore */ }
      try { localStorage.removeItem(key); } catch { /* ignore */ }
    }
  };

  const DEFAULTS = {
    linkNewTab: true,
    copyTitle: true,
    imdbPanel: true,
    ratings: true,
    wikidata: true,
    streaming: true,
    encodeInfo: true,
    blurayLink: true,
    keybinds: true,
    seedtime: true,
    torrentFilters: true,
    quickFilter: true,
    tableSorting: true,
    randomTorrent: true,
    highlighter: false,
    searchByLinks: true,
    resolutionFilters: true,
    posterZoom: true,
    autofillIds: true,
    botHider: true,
    forumBookmarks: true,
    timeAdjuster: false,
    omdbKey: '',
    tmdbKey: '',
    botNames: 'SystemBot'
  };

  const settings = Object.assign({}, DEFAULTS, store.get(SETTINGS_KEY, {}) || {});
  const saveSettings = () => store.set(SETTINGS_KEY, settings);

  function cacheGet(key, ttl) {
    const entry = store.get(key, null);
    if (!entry || typeof entry !== 'object' || !entry.t) return null;
    if (Date.now() - entry.t > ttl) { store.del(key); return null; }
    return entry.v == null ? null : entry.v;
  }

  const cacheSet = (key, value) => store.set(key, { t: Date.now(), v: value });

  function clearCache() {
    const keys = new Set();
    try {
      if (typeof GM_listValues === 'function') GM_listValues().forEach((k) => keys.add(k));
    } catch { /* ignore */ }
    try {
      for (let i = 0; i < localStorage.length; i += 1) keys.add(localStorage.key(i));
    } catch { /* ignore */ }
    keys.forEach((k) => {
      if (k && k.startsWith(`${NS}:`) && k !== SETTINGS_KEY) store.del(k);
    });
  }

  /* ------------------------------------------------------------------ *
   * Helpers
   * ------------------------------------------------------------------ */

  function el(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (v == null) continue;
      if (k === 'text') node.textContent = String(v);
      else if (k === 'class') node.className = v;
      else if (k === 'style') node.style.cssText = v;
      else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
      else node.setAttribute(k, String(v));
    }
    for (const child of children.flat()) if (child != null) node.append(child);
    return node;
  }

  function debounce(fn, ms) {
    let timer = null;
    return (...args) => {
      clearTimeout(timer);
      timer = setTimeout(() => fn(...args), ms);
    };
  }

  const gmRequest = (opts) => new Promise((resolve, reject) => {
    const gmApi = (typeof GM !== 'undefined' && GM && typeof GM.xmlHttpRequest === 'function')
      ? GM.xmlHttpRequest.bind(GM)
      : (typeof GM_xmlhttpRequest === 'function' ? GM_xmlhttpRequest : null);

    if (!gmApi) {
      fetch(opts.url, {
        method: opts.method || 'GET',
        headers: opts.headers || {},
        body: opts.data,
        credentials: 'omit'
      })
        .then(async (r) => resolve({ status: r.status, responseText: await r.text(), finalUrl: r.url }))
        .catch(reject);
      return;
    }

    try {
      gmApi({
        method: opts.method || 'GET',
        url: opts.url,
        headers: opts.headers || {},
        data: opts.data,
        timeout: opts.timeout || 20000,
        onload: (res) => resolve(res),
        onerror: () => reject(new Error('network error')),
        ontimeout: () => reject(new Error('timeout')),
        onabort: () => reject(new Error('aborted'))
      });
    } catch (e) {
      reject(e);
    }
  });

  const parseJson = (text, fallback = null) => {
    try { return JSON.parse(text); } catch { return fallback; }
  };

  let toastNode = null;
  let toastTimer = null;
  function toast(message) {
    if (!document.body) return;
    if (!toastNode) {
      toastNode = el('div', { class: `${NS}-toast` });
      document.body.append(toastNode);
    }
    toastNode.textContent = message;
    requestAnimationFrame(() => toastNode && toastNode.classList.add(`${NS}-show`));
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastNode && toastNode.classList.remove(`${NS}-show`), 1800);
  }

  // One guarded run per key per page, so the MutationObserver and the delayed
  // refreshes cannot start the same network request twice.
  const once = new Set();
  const runOnce = (key, fn) => {
    if (once.has(key)) return;
    once.add(key);
    fn();
  };

  // Cache-first GET for the metadata endpoints. The parser returns null when a
  // payload is unusable, which also keeps it out of the cache.
  async function cachedGet(key, ttl, request, parse) {
    const cached = cacheGet(key, ttl);
    if (cached) return cached;
    try {
      const res = await gmRequest(request);
      if (res.status && res.status !== 200) return null;
      const value = parse(res.responseText || '');
      if (value == null) return null;
      cacheSet(key, value);
      return value;
    } catch (e) {
      warn(`${key} request failed`, e?.message || e);
      return null;
    }
  }

  /* ------------------------------------------------------------------ *
   * Page detection
   * ------------------------------------------------------------------ */

  const path = () => location.pathname;
  // Markup first, then the route: chat, forum and upload pages use their own
  // templates, so relying on torrent selectors alone would skip them.
  const UNIT3D_ROUTES = /^\/(torrents|requests|upload|forums?|chat|chatbox|mediahub|wikidata)/;
  const isUnit3dPage = () => UNIT3D_ROUTES.test(path()) || !!document.querySelector(
    '.torrent-meta, .torrent-meta__title, .meta__ids, .torrent-search, #torrent-description, .panelV2, '
    + '.torrent__buttons, .chatroom, .chatroom__messages, .chatbox, .chatbox__messages, .post__toolbar, #upload-form'
  );
  const isDetailPage = () => /^\/(torrents|requests)\/\d+/.test(path())
    || !!document.querySelector('.torrent-meta__title, .meta__title');
  const isSimilarPage = () => /^\/torrents\/similar\//.test(path());
  const isListPage = () => !!document.querySelector('table.data-table, .torrent-search--list, .torrent-search--poster, .torrent-card__image');
  const isUploadPage = () => /^\/(upload|torrents\/create|requests\/create)/.test(path()) || !!document.getElementById('autotmdb');
  const isChatPage = () => /^\/(chat|chatbox)/.test(path());
  const isForumPage = () => /^\/forums?\//.test(path());

  const titleText = () => {
    const node = document.querySelector('.torrent-meta__title, .meta__title, h1.meta__title');
    return node ? (node.textContent || '').replace(/\s+/g, ' ').trim() : '';
  };

  const cleanTitle = () => titleText()
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\((19|20)\d{2}\)/g, ' ')
    .replace(/\./g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const releaseYear = () => {
    const node = document.querySelector('.torrent-meta__year');
    const fromTitle = titleText().match(/\((19|20)\d{2}\)/);
    const digits = node ? (node.textContent || '').replace(/\D/g, '') : '';
    if (digits.length === 4) return digits;
    return fromTitle ? fromTitle[0].replace(/\D/g, '') : '';
  };

  const imdbId = () => document.querySelector('a[href*="imdb.com/title/tt"]')?.href.match(/tt\d{6,}/)?.[0] || null;
  const detailsMount = () => document.querySelector('.torrent-meta__details-content, .torrent-meta__details');

  /* ------------------------------------------------------------------ *
   * Styles
   * ------------------------------------------------------------------ */

  const CSS = `
    .${NS}-row { display: flex; gap: 8px; align-items: baseline; padding: 2px 0; line-height: 1.4; }
    .${NS}-row > strong { flex: 0 0 125px; font-weight: 600; opacity: .85; font-size: .92em; }
    .${NS}-row > span { flex: 1 1 auto; min-width: 0; overflow-wrap: anywhere; }
    .${NS}-muted { opacity: .6; font-size: .92em; }
    .${NS}-hidden { display: none !important; }
    .${NS}-rating { margin-left: 6px; font-weight: 700; font-size: .9em; white-space: nowrap; }
    .${NS}-copy { cursor: pointer; margin-left: 10px; vertical-align: middle; user-select: none; display: inline-block; opacity: .75; transition: opacity .15s, transform .15s; }
    .${NS}-copy:hover, .${NS}-copy:focus-visible { opacity: 1; transform: scale(1.12); outline: none; }
    .${NS}-toast { position: fixed; right: 18px; bottom: 18px; z-index: 2147483647; padding: 10px 14px; border-radius: 6px; background: rgba(18,18,18,.94); color: #fff; font-size: 13px; box-shadow: 0 4px 16px rgba(0,0,0,.45); opacity: 0; transform: translateY(8px); transition: opacity .2s, transform .2s; pointer-events: none; max-width: 60vw; }
    .${NS}-toast.${NS}-show { opacity: 1; transform: translateY(0); }
    details.${NS}-pg { margin: 4px 0; }
    details.${NS}-pg > summary { cursor: pointer; list-style: none; padding: 5px 0; display: flex; gap: 8px; align-items: center; }
    details.${NS}-pg > summary::-webkit-details-marker { display: none; }
    details.${NS}-pg > summary::before { content: '\\25B8'; opacity: .55; width: 12px; display: inline-block; transition: transform .15s; }
    details.${NS}-pg[open] > summary::before { transform: rotate(90deg); }
    .${NS}-pg-list { margin: 0 0 8px 20px; padding: 0; }
    .${NS}-pg-list li { margin: 3px 0; line-height: 1.4; }
    .${NS}-sev { display: inline-block; width: 9px; height: 9px; border-radius: 50%; flex: none; }
    .${NS}-spoiler { filter: blur(4px); cursor: pointer; user-select: none; transition: filter .15s; }
    .${NS}-spoiler.${NS}-revealed { filter: none; }
    .${NS}-links { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin: 8px 0; }
    .${NS}-links a { display: inline-flex; align-items: center; gap: 4px; padding: 2px 8px; border: 1px solid rgba(127,127,127,.45); border-radius: 4px; font-size: .82em; text-decoration: none; color: inherit; opacity: .8; }
    .${NS}-links a:hover { opacity: 1; border-color: currentColor; }
    .${NS}-provider { display: inline-flex; align-items: center; gap: 6px; padding: 3px 8px; border-radius: 4px; border: 1px solid rgba(127,127,127,.4); font-size: .82em; text-decoration: none; color: inherit; }
    .${NS}-provider img { height: 16px; width: auto; border-radius: 3px; }
    .${NS}-provider .${NS}-price { opacity: .7; }
    .${NS}-resbar, .${NS}-toolbar { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin: 8px 0 4px; }
    .${NS}-resbar button, .${NS}-toolbar button { cursor: pointer; border: 1px solid currentColor; background: transparent; color: inherit; border-radius: 4px; padding: 3px 10px; font-size: .85em; opacity: .75; transition: opacity .15s, background .15s; }
    .${NS}-resbar button:hover, .${NS}-toolbar button:hover { opacity: 1; }
    .${NS}-resbar button[aria-pressed="true"], .${NS}-toolbar button[aria-pressed="true"] { background: rgba(127,127,127,.25); opacity: 1; font-weight: 600; }
    .${NS}-toolbar input[type="search"] { padding: 3px 8px; border-radius: 4px; border: 1px solid rgba(127,127,127,.5); background: transparent; color: inherit; font-size: .85em; min-width: 150px; }
    .${NS}-count { font-size: .78em; opacity: .65; }
    .${NS}-sortable { cursor: pointer; user-select: none; }
    .${NS}-sort-ind { margin-left: 4px; font-size: .8em; opacity: .8; }
    .${NS}-row-fl td { background-color: rgba(103,82,4,.35) !important; }
    .${NS}-row-hs td { background-color: rgba(87,14,16,.35) !important; }
    .${NS}-row-internal td { background-image: linear-gradient(rgba(127,127,127,.08), rgba(127,127,127,.08)); }
    .${NS}-zoom { position: fixed; width: 300px; height: 450px; border-radius: 6px; background-size: cover; background-position: center; background-repeat: no-repeat; box-shadow: 0 10px 30px rgba(0,0,0,.55); pointer-events: none; z-index: 99998; display: none; }
    .${NS}-seed { position: fixed; right: 15px; bottom: 15px; z-index: 9999; font-size: 22px; cursor: help; user-select: none; }
    .${NS}-seed-tip { position: fixed; right: 15px; bottom: 48px; z-index: 10000; padding: 6px 10px; border-radius: 6px; background: rgba(0,0,0,.82); color: #fff; font-size: 13px; white-space: nowrap; display: none; }
    .${NS}-overlay { position: fixed; inset: 0; background: rgba(0,0,0,.65); z-index: 2147483000; display: flex; align-items: center; justify-content: center; padding: 20px; }
    .${NS}-settings { background: #1b1b1f; color: #e8e8e8; border: 1px solid #3a3a42; border-radius: 10px; padding: 18px 20px; width: min(560px, 100%); max-height: 82vh; overflow: auto; font: 13px/1.45 system-ui, sans-serif; box-shadow: 0 18px 48px rgba(0,0,0,.55); }
    .${NS}-settings h3 { margin: 0 0 14px; font-size: 15px; }
    .${NS}-settings-list { display: grid; grid-template-columns: 1fr; gap: 2px; margin-bottom: 14px; }
    .${NS}-settings-row { display: flex; gap: 8px; align-items: flex-start; padding: 4px 0; cursor: pointer; }
    .${NS}-settings-row input { margin: 2px 0 0; }
    .${NS}-settings-field { display: block; margin-bottom: 10px; }
    .${NS}-settings-field span { display: block; margin-bottom: 3px; opacity: .75; font-size: 12px; }
    .${NS}-settings-field input { width: 100%; box-sizing: border-box; padding: 6px 9px; border-radius: 5px; border: 1px solid #3a3a42; background: #111114; color: inherit; font: inherit; }
    .${NS}-settings-actions { display: flex; gap: 8px; justify-content: flex-end; margin-top: 8px; }
    .${NS}-settings-actions button { padding: 7px 14px; border-radius: 5px; border: 1px solid #3a3a42; background: #26303a; color: inherit; cursor: pointer; font: inherit; }
    .${NS}-settings-actions button:first-child { background: #23543a; }
    .${NS}-fb-toggle { position: fixed; right: 20px; bottom: 60px; z-index: 25000; padding: 6px 12px; border-radius: 6px; border: 1px solid rgba(127,127,127,.6); background: rgba(20,20,24,.92); color: inherit; cursor: pointer; font: 12px system-ui, sans-serif; }
    .${NS}-fb-panel { position: fixed; right: 20px; bottom: 100px; z-index: 25001; width: 340px; max-height: 60vh; overflow: auto; padding: 12px; border-radius: 8px; border: 1px solid rgba(127,127,127,.5); background: rgba(20,20,24,.97); color: #ddd; font: 12px system-ui, sans-serif; box-shadow: 0 12px 32px rgba(0,0,0,.5); display: none; }
    .${NS}-fb-item { display: flex; gap: 8px; justify-content: space-between; padding: 6px 0; border-bottom: 1px solid rgba(127,127,127,.18); }
    .${NS}-fb-item a { color: #6fb3ff; text-decoration: none; }
    .${NS}-fb-item button { background: none; border: 0; color: #e26; cursor: pointer; font: inherit; }
    .${NS}-fb-btn { margin-left: 6px; padding: 3px 9px; border-radius: 4px; border: 1px solid currentColor; background: transparent; color: inherit; cursor: pointer; font: 11px system-ui, sans-serif; }
    .${NS}-bh-toggle { display: inline-flex; align-items: center; gap: 5px; font-size: 11px; margin: 0 8px; cursor: pointer; }
  `;

  function injectCss() {
    if (document.getElementById(`${NS}-style`)) return;
    if (typeof GM_addStyle === 'function') {
      try {
        const node = GM_addStyle(CSS);
        if (node && node.id == null) node.id = `${NS}-style`;
        if (node) return;
      } catch { /* fall through */ }
    }
    document.head.append(el('style', { id: `${NS}-style`, text: CSS }));
  }

  /* ------------------------------------------------------------------ *
   * External links in a new tab
   * ------------------------------------------------------------------ */

  const baseDomain = (host) => host.replace(/^www\./i, '').toLowerCase().split('.').slice(-2).join('.');

  function isExternalUrl(href) {
    try {
      const url = new URL(href, location.href);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
      if (!url.hostname || url.hostname === location.hostname) return false;
      return baseDomain(url.hostname) !== baseDomain(location.hostname);
    } catch {
      return false;
    }
  }

  function linkifyExternalLinks() {
    const anchors = document.querySelectorAll('a[href^="http"]:not([target]):not([data-u3dtk-link])');
    for (const anchor of anchors) {
      anchor.dataset.u3dtkLink = '1';
      if (!isExternalUrl(anchor.href)) continue;
      anchor.target = '_blank';
      anchor.rel = 'noopener noreferrer';
    }
  }

  /* ------------------------------------------------------------------ *
   * Copy title
   * ------------------------------------------------------------------ */

  const COPY_ICON = '\u{1F4CB}';

  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
    return new Promise((resolve, reject) => {
      const area = el('textarea', { readonly: '', style: 'position:fixed;top:-1000px;left:-1000px;opacity:0;' });
      area.value = text;
      document.body.append(area);
      area.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch { ok = false; }
      area.remove();
      if (ok) resolve(); else reject(new Error('copy failed'));
    });
  }

  function fullTitleText() {
    const node = document.querySelector('h1.torrent-meta__title, .meta__title');
    if (!node) return '';
    const clone = node.cloneNode(true);
    clone.querySelectorAll(`.${NS}-copy, .torrent-meta__year, .torrent-meta__title-year`)
      .forEach((child) => child.remove());
    const title = (clone.textContent || '').replace(/\s+/g, ' ').trim();
    const year = releaseYear();
    return year ? `${title} (${year})` : title;
  }

  function mountCopyButton() {
    const node = document.querySelector('h1.torrent-meta__title, .meta__title');
    if (!node || node.querySelector(`#${NS}-copy`)) return;

    const button = el('span', {
      id: `${NS}-copy`,
      class: `${NS}-copy`,
      role: 'button',
      tabindex: '0',
      title: 'Copy title (with year)',
      'aria-label': 'Copy title',
      text: COPY_ICON
    });

    const flash = (glyph) => {
      button.textContent = glyph;
      setTimeout(() => { button.textContent = COPY_ICON; }, 1500);
    };

    const activate = (event) => {
      if (event) { event.preventDefault(); event.stopPropagation(); }
      const text = fullTitleText();
      if (!text) return;
      copyText(text)
        .then(() => { flash('\u2714'); toast(`Copied: ${text}`); })
        .catch(() => { flash('\u2716'); toast('Copy failed \u2014 select the title manually'); });
    };

    button.addEventListener('click', activate);
    button.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') activate(event);
    });
    node.append(button);
  }

  /* ------------------------------------------------------------------ *
   * IMDb: technical specs, parental guide, rating
   * ------------------------------------------------------------------ */

  const TECH_FIELDS = `
    runtimes(first: 10) {
      edges { node { seconds attributes { text } displayableProperty { value { plainText } } } }
    }
    technicalSpecifications {
      aspectRatios { items { aspectRatio attributes { text } } }
      cameras { items { camera attributes { text } } }
      colorations { items { text attributes { text } } }
      laboratories { items { laboratory attributes { text } } }
      negativeFormats { items { negativeFormat attributes { text } } }
      printedFormats { items { printedFormat attributes { text } } }
      processes { items { process attributes { text } } }
      soundMixes { items { text attributes { text } } }
      filmLengths { items { filmLength countries { text } numReels } }
    }`;

  const PARENTAL_FIELDS = `
    parentsGuide {
      categories {
        category { text }
        severity { text }
        guideItems(first: 100) {
          edges { node { ... on ParentsGuideItem { isSpoiler text { plainText } } } }
        }
      }
    }`;

  const buildImdbQuery = (id, extended) => `query {
    title(id: "${id}") {
      id
      ${extended ? 'titleText { text } releaseYear { year } ratingsSummary { aggregateRating voteCount }' : ''}
      ${TECH_FIELDS}
      ${PARENTAL_FIELDS}
    }
  }`;

  async function fetchImdbData(id) {
    const key = `${NS}:imdb:${id}`;
    const cached = cacheGet(key, IMDB_TTL);
    if (cached) return cached;

    for (const extended of [true, false]) {
      try {
        const res = await gmRequest({
          method: 'POST',
          url: 'https://caching.graphql.imdb.com',
          headers: { 'Content-Type': 'application/json' },
          data: JSON.stringify({ query: buildImdbQuery(id, extended) }),
          timeout: 15000
        });
        if (res.status && res.status >= 400) throw new Error(`HTTP ${res.status}`);
        const json = parseJson(res.responseText);
        if (json?.data?.title) {
          cacheSet(key, json.data.title);
          return json.data.title;
        }
        if (json?.errors) warn('IMDb GraphQL errors', json.errors.map((e) => e.message).slice(0, 3));
      } catch (e) {
        warn('IMDb request failed', e?.message || e);
      }
    }
    return null;
  }

  function formatSpec(items, key, attrKey) {
    if (!Array.isArray(items) || !items.length) return '';
    return items
      .map((item) => {
        let value = item?.[key] ?? '';
        const attrs = item?.[attrKey];
        if (Array.isArray(attrs) && attrs.length) {
          const labels = attrs.map((a) => a?.text).filter(Boolean);
          if (labels.length) value += ` (${labels.join(', ')})`;
        }
        return value;
      })
      .filter(Boolean)
      .join(', ');
  }

  function formatFilmLengths(items) {
    if (!Array.isArray(items) || !items.length) return '';
    return items
      .map((item) => {
        let value = item?.filmLength ? `${item.filmLength} m` : '';
        if (Array.isArray(item?.countries) && item.countries.length) {
          value += ` (${item.countries.map((c) => c?.text).filter(Boolean).join(', ')})`;
        }
        if (item?.numReels) value += ` (${item.numReels} reels)`;
        return value.trim();
      })
      .filter(Boolean)
      .join(', ');
  }

  const createSection = (id, iconClass, title) => el(
    'div',
    { class: `torrent-meta__section ${NS}-section`, id },
    el('h3', { class: 'torrent-meta__section-title' },
      el('i', { class: `fas ${iconClass}` }),
      document.createTextNode(` ${title}`)),
    el('div', { class: `${NS}-body` })
  );

  const sectionBody = (section) => section.querySelector(`.${NS}-body`);

  function renderTech(body, data) {
    body.textContent = '';
    const specs = data.technicalSpecifications || {};

    const runtime = (data.runtimes?.edges || [])
      .map(({ node }) => {
        const time = node?.displayableProperty?.value?.plainText || '';
        const attrs = (node?.attributes || []).map((a) => a?.text).filter(Boolean);
        if (!time && !attrs.length) return '';
        return attrs.length ? `${time} (${attrs.join(', ')})` : time;
      })
      .filter(Boolean)
      .join(', ');

    const rows = [
      ['Runtime', runtime],
      ['Sound Mix', formatSpec(specs.soundMixes?.items, 'text', 'attributes')],
      ['Color', formatSpec(specs.colorations?.items, 'text', 'attributes')],
      ['Aspect Ratio', formatSpec(specs.aspectRatios?.items, 'aspectRatio', 'attributes')],
      ['Camera', formatSpec(specs.cameras?.items, 'camera', 'attributes')],
      ['Laboratory', formatSpec(specs.laboratories?.items, 'laboratory', 'attributes')],
      ['Film Length', formatFilmLengths(specs.filmLengths?.items)],
      ['Negative Format', formatSpec(specs.negativeFormats?.items, 'negativeFormat', 'attributes')],
      ['Process', formatSpec(specs.processes?.items, 'process', 'attributes')],
      ['Printed Format', formatSpec(specs.printedFormats?.items, 'printedFormat', 'attributes')]
    ].filter(([, value]) => value);

    if (!rows.length) {
      body.append(el('div', { class: `${NS}-muted`, text: 'No technical data available.' }));
      return;
    }
    for (const [label, value] of rows) {
      body.append(el('div', { class: `${NS}-row` },
        el('strong', { text: `${label}:` }),
        el('span', { text: value })));
    }
  }

  const SEVERITY_COLORS = { none: '#F2DB83', mild: '#c5e197', moderate: '#fbca8c', severe: '#ffb3ad' };

  function renderParental(body, data) {
    body.textContent = '';
    const categories = data.parentsGuide?.categories;

    if (!Array.isArray(categories) || !categories.length) {
      body.append(el('div', { class: `${NS}-muted`, text: 'No parental guide available.' }));
      return;
    }

    for (const category of categories) {
      const name = category?.category?.text || 'Unknown';
      const severity = category?.severity?.text || 'Unknown';
      const items = (category?.guideItems?.edges || [])
        .map((edge) => edge?.node)
        .filter((node) => node?.text?.plainText);
      const color = SEVERITY_COLORS[String(severity).toLowerCase()] || '#bbb';

      const details = el('details', { class: `${NS}-pg` });
      details.append(el('summary', {},
        el('span', { class: `${NS}-sev`, style: `background:${color}` }),
        el('span', { text: `${name} \u2014 ${severity}` }),
        el('span', { class: `${NS}-muted`, text: `\u00A0(${items.length})` })));

      if (!items.length) {
        details.append(el('div', { class: `${NS}-muted`, text: 'No details.' }));
        body.append(details);
        continue;
      }

      const list = el('ul', { class: `${NS}-pg-list` });
      for (const node of items) {
        const item = el('li', { text: node.text.plainText });
        if (node.isSpoiler) {
          item.classList.add(`${NS}-spoiler`);
          item.title = 'Spoiler \u2014 click to reveal';
          item.addEventListener('click', () => item.classList.toggle(`${NS}-revealed`));
        }
        list.append(item);
      }
      details.append(list);
      body.append(details);
    }
  }

  // Only the ids row carries these chips, and the host name is not the domain
  // (rotten -> rottentomatoes.com, tmdb -> themoviedb.org), so list selectors.
  const CHIP_SELECTORS = {
    imdb: ['.meta__imdb a', '.torrent-meta__ids a[href*="imdb.com"]', '.meta-chip[href*="imdb.com"]'],
    letterboxd: ['.meta__letterboxd a', '.torrent-meta__ids a[href*="letterboxd.com"]', '.meta-chip[href*="letterboxd.com"]'],
    rotten: ['.meta__rotten a', '.torrent-meta__ids a[href*="rottentomatoes.com"]'],
    tmdb: ['.meta__tmdb a', '.torrent-meta__ids a[href*="themoviedb.org"]']
  };

  function chipFor(host) {
    for (const selector of CHIP_SELECTORS[host] || []) {
      const found = document.querySelector(selector);
      if (found) return found;
    }
    return null;
  }

  function addRating(chip, text, title) {
    if (!chip || chip.querySelector(`.${NS}-rating`)) return false;
    chip.append(el('span', { class: `${NS}-rating`, text, title }));
    return true;
  }

  const ratingColor = (value10) => {
    if (!Number.isFinite(value10)) return 'inherit';
    if (value10 < 5) return '#ff6b6b';
    if (value10 < 7) return '#f5c451';
    if (value10 < 9) return '#8fdc7a';
    return '#69d8d0';
  };

  const collected = { imdb: null, rt: null, mc: null, lb: null };

  function renderImdbRating(data) {
    const rating = data?.ratingsSummary?.aggregateRating;
    if (!rating) return;
    const votes = data.ratingsSummary.voteCount;
    const value = Number(rating);
    collected.imdb = value;
    const chip = chipFor('imdb');
    if (!chip) return;
    const badge = el('span', {
      class: `${NS}-rating`,
      text: `\u2605 ${value.toFixed(1)}`,
      title: votes ? `${Number(votes).toLocaleString()} IMDb votes` : 'IMDb rating',
      style: `color:${ratingColor(value)}`
    });
    if (!chip.querySelector(`.${NS}-rating`)) chip.append(badge);
  }

  const fetchLetterboxd = (id) => cachedGet(`${NS}:lb:${id}`, LB_TTL,
    { url: `https://letterboxd.com/imdb/${id}/`, timeout: 15000 },
    (text) => {
      const rating = text.match(/"ratingValue":\s*"?([0-9.]+)"?/);
      if (!rating) return null;
      const votes = text.match(/"ratingCount":\s*"?(\d+)"?/);
      return Number.isFinite(Number(rating[1]))
        ? { rating: Number(rating[1]), votes: votes ? Number(votes[1]) : null }
        : null;
    });

  function renderLetterboxd(payload) {
    if (!payload || !payload.rating) return;
    collected.lb = payload.rating * 2;
    const chip = chipFor('letterboxd');
    if (!chip) return;
    addRating(chip, `\u2605 ${payload.rating.toFixed(1)}`,
      payload.votes ? `${payload.votes.toLocaleString()} Letterboxd ratings` : 'Letterboxd rating');
    chip.querySelector(`.${NS}-rating`)?.setAttribute('style', `color:${ratingColor(collected.lb)}`);
  }

  function fetchOmdb(id) {
    if (!settings.omdbKey) return Promise.resolve(null);
    return cachedGet(`${NS}:omdb:${id}`, IMDB_TTL,
      { url: `https://www.omdbapi.com/?apikey=${encodeURIComponent(settings.omdbKey)}&tomatoes=true&i=${id}`, timeout: 15000 },
      (text) => {
        const json = parseJson(text);
        if (!json || json.Response === 'False') return null;
        const payload = {};
        const rt = (json.Ratings || []).find((r) => r.Source === 'Rotten Tomatoes');
        if (rt?.Value) payload.rt = parseInt(rt.Value.replace('%', ''), 10);
        const mc = (json.Ratings || []).find((r) => r.Source === 'Metacritic');
        if (mc?.Value) payload.mc = parseInt(mc.Value.replace('/100', ''), 10);
        if (json.tomatoURL && json.tomatoURL !== 'N/A') payload.rtUrl = json.tomatoURL;
        return Object.keys(payload).length ? payload : null;
      });
  }

  function renderOmdb(payload) {
    if (!payload) return;
    if (Number.isFinite(payload.rt)) {
      collected.rt = payload.rt / 10;
      const chip = chipFor('rotten');
      if (chip) {
        addRating(chip, `${payload.rt}%`, 'Rotten Tomatoes');
        chip.querySelector(`.${NS}-rating`)?.setAttribute('style', `color:${ratingColor(collected.rt)}`);
        if (payload.rtUrl) chip.href = payload.rtUrl;
      }
    }
    if (Number.isFinite(payload.mc)) collected.mc = payload.mc / 10;
  }

  function renderAggregate() {
    if (!settings.ratings) return;
    const values = [collected.imdb, collected.rt, collected.mc, collected.lb]
      .filter((v) => Number.isFinite(v));
    if (values.length < 2) return;
    const host = document.querySelector('.meta__ids, .torrent-meta__ids');
    if (!host || host.querySelector(`.${NS}-rating-avg`)) return;
    const avg = values.reduce((a, b) => a + b, 0) / values.length;
    host.append(el('span', {
      class: `${NS}-rating ${NS}-rating-avg`,
      text: `Avg ${avg.toFixed(1)}`,
      title: `Average of ${values.length} ratings`,
      style: `color:${ratingColor(avg)};border:1px solid currentColor;border-radius:4px;padding:0 6px;`
    }));
  }

  function mountPanels(mount, data, prepend) {
    let tech = mount.querySelector(`#${NS}-tech`);
    let guide = mount.querySelector(`#${NS}-pg`);

    if (!tech) {
      tech = createSection(`${NS}-tech`, 'fa-film', 'IMDb Technical Specs');
      if (prepend) mount.prepend(tech); else mount.append(tech);
    }
    if (!guide) {
      guide = createSection(`${NS}-pg`, 'fa-shield-alt', 'IMDb Parental Guide');
      tech.insertAdjacentElement('afterend', guide);
    }
    renderTech(sectionBody(tech), data);
    renderParental(sectionBody(guide), data);
  }

  function startImdb() {
    const id = imdbId();
    if (!id) return;

    const details = detailsMount();
    const mount = details || document.querySelector('.panelV2');
    if (!mount) return;

    runOnce(`imdb:${id}`, () => fetchImdbData(id).then((data) => {
      if (!data) return;
      if (settings.imdbPanel) mountPanels(mount, data, !!details);
      if (!settings.ratings) return;
      renderImdbRating(data);
      fetchLetterboxd(id).then((payload) => { renderLetterboxd(payload); renderAggregate(); });
      fetchOmdb(id).then((payload) => { renderOmdb(payload); renderAggregate(); });
      renderAggregate();
    }));
  }
  /* ------------------------------------------------------------------ *
   * Wikidata metadata (ported from "Add Wikidata Metadata" by MiM)
   * ------------------------------------------------------------------ */

  const WD_ENDPOINT = 'https://query.wikidata.org/sparql?query=';

  const WD_QUERY = `SELECT DISTINCT *
   WHERE {
      ?subject wdt:P345 "{IMDB}".
      OPTIONAL {?Wikipedia schema:about ?subject}
      OPTIONAL {?subject wdt:P345 ?IMDb}
      OPTIONAL {?subject wdt:P1258 ?RottenTomatoes}
      OPTIONAL {?subject wdt:P8013 ?Trakt}
      OPTIONAL {?subject wdt:P4947 ?TMDbMovie}
      OPTIONAL {?subject wdt:P4983 ?TMDbTV}
      OPTIONAL {?subject wdt:P4835 ?TVDbTV}
      OPTIONAL {?subject wdt:P12196 ?TVDbMovie}
      OPTIONAL {?subject wdt:P8600 ?TVMaze}
      OPTIONAL {?subject wdt:P6127 ?Letterboxd}
      OPTIONAL {?subject wdt:P3808 ?TheNumbers}
      OPTIONAL {?subject wdt:P1874 ?Netflix}
      OPTIONAL {?subject wdt:P7595 ?DisneyPlusMovie}
      OPTIONAL {?subject wdt:P7596 ?DisneyPlusSeries}
      OPTIONAL {?subject wdt:P6467 ?Hulu}
      OPTIONAL {?subject wdt:P8055 ?AmazonPrime}
      OPTIONAL {?subject wdt:P9586 ?AppleMovie}
      OPTIONAL {?subject wdt:P9751 ?AppleTV}
      OPTIONAL {?subject wdt:P11460 ?Plex}
      OPTIONAL {?subject wdt:P1651 ?Youtube}
      OPTIONAL {?subject wdt:P2013 ?Facebook}
      OPTIONAL {?subject wdt:P2002 ?Twitter}
   }
   ORDER BY ASC(?Wikipedia)`;

  // field -> [label, url template, selector of a chip that already exists]
  const WD_SITES = {
    IMDb: ['IMDb', 'https://www.imdb.com/title/{id}', '.meta__imdb'],
    RottenTomatoes: ['RT', 'https://www.rottentomatoes.com/{id}', '.meta__rotten'],
    Trakt: ['Trakt', 'https://trakt.tv/{id}', null],
    Letterboxd: ['Letterboxd', 'https://letterboxd.com/film/{id}', '.meta__letterboxd'],
    TMDbMovie: ['TMDb', 'https://www.themoviedb.org/movie/{id}', '.meta__tmdb'],
    TMDbTV: ['TMDb', 'https://www.themoviedb.org/tv/{id}', '.meta__tmdb'],
    TVDbTV: ['TVDB', 'https://thetvdb.com/dereferrer/series/{id}', '.meta__tvdb'],
    TVDbMovie: ['TVDB', 'https://thetvdb.com/dereferrer/movie/{id}', '.meta__tvdb'],
    TVMaze: ['TVMaze', 'https://tvmaze.com/shows/{id}', null],
    TheNumbers: ['TheNumbers', 'https://www.the-numbers.com/{id}', null],
    Netflix: ['Netflix', 'https://www.netflix.com/title/{id}', null],
    DisneyPlusMovie: ['Disney+', 'https://www.disneyplus.com/movies/{id}', null],
    DisneyPlusSeries: ['Disney+', 'https://www.disneyplus.com/series/{id}', null],
    Hulu: ['Hulu', 'https://www.hulu.com/{id}', null],
    AmazonPrime: ['Prime', 'https://www.amazon.com/dp/{id}', null],
    AppleMovie: ['Apple TV', 'https://tv.apple.com/movie/{id}', null],
    AppleTV: ['Apple TV', 'https://tv.apple.com/show/{id}', null],
    Plex: ['Plex', 'https://app.plex.tv/desktop/#!/provider/tv.plex.provider.metadata/details?key=/library/metadata/{id}', null],
    Youtube: ['YouTube', 'https://www.youtube.com/watch?v={id}', null],
    Facebook: ['Facebook', 'https://www.facebook.com/{id}', null],
    Twitter: ['Twitter', 'https://twitter.com/{id}', null]
  };

  function linksRow() {
    const existing = document.getElementById(`${NS}-links`);
    if (existing) return existing;
    const anchor = document.querySelector('.meta__ids, .torrent-meta__ids');
    if (!anchor) return null;
    const row = el('div', { class: `${NS}-links`, id: `${NS}-links` });
    anchor.insertAdjacentElement('afterend', row);
    return row;
  }

  function fetchWikidata(id) {
    const query = encodeURIComponent(WD_QUERY.replace('{IMDB}', id));
    return cachedGet(`${NS}:wd:${id}`, WD_TTL,
      { url: WD_ENDPOINT + query, headers: { Accept: 'application/sparql-results+json' }, timeout: 20000 },
      (text) => {
        const bindings = parseJson(text)?.results?.bindings;
        if (!Array.isArray(bindings) || !bindings.length) return null;
        // A title can match several entities; the ORDER BY puts the English
        // Wikipedia article first, which is the one we want.
        const found = {};
        for (const [field, node] of Object.entries(bindings[0])) {
          if (node?.value) found[field] = node.value;
        }
        return found;
      });
  }

  function renderWikidata(found) {
    const row = linksRow();
    if (!row || !found) return;

    if (found.subject) {
      const qid = found.subject.replace('http://www.wikidata.org/entity/', '');
      row.append(el('a', {
        href: `https://www.wikidata.org/wiki/${qid}`,
        target: '_blank',
        rel: 'noopener noreferrer',
        title: `Wikidata (${qid})`,
        text: 'Wikidata'
      }));
    }

    for (const [field, value] of Object.entries(found)) {
      const site = WD_SITES[field];
      if (!site || field === 'subject' || !value) continue;
      const [label, template, existingSelector] = site;
      if (existingSelector && document.querySelector(existingSelector)) continue;
      if (row.querySelector(`[data-wd="${field}"]`)) continue;
      // Only one chip per service, even though TMDb/TVDB return both media types.
      if (row.querySelector(`[data-wd-group="${label}"]`)) continue;

      const clean = value.replace(/^.*\//, '');
      row.append(el('a', {
        href: template.replace('{id}', clean),
        target: '_blank',
        rel: 'noopener noreferrer',
        title: `${label} (${clean})`,
        text: label,
        'data-wd': field,
        'data-wd-group': label
      }));
    }

    if (!row.children.length) row.remove();
  }

  function startWikidata() {
    const id = imdbId();
    if (!id) return;
    if (!document.querySelector('.meta__ids, .torrent-meta__ids')) return;
    runOnce(`wd:${id}`, () => fetchWikidata(id).then(renderWikidata));
  }

  /* ------------------------------------------------------------------ *
   * Streaming links (ported from "Streaming Links" by MiM)
   * ------------------------------------------------------------------ */

  // The content-partner token used by the original script. It is public but
  // undocumented, so availability can change without notice.
  const JW_TOKEN = 'ABCdef12';

  // The tracker's language chip only names the language, never the region, so
  // one locale per language is all the page can tell apart.
  const JW_LANGUAGES = {
    english: 'en_US', german: 'de_DE', french: 'fr_FR', spanish: 'es_ES',
    italian: 'it_IT', portuguese: 'pt_BR', dutch: 'nl_NL', polish: 'pl_PL',
    swedish: 'sv_SE', danish: 'da_DK', norwegian: 'nb_NO', finnish: 'fi_FI',
    japanese: 'ja_JP', korean: 'ko_KR', russian: 'ru_RU', turkish: 'tr_TR',
    hindi: 'hi_IN'
  };

  const JW_MONETIZATION = { flatrate: 'Sub', free: 'Free', ads: 'Ads', rent: 'Rent', buy: 'Buy' };

  function jwLocale() {
    const chip = document.querySelector('.meta__language .meta-chip__value, .meta__language');
    const text = chip ? chip.textContent.replace(/^language:?\s*/i, '').trim().toLowerCase() : '';
    for (const [name, locale] of Object.entries(JW_LANGUAGES)) {
      if (text.includes(name)) return locale;
    }
    return 'en_US';
  }

  function fetchJustWatch(id, locale, mediaType) {
    const url = `https://apis.justwatch.com/contentpartner/v2/content/offers/object_type/${mediaType}`
      + `/id_type/imdb/id/${id}/locale/${locale}?language=en&token=${JW_TOKEN}`;
    return cachedGet(`${NS}:jw:${mediaType}:${locale}:${id}`, JW_TTL,
      { url, headers: { Accept: 'application/json' }, timeout: 20000 },
      (text) => {
        const json = parseJson(text);
        const offers = json?.offers || json?.Offers;
        if (!Array.isArray(offers) || !offers.length) return null;
        const slim = offers.map((offer) => {
          const pkg = offer.package || offer.Package || {};
          return {
            name: pkg.clear_name || pkg.name || pkg.short_name || '',
            icon: pkg.icon || pkg.icon_url || '',
            type: String(offer.monetization_type || offer.monetizationType || '').toLowerCase(),
            url: offer.urls?.standard_web || offer.standard_web_url || offer.url || '',
            price: offer.retail_price ?? offer.retailPrice ?? null,
            currency: offer.currency || 'USD'
          };
        }).filter((offer) => offer.name && offer.url);
        return slim.length ? slim : null;
      });
  }

  function streamingHost() {
    const existing = document.getElementById(`${NS}-streaming`);
    if (existing) return existing;
    const mount = detailsMount() || document.querySelector('.panelV2');
    if (!mount) return null;
    const host = el('div', { class: `torrent-meta__section ${NS}-section`, id: `${NS}-streaming` },
      el('h3', { class: 'torrent-meta__section-title' },
        el('i', { class: 'fas fa-tv' }),
        document.createTextNode(' Streaming')),
      el('div', { class: `${NS}-body ${NS}-links` }));
    mount.append(host);
    return host;
  }

  function renderStreaming(offers, locale) {
    const host = streamingHost();
    if (!host) return;
    const body = host.querySelector(`.${NS}-body`);
    if (!body || body.children.length) return;

    const seen = new Set();
    for (const offer of offers) {
      const slug = `${offer.name}|${offer.type}`;
      if (seen.has(slug)) continue;
      seen.add(slug);

      const label = JW_MONETIZATION[offer.type] || offer.type || '';
      let price = '';
      if (Number.isFinite(offer.price)) {
        try {
          price = ` ${new Intl.NumberFormat(locale.replace('_', '-'), { style: 'currency', currency: offer.currency }).format(offer.price)}`;
        } catch { price = ` ${offer.price} ${offer.currency}`; }
      }

      const chip = el('a', {
        class: `${NS}-provider`,
        href: offer.url,
        target: '_blank',
        rel: 'noopener noreferrer',
        title: `${offer.name} \u2014 ${label}${price}`
      });
      if (offer.icon) chip.append(el('img', { src: offer.icon.replace('{profile}', 's100'), alt: '' }));
      chip.append(el('span', { text: offer.name }));
      if (label) chip.append(el('span', { class: `${NS}-price`, text: label + price }));
      body.append(chip);
    }
  }

  function startStreaming() {
    const id = imdbId();
    if (!id) return;
    runOnce(`jw:${id}`, async () => {
      const locale = jwLocale();
      const offers = await fetchJustWatch(id, locale, 'movie')
        || await fetchJustWatch(id, locale, 'show');
      if (offers) renderStreaming(offers, locale);
    });
  }
  /* ------------------------------------------------------------------ *
   * Encode analysis (ported from "Encode type" by MiM)
   * ------------------------------------------------------------------ */

  function readPairs(dl) {
    const out = {};
    const kids = [...dl.children];
    for (let i = 0; i < kids.length - 1; i += 1) {
      if (kids[i].tagName === 'DT') out[kids[i].textContent.trim()] = kids[i + 1].textContent.trim();
    }
    return out;
  }

  const GOOD_ME = ['umh', 'esa', 'tesa'];

  function encodeSummary() {
    const mediainfo = document.querySelector('.mediainfo');
    if (!mediainfo || mediainfo.dataset[`${NS}Encode`] === '1') return;

    const encodeSettings = mediainfo.querySelector('.mediainfo__encode-settings code');
    const generalDl = mediainfo.querySelector('.mediainfo__general dl');
    const videoDl = mediainfo.querySelector('.mediainfo__video dl');
    if (!generalDl || !videoDl) return;

    const spec = {};
    if (encodeSettings) {
      for (const chunk of encodeSettings.textContent.split(' / ')) {
        const at = chunk.indexOf('=');
        if (at > 0) spec[chunk.slice(0, at).trim()] = chunk.slice(at + 1).trim();
      }
    }

    const general = readPairs(generalDl);
    const video = readPairs(videoDl);
    const container = general.Format || '';
    const resolution = document.querySelector('.torrent__resolution-link')?.textContent.trim() || '';
    const hdr = video['HDR format'] || 'SDR';

    const formatLine = video.Format || '';
    const isAvc = /^AVC/.test(formatLine);
    if (!isAvc && !/^HEVC/.test(formatLine)) return;
    const videoFormat = isAvc ? 'AVC' : 'HEVC';
    const bits = /8 bits/i.test(`${formatLine} ${video['Bit depth'] || ''}`) ? 8 : 10;

    let dims = (video.Resolution || '').split(/[\u00d7x]/).map((v) => parseInt(v.trim(), 10));
    if (dims.length !== 2 || !Number.isFinite(dims[0])) dims = [0, 0];
    const pixels = dims[0] * dims[1];

    let encType = 'Unknown';
    if (spec.rc === 'crf') encType = `Constant Rate Factor (${spec.crf ?? '?'})`;
    else if (spec.rc === '2pass') encType = `Multi-Pass (${spec.bitrate ?? '?'} kbps)`;
    else if (spec.bitrate) encType = `Single-Pass (${spec.bitrate} kbps)`;

    // The original appended the rate-control verdict to the codec line.
    const formatDd = [...videoDl.querySelectorAll('dd')].find((dd) => /^(AVC|HEVC)/.test(dd.textContent.trim()));
    if (formatDd && !formatDd.dataset[`${NS}Enc`]) {
      formatDd.dataset[`${NS}Enc`] = '1';
      formatDd.textContent = `${formatDd.textContent.trim()} - ${encType}`;
    }

    const dxva = [];
    if (videoFormat !== 'AVC' || bits > 8) dxva.push('Must be AVC 8bit');
    if (pixels > 1920 * 1088) dxva.push('Resolution > 1920x1088');
    const ref = parseInt(spec.ref, 10);
    if (Number.isFinite(ref)) {
      const limits = [[1920 * 864, 4], [1920 * 720, 5], [1280 * 720, 6], [1280 * 648, 9], [1280 * 588, 10], [1280 * 540, 11], [0, 12]];
      for (const [minPixels, maxRef] of limits) {
        if (pixels > minPixels) { if (ref > maxRef) dxva.push(`ref = ${ref} > ${maxRef} max`); break; }
      }
    }
    const analyse = (spec.analyse || '').trim();
    if (analyse && analyse !== '0x3:0x113' && analyse !== '0x3:0x133') {
      dxva.push(`analyse = ${analyse} != (0x3:0x113 or 0x3:0x133)`);
    }
    const vbv = parseInt(spec.vbv_maxrate, 10);
    if (Number.isFinite(vbv) && vbv > 62500) dxva.push(`vbv_maxrate = ${vbv} kbps > 62500 max`);

    const stream = [];
    if (container !== 'MPEG-4') stream.push('Must use mp4 container');
    const aqMode = parseInt(String(spec.aq || spec['aq-mode'] || '').split(':')[0], 10);
    const bframes = parseInt(spec.bframes, 10);
    const lookahead = parseInt(spec['rc-lookahead'] ?? spec.rc_lookahead, 10);

    if (resolution === '1080p' || resolution === '720p') {
      if (videoFormat !== 'AVC') stream.push('Must use x264');
      if (!GOOD_ME.includes(spec.me)) stream.push(`me = ${spec.me || '?'} < umh`);
      if (Number.isFinite(ref) && ref > 3) stream.push(`ref (${ref}) > 3 max`);
      if (Number.isFinite(bframes) && bframes > 6) stream.push(`bframes (${bframes}) > 6 max`);
      if (Number.isFinite(lookahead) && lookahead < 80) stream.push(`rc-lookahead (${lookahead}) < 80 min`);
      if (parseInt(spec.trellis, 10) !== 2) stream.push('trellis must be 2');
      if (aqMode !== 2) stream.push(`aq-mode (${aqMode}) must be 2`);
    } else if (resolution === '2160p') {
      if (videoFormat !== 'HEVC') stream.push('Must use x265');
      if (!hdr.includes('HDR10')) stream.push('Must be HDR10 or HLG');
      if (spec.me && !GOOD_ME.includes(spec.me)) stream.push(`me = ${spec.me} < umh`);
      if (Number.isFinite(ref) && ref > 4) stream.push(`ref (${ref}) > 4 max`);
      if (Number.isFinite(bframes) && bframes > 8) stream.push(`bframes (${bframes}) > 8 max`);
      if (Number.isFinite(lookahead) && lookahead < 80) stream.push(`rc-lookahead (${lookahead}) < 80 min`);
      if ('b-intra' in spec) stream.push('Must use no-b-intra');
      if (Number.isFinite(aqMode) && aqMode < 2) stream.push(`aq-mode (${aqMode}) < 2 min`);
    }

    const addCheck = (label, issues) => {
      const dd = el('dd', { text: issues.length ? `False (${issues.length} issues)` : 'True' });
      if (issues.length) dd.title = issues.join('\n');
      generalDl.append(el('dt', { text: label }), dd);
    };
    addCheck('DXVA Compatible', dxva);
    addCheck('Stream Optimized', stream);
    mediainfo.dataset[`${NS}Encode`] = '1';
  }

  /* ------------------------------------------------------------------ *
   * Blu-ray.com link (rebuild of "show / update Blu-ray.com link")
   * ------------------------------------------------------------------ */

  async function resolveBluray(id) {
    const key = `${NS}:br:${id}`;
    const cached = cacheGet(key, BR_TTL);
    if (cached) return cached;
    const searchUrl = `https://www.blu-ray.com/search/?quicksearch=1&quicksearch_keyword=${id}&section=theatrical`;
    try {
      const res = await gmRequest({ method: 'GET', url: searchUrl, timeout: 20000 });
      if (res.status && res.status !== 200) return searchUrl;
      const doc = new DOMParser().parseFromString(res.responseText || '', 'text/html');
      const first = doc.querySelector('.figure a[href*="/movies/"]') || doc.querySelector('.figure a');
      const href = first?.getAttribute('href');
      if (!href) return searchUrl;
      const url = href.startsWith('http') ? href : `https://www.blu-ray.com${href}`;
      cacheSet(key, url);
      return url;
    } catch {
      return searchUrl;
    }
  }

  async function mountBluray() {
    const id = imdbId();
    if (!id) return;
    const row = linksRow();
    if (!row) return;

    const existing = document.querySelector('.meta__blu-ray a, a[href*="blu-ray.com"]');
    const url = await resolveBluray(id);

    if (existing) {
      // "update": replace a search URL with the resolved product page.
      if (existing.href.includes('/search/') && !url.includes('/search/')) existing.href = url;
      return;
    }
    if (row.querySelector('[data-wd="bluray"]')) return;
    row.append(el('a', {
      href: url,
      target: '_blank',
      rel: 'noopener noreferrer',
      title: 'Blu-ray.com',
      text: 'Blu-ray',
      'data-wd': 'bluray'
    }));
  }

  /* ------------------------------------------------------------------ *
   * Requests / forum links on similar pages (rebuild of
   * "Requests on Similar" and "Comparison Forums on Similar")
   * ------------------------------------------------------------------ */

  function mountSimilarLinks() {
    if (document.getElementById(`${NS}-similar`)) return;
    const heading = document.querySelector('.panel__heading, .torrent-meta__title, h1');
    if (!heading) return;

    const tmdb = path().match(/\/torrents\/similar\/\d+\.(\d+)/)?.[1];
    const query = cleanTitle();
    const links = [];

    if (tmdb) {
      links.push(
        [`/requests?tmdbId=${tmdb}`, 'Requests', `Requests for TMDb ${tmdb}`],
        [`/requests?tmdbId=${tmdb}&unfilled=1`, 'Unfilled', `Unfilled requests for TMDb ${tmdb}`]
      );
    }
    if (query) {
      links.push(
        [`/torrents?name=${encodeURIComponent(query)}`, 'Torrents', 'Torrents for this title'],
        [`/forums/search?q=${encodeURIComponent(query)}`, 'Forums', 'Forum search for this title (route differs per tracker)']
      );
    }
    if (!links.length) return;

    const box = el('div', { class: `${NS}-links`, id: `${NS}-similar` });
    for (const [href, text, title] of links) {
      box.append(el('a', {
        href: `${location.origin}${href}`,
        target: '_blank',
        rel: 'noopener noreferrer',
        title,
        text
      }));
    }
    heading.insertAdjacentElement('afterend', box);
  }

  /* ------------------------------------------------------------------ *
   * Keybinds
   * ------------------------------------------------------------------ */

  const nzbSearch = () => {
    const query = [cleanTitle(), releaseYear()].filter(Boolean).join(' ');
    window.open(`https://nzbgeek.info/geekseek.php?browseincludewords=${encodeURIComponent(query)}`, '_blank', 'noopener');
  };

  const youtubeSearch = () => {
    const query = [cleanTitle(), releaseYear(), 'trailer'].filter(Boolean).join(' ');
    window.open(`https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`, '_blank', 'noopener');
  };

  function openChip(host) {
    const chip = chipFor(host);
    if (!chip) { toast(`${host} link not found on this page`); return; }
    window.open(chip.href, '_blank', 'noopener');
  }

  const KEYBINDS = {
    s: () => openChip('imdb'),
    l: () => openChip('letterboxd'),
    m: () => openChip('tmdb'),
    x: () => {
      const link = document.querySelector('.meta__blu-ray a, a[href*="blu-ray.com"]');
      if (link) window.open(link.href, '_blank', 'noopener');
      else toast('Blu-ray.com link not found on this page');
    },
    d: () => nzbSearch(),
    t: () => youtubeSearch(),
    e: () => { location.href = `${location.origin}${path().replace(/\/$/, '')}/edit`; },
    b: () => { location.href = `${location.origin}/torrents`; }
  };

  let keybindsBound = false;

  function mountKeybinds() {
    if (keybindsBound) return;
    keybindsBound = true;

    document.addEventListener('keydown', (event) => {
      if (event.ctrlKey || event.metaKey || event.altKey || event.repeat) return;
      const active = document.activeElement;
      if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA'
        || active.tagName === 'SELECT' || active.isContentEditable)) return;
      if (document.getElementById(`${NS}-settings-overlay`)) return;

      const key = (event.key || '').toLowerCase();
      if (!/^[a-z]$/.test(key) || !KEYBINDS[key]) return;
      event.preventDefault();
      KEYBINDS[key]();
    });
  }

  /* ------------------------------------------------------------------ *
   * Seeding time indicator
   * ------------------------------------------------------------------ */

  const SEED_TIMES = {
    'aither.cc': '5 days',
    'blutopia.cc': '7 days',
    'darkpeers.org': '5 days',
    'fearnopeer.com': '5 days',
    'lst.gg': '3 days',
    'oldtoons.world': '2 days',
    'onlyencodes.cc': '2 days',
    'reelflix.xyz': '3 days',
    'seedpool.org': '10 days',
    'upload.cx': '2 days',
    'milkie.cc': '0 days',
    'hawke.uno': '5 days',
    'homiehelpdesk.net': '7 days',
    'myanonamouse.net': '3 days',
    'orpheus.network': '3 days',
    'upscalevault.org': '14 days'
  };

  function mountSeedtime() {
    if (document.getElementById(`${NS}-seed`)) return;
    const host = location.hostname.replace(/^www\./i, '');
    const text = SEED_TIMES[host];
    if (!text) return;

    const tip = el('div', { class: `${NS}-seed-tip`, text: `Minimum seeding time: ${text}` });
    const icon = el('div', { class: `${NS}-seed`, text: '\u{1F331}', title: `Minimum seeding time: ${text}` });
    icon.addEventListener('mouseenter', () => { tip.style.display = 'block'; });
    icon.addEventListener('mouseleave', () => { tip.style.display = 'none'; });
    document.body.append(icon, tip);
  }
  /* ------------------------------------------------------------------ *
   * Torrent list: toolbar (filters, quick filter, random)
   * ------------------------------------------------------------------ */

  const torrentTable = () => document.querySelector('table.data-table, .similar-torrents__torrents');

  function resultsPanel() {
    const table = torrentTable();
    const panel = table?.closest('.panelV2') || table?.closest('.panel');
    return panel?.querySelector('.panel__heading, .panel__header') || null;
  }

  function seederCount(row) {
    const cell = row.querySelector('.torrent__seeder-count, td.torrent-search--list__seeders');
    if (!cell) return null;
    const n = parseInt((cell.textContent || '').replace(/[^0-9]/g, ''), 10);
    return Number.isFinite(n) ? n : null;
  }

  const ROW_FILTERS = [
    { key: 'dead', label: '\u2620 Dead', test: (row) => seederCount(row) === 0 },
    { key: 'alive', label: '\u2618 Alive', test: (row) => (seederCount(row) ?? 0) > 0 },
    { key: 'freeleech', label: '\u2B50 Freeleech', test: (row) => !!row.querySelector('.torrent-icons__freeleech') },
    { key: 'internal', label: '\u2605 Internal', test: (row) => !!row.querySelector('.torrent-icons__internal') }
  ];

  let activeRowFilter = null;
  let quickFilterText = '';

  function applyRowVisibility() {
    const table = torrentTable();
    if (!table) return;
    const rows = [...table.querySelectorAll('tbody tr')];
    const filter = ROW_FILTERS.find((f) => f.key === activeRowFilter);
    let shown = 0;
    for (const row of rows) {
      let visible = true;
      if (filter && !filter.test(row)) visible = false;
      if (visible && quickFilterText) {
        visible = (row.textContent || '').toLowerCase().includes(quickFilterText);
      }
      row.style.display = visible ? '' : 'none';
      if (visible) shown += 1;
    }
    const counter = document.querySelector(`#${NS}-toolbar .${NS}-count`);
    if (counter) counter.textContent = (activeRowFilter || quickFilterText) ? `${shown}/${rows.length} shown` : '';
  }

  function mountToolbar() {
    const panel = resultsPanel();
    const table = torrentTable();
    if (!panel || !table || document.getElementById(`${NS}-toolbar`)) return;

    const bar = el('div', { class: `${NS}-toolbar`, id: `${NS}-toolbar` });

    if (settings.quickFilter) {
      const input = el('input', { type: 'search', placeholder: 'Filter torrents\u2026', 'aria-label': 'Filter torrents' });
      input.addEventListener('input', () => {
        quickFilterText = input.value.trim().toLowerCase();
        applyRowVisibility();
      });
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') { input.value = ''; quickFilterText = ''; applyRowVisibility(); }
      });
      bar.append(input);
    }

    if (settings.torrentFilters) {
      for (const filter of ROW_FILTERS) {
        const button = el('button', { type: 'button', 'aria-pressed': 'false', text: filter.label, title: filter.label });
        button.addEventListener('click', (event) => {
          event.preventDefault();
          event.stopPropagation();
          activeRowFilter = activeRowFilter === filter.key ? null : filter.key;
          bar.querySelectorAll('button[aria-pressed]').forEach((btn) => {
            btn.setAttribute('aria-pressed', String(btn === button && activeRowFilter === filter.key));
          });
          applyRowVisibility();
        });
        bar.append(button);
      }
    }

    if (settings.randomTorrent) {
      // Pick from the rows on screen: ids are not contiguous per tracker.
      const links = [...table.querySelectorAll('tbody a[href*="/torrents/"]')];
      if (links.length) {
        const button = el('button', { type: 'button', text: '\u{1F3B2} Random', title: 'Open a random torrent from this page' });
        button.addEventListener('click', (event) => {
          event.preventDefault();
          location.href = links[Math.floor(Math.random() * links.length)].href;
        });
        bar.append(button);
      }
    }

    bar.append(el('span', { class: `${NS}-count` }));
    panel.append(bar);
  }

  /* ------------------------------------------------------------------ *
   * Table sorting
   * ------------------------------------------------------------------ */

  const SORT_UNITS = { B: 1, KB: 1e3, MB: 1e6, GB: 1e9, TB: 1e12, KIB: 1024, MIB: 1048576, GIB: 1073741824, TIB: 1099511627776 };

  function parseSize(text) {
    const match = String(text).match(/([\d.]+)\s*([A-Za-z]+)/);
    if (!match) return 0;
    return parseFloat(match[1]) * (SORT_UNITS[match[2].toUpperCase()] || 1);
  }

  const parseCount = (text) => parseInt(String(text).replace(/[^0-9]/g, ''), 10) || 0;

  function parseAge(cell) {
    const time = cell.querySelector('time[datetime]');
    if (time) {
      const ts = Date.parse(time.getAttribute('datetime'));
      if (Number.isFinite(ts)) return ts;
    }
    return 0;
  }

  const SORT_SPECS = [
    { name: 'Name', match: /name|title/i, parse: (cell) => (cell.textContent || '').trim(), type: 'string' },
    { name: 'Size', match: /size/i, parse: (cell) => parseSize(cell.textContent), type: 'number' },
    { name: 'Age', match: /age|added/i, parse: parseAge, type: 'number' },
    { name: 'Seeders', match: /seed/i, parse: (cell) => parseCount(cell.textContent), type: 'number' },
    { name: 'Leechers', match: /leech/i, parse: (cell) => parseCount(cell.textContent), type: 'number' },
    { name: 'Completed', match: /completed|snatch/i, parse: (cell) => parseCount(cell.textContent), type: 'number' }
  ];

  // UNIT3D renders some headers as icons only, so fall back to title/class.
  function headerName(th) {
    const text = (th.textContent || '').trim();
    if (text) return text;
    if (th.getAttribute('title')) return th.getAttribute('title').trim();
    const cls = [...th.classList].find((c) => c.startsWith('torrent-search--list__') && c.endsWith('-header'));
    return cls ? cls.replace('torrent-search--list__', '').replace('-header', '') : '';
  }

  const specFor = (th) => SORT_SPECS.find((spec) => spec.match.test(headerName(th))) || null;

  function mountSort() {
    const table = torrentTable();
    if (!table || table.dataset[`${NS}Sort`] === '1') return;
    const tbody = table.querySelector('tbody');
    const headers = [...table.querySelectorAll('thead th')];
    if (!tbody || headers.length < 2) return;
    table.dataset[`${NS}Sort`] = '1';

    const state = { index: -1, desc: true };
    const key = `${NS}:sort:${location.hostname}`;

    const sortBy = (index, spec, desc) => {
      const rows = [...tbody.querySelectorAll('tr')];
      rows.sort((a, b) => {
        const cellA = a.children[index];
        const cellB = b.children[index];
        if (!cellA || !cellB) return 0;
        const valueA = spec.parse(cellA);
        const valueB = spec.parse(cellB);
        const result = spec.type === 'string'
          ? String(valueA).localeCompare(String(valueB))
          : valueA - valueB;
        return desc ? -result : result;
      });
      rows.forEach((row) => tbody.append(row));

      state.index = index;
      state.desc = desc;
      store.set(key, { index, desc });

      headers.forEach((th, i) => {
        th.querySelector(`.${NS}-sort-ind`)?.remove();
        if (i === index) th.append(el('span', { class: `${NS}-sort-ind`, text: desc ? '\u25BC' : '\u25B2' }));
      });
      applyRowVisibility();
    };

    headers.forEach((th, index) => {
      const spec = specFor(th);
      if (!spec) return;
      th.classList.add(`${NS}-sortable`);
      th.title = `Sort by ${spec.name}`;
      th.addEventListener('click', () => {
        const desc = state.index === index ? !state.desc : true;
        sortBy(index, spec, desc);
      });
    });

    const saved = store.get(key, null);
    if (saved && Number.isInteger(saved.index) && saved.index < headers.length) {
      const spec = specFor(headers[saved.index]);
      if (spec) sortBy(saved.index, spec, saved.desc !== false);
    }
  }

  /* ------------------------------------------------------------------ *
   * Row highlighting
   * ------------------------------------------------------------------ */

  function highlightRows() {
    const table = torrentTable();
    if (!table) return;
    for (const row of table.querySelectorAll('tbody tr')) {
      const freeleech = !!row.querySelector('.torrent-icons__freeleech');
      const highspeed = !!row.querySelector('.torrent-icons__highspeed');
      row.classList.toggle(`${NS}-row-fl`, freeleech);
      row.classList.toggle(`${NS}-row-hs`, !freeleech && highspeed);
      row.classList.toggle(`${NS}-row-internal`, !!row.querySelector('.torrent-icons__internal'));
    }
  }

  /* ------------------------------------------------------------------ *
   * Resolution quick filters
   * ------------------------------------------------------------------ */

  const RES_GROUPS = [
    { key: 'uhd', label: 'Any UHD', pattern: /(2160|4320|4k|uhd)/i },
    { key: 'hd', label: 'Any HD', pattern: /(720|1080|\bhd\b)/i },
    { key: 'sd', label: 'Any SD', pattern: /(480|576|\bsd\b)/i }
  ];

  const resolutionLabel = (input) => (input.closest('label')?.textContent || input.parentElement?.textContent || '');

  function mountResolutionBar() {
    if (document.getElementById(`${NS}-res`)) return;

    const legend = [...document.querySelectorAll('legend, .form__legend')]
      .find((node) => /^resolution$/i.test((node.textContent || '').trim()));
    if (!legend) return;

    const group = legend.closest('.form__group') || legend.parentElement;
    if (!group) return;

    const fieldset = group.querySelector('.form__fieldset-checkbox-container') || group;
    const inputs = [...fieldset.querySelectorAll('input[type="checkbox"]')];
    if (inputs.length < 2) return;

    const buckets = new Map();
    for (const input of inputs) {
      const haystack = `${input.value} ${resolutionLabel(input)}`;
      const bucket = RES_GROUPS.find((candidate) => candidate.pattern.test(haystack));
      if (!bucket) continue;
      if (!buckets.has(bucket.key)) buckets.set(bucket.key, []);
      buckets.get(bucket.key).push(input);
    }
    if (!buckets.size) return;

    const bar = el('div', { class: `${NS}-resbar`, id: `${NS}-res` });

    for (const bucket of RES_GROUPS) {
      const targets = buckets.get(bucket.key);
      if (!targets?.length) continue;
      const button = el('button', {
        type: 'button',
        'aria-pressed': 'false',
        text: bucket.label,
        title: targets.map((input) => resolutionLabel(input).trim()).join(', ')
      });
      button.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        const next = button.getAttribute('aria-pressed') !== 'true';
        button.setAttribute('aria-pressed', String(next));
        for (const input of targets) {
          if (input.checked === next) continue;
          input.checked = next;
          input.dispatchEvent(new Event('change', { bubbles: true }));
        }
      });
      bar.append(button);
    }

    const clear = el('button', { type: 'button', text: 'Clear', title: 'Uncheck every resolution' });
    clear.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      bar.querySelectorAll('button[aria-pressed]').forEach((btn) => btn.setAttribute('aria-pressed', 'false'));
      for (const input of inputs) {
        if (!input.checked) continue;
        input.checked = false;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });
    bar.append(clear);
    fieldset.insertAdjacentElement('afterend', bar);
  }

  /* ------------------------------------------------------------------ *
   * Poster hover zoom
   * ------------------------------------------------------------------ */

  function mountPosterZoom() {
    if (document.getElementById(`${NS}-zoom`)) return;

    const SELECTOR = '.torrent-search--list__poster-img, .torrent-search--list__poster, .torrent-search--poster__poster, .torrent-card__image, .torrent-search--grouped__poster';
    if (!document.querySelector(SELECTOR)) return;

    const overlay = el('div', { class: `${NS}-zoom`, id: `${NS}-zoom` });
    document.body.append(overlay);
    let active = null;

    const sourceFor = (node) => {
      const img = node.tagName === 'IMG' ? node : node.querySelector('img');
      if (!img) return null;
      const src = img.currentSrc || img.src || img.dataset.src || img.dataset.lazySrc;
      if (!src) return null;
      return src.replace(/\/w\d+(?:_and_h\d+_bestv2)?\//, '/w500/');
    };

    document.addEventListener('mouseover', (event) => {
      const node = event.target.closest?.(SELECTOR);
      if (!node || node === active) return;
      const src = sourceFor(node);
      if (!src) return;
      active = node;
      overlay.style.backgroundImage = `url("${src}")`;
      overlay.style.display = 'block';
    });

    document.addEventListener('mousemove', (event) => {
      if (!active) return;
      const W = 300, H = 450, PAD = 12;
      let left = event.clientX + 18;
      if (left + W + PAD > window.innerWidth) left = event.clientX - W - 18;
      left = Math.max(PAD, left);
      let top = event.clientY - H / 2;
      top = Math.max(PAD, Math.min(top, window.innerHeight - H - PAD));
      overlay.style.left = `${left}px`;
      overlay.style.top = `${top}px`;
    });

    document.addEventListener('mouseout', (event) => {
      const node = event.target.closest?.(SELECTOR);
      if (!node) return;
      const to = event.relatedTarget;
      if (to && node.contains(to)) return;
      active = null;
      overlay.style.display = 'none';
    });
  }

  /* ------------------------------------------------------------------ *
   * Search by meta link
   * ------------------------------------------------------------------ */

  const META_SITES = [
    { input: 'imdbId', pattern: /imdb\.com\/title\/(tt\d{6,})/i, id: (m) => m[1] },
    { input: 'tmdbId', pattern: /themoviedb\.org\/(movie|tv)\/(\d+)/i, id: (m) => m[2], type: (m) => (m[1].toLowerCase() === 'tv' ? 'tv' : 'movie') },
    { input: 'tvdbId', pattern: /thetvdb\.com\/series\/(\d+)/i, id: (m) => m[1], type: () => 'tv' },
    { input: 'malId', pattern: /myanimelist\.net\/anime\/(\d+)/i, id: (m) => m[1], type: () => 'tv' }
  ];

  function setField(input, value) {
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function setCategory(type) {
    const boxes = [...document.querySelectorAll('input[type="checkbox"][wire\\:model\\.live="categoryIds"]')];
    const wanted = type === 'tv' ? '2' : '1';
    for (const box of boxes) {
      if (box.value !== '1' && box.value !== '2') continue; // leave custom categories alone
      const should = box.value === wanted;
      if (box.checked === should) continue;
      box.checked = should;
      box.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }

  function fillFromMetaUrl(raw) {
    const url = raw.trim();
    if (!/^https?:\/\//i.test(url)) return false;

    for (const site of META_SITES) {
      const match = url.match(site.pattern);
      const target = document.getElementById(site.input);
      if (!match || !target) continue;

      // A pasted link replaces whatever the other id boxes held.
      for (const field of [document.getElementById('name'), ...META_SITES.map((s) => document.getElementById(s.input))]) {
        if (field?.value) setField(field, '');
      }
      const id = site.id(match);
      setField(target, id);
      if (site.type) setCategory(site.type(match));
      toast(`Filled ${site.input} with ${id}`);
      return true;
    }
    return false;
  }

  function mountSearchByLink() {
    const searchBox = document.getElementById('name');
    if (!searchBox || searchBox.dataset[`${NS}Bound`] === '1') return;
    searchBox.dataset[`${NS}Bound`] = '1';

    const handler = debounce(() => {
      const raw = searchBox.value.trim();
      if (raw) fillFromMetaUrl(raw);
    }, 120);

    searchBox.addEventListener('input', handler);
    searchBox.addEventListener('paste', () => setTimeout(handler, 0));
  }

  /* ------------------------------------------------------------------ *
   * TMDB ID autofill on upload / request pages
   * ------------------------------------------------------------------ */

  const TMDB_GENRES = {
    28: 'Action', 12: 'Adventure', 16: 'Animation', 35: 'Comedy', 80: 'Crime',
    99: 'Documentary', 18: 'Drama', 10751: 'Family', 14: 'Fantasy', 36: 'History',
    27: 'Horror', 10402: 'Music', 9648: 'Mystery', 10749: 'Romance', 878: 'Science Fiction',
    10770: 'TV Movie', 53: 'Thriller', 10752: 'War', 37: 'Western'
  };

  async function fetchTmdbIds() {
    const titleInput = document.getElementById('title');
    const category = document.getElementById('autocat') || document.getElementById('category_id');
    if (!titleInput || !category) return;

    const raw = titleInput.value.trim();
    if (!raw) { toast('Enter a title first'); return; }

    const type = String(category.value) === '2' ? 'tv' : 'movie';
    const year = raw.match(/\b(19|20)\d{2}\b/)?.[0] || '';
    const query = raw.replace(/\b(19|20)\d{2}\b/g, '').replace(/\b\d{3,4}[pi]\b/gi, '').trim();

    const key = encodeURIComponent(settings.tmdbKey);
    const searchUrl = `https://api.themoviedb.org/3/search/${type}?api_key=${key}&language=en-US`
      + `&query=${encodeURIComponent(query)}&page=1&include_adult=false${year ? `&year=${year}` : ''}`;

    try {
      const search = parseJson((await gmRequest({ url: searchUrl, timeout: 20000 })).responseText);
      const hit = search?.results?.[0];
      if (!hit) { toast('No TMDb match'); return; }

      const ext = parseJson((await gmRequest({
        url: `https://api.themoviedb.org/3/${type}/${hit.id}/external_ids?api_key=${key}`,
        timeout: 20000
      })).responseText) || {};

      const set = (id, value) => {
        const field = document.getElementById(id);
        if (field && value) setField(field, String(value));
      };
      set('autotmdb', hit.id);
      set('autoimdb', (ext.imdb_id || '').replace('tt', ''));
      set('autotvdb', ext.tvdb_id);
      set('autokeywords', (hit.genre_ids || []).map((g) => TMDB_GENRES[g]).filter(Boolean).join(', '));

      toast(`TMDb: ${hit.title || hit.name} (${hit.id})`);
    } catch (e) {
      warn('TMDb request failed', e?.message || e);
      toast('TMDb lookup failed');
    }
  }

  function mountAutofill() {
    if (document.getElementById(`${NS}-fetch`)) return;
    if (!settings.tmdbKey) return;
    const form = document.querySelector('#upload-form, .panelV2 form');
    if (!form || !document.getElementById('title')) return;

    const button = el('button', {
      type: 'button',
      id: `${NS}-fetch`,
      class: 'form__button form__button--text',
      text: 'Fetch IDs',
      title: 'Fill TMDb/IMDb/TVDB IDs from the title'
    });
    button.addEventListener('click', (event) => {
      event.preventDefault();
      fetchTmdbIds();
    });
    form.prepend(el('div', { class: `${NS}-toolbar` }, button,
      el('span', { class: `${NS}-muted`, text: 'Title + year, pick a category, then fetch.' })));
  }

  /* ------------------------------------------------------------------ *
   * Chat bot hider
   * ------------------------------------------------------------------ */

  let hideBots = true;

  function mountBotHider() {
    const container = document.querySelector('.chatroom__messages, #chatbox__messages, .chatbox__messages');
    if (!container) return;

    const names = (settings.botNames || '').split(',').map((n) => n.trim()).filter(Boolean);

    const apply = () => {
      for (const node of container.querySelectorAll('li, article, .chatbox-message')) {
        const text = (node.textContent || '').toLowerCase();
        const isBot = hideBots && names.some((name) => name && text.includes(name.toLowerCase()));
        node.classList.toggle(`${NS}-hidden`, isBot);
      }
    };

    apply();

    if (document.getElementById(`${NS}-bh`)) return;
    const header = document.querySelector('#chatbox_header .panel__actions, .chatbox__header .panel__actions, .panel__heading');
    if (!header) return;

    const box = el('input', { type: 'checkbox', id: `${NS}-bh` });
    box.checked = hideBots;
    box.addEventListener('change', () => { hideBots = box.checked; apply(); });
    header.append(el('label', { class: `${NS}-bh-toggle`, for: `${NS}-bh` }, box, el('span', { text: 'Hide bots' })));
  }

  /* ------------------------------------------------------------------ *
   * Forum bookmarks
   * ------------------------------------------------------------------ */

  const FB_KEY = `${NS}:bookmarks`;

  const fbLoad = () => store.get(FB_KEY, []) || [];
  const fbSave = (list) => store.set(FB_KEY, list.slice(0, 200));

  function fbPostId() {
    const fromPath = path().match(/\/forums?\/topics\/\d+\/posts\/(\d+)/);
    if (fromPath) return fromPath[1];
    const fromQuery = location.search.match(/[?&]post=(\d+)/);
    return fromQuery ? fromQuery[1] : null;
  }

  function fbRenderPanel() {
    const panel = document.getElementById(`${NS}-fb-panel`);
    if (!panel) return;
    const list = fbLoad();
    panel.textContent = '';
    panel.append(el('div', { style: 'display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;' },
      el('strong', { text: `Bookmarks (${list.length})` }),
      el('button', { type: 'button', text: '\u00D7', onclick: () => { panel.style.display = 'none'; } })));

    if (!list.length) {
      panel.append(el('div', { class: `${NS}-muted`, text: 'No bookmarks yet.' }));
      return;
    }
    for (const entry of list) {
      const item = el('div', { class: `${NS}-fb-item` });
      const link = el('a', { href: entry.url, text: entry.title || entry.url });
      const remove = el('button', { type: 'button', text: '\u2715', title: 'Remove' });
      remove.addEventListener('click', () => {
        fbSave(fbLoad().filter((b) => b.id !== entry.id));
        fbRenderPanel();
      });
      item.append(el('div', {}, link, el('div', { class: `${NS}-muted`, text: entry.topic || '' })), remove);
      panel.append(item);
    }
  }

  function mountForumBookmarks() {
    const id = fbPostId();
    if (!id) return;

    const toolbar = document.querySelector('.post__toolbar, .post__actions, .topic__actions');
    if (toolbar && !document.querySelector(`#${NS}-fb-btn`)) {
      const saved = fbLoad().some((b) => b.id === id);
      const button = el('button', {
        type: 'button',
        id: `${NS}-fb-btn`,
        class: `${NS}-fb-btn`,
        text: saved ? '\u2605 Saved' : '\u2606 Bookmark'
      });
      button.addEventListener('click', (event) => {
        event.preventDefault();
        const list = fbLoad();
        if (list.some((b) => b.id === id)) {
          fbSave(list.filter((b) => b.id !== id));
          button.textContent = '\u2606 Bookmark';
        } else {
          fbSave([{
            id,
            url: location.href.split('?')[0],
            title: (document.title || '').slice(0, 160),
            topic: document.querySelector('.topic-title, h2.panel__heading')?.textContent.trim().slice(0, 160) || '',
            ts: Date.now()
          }, ...list]);
          button.textContent = '\u2605 Saved';
        }
      });

      if (toolbar.classList.contains('post__toolbar')) {
        toolbar.append(el('li', { class: 'post__toolbar-item' }, button));
      } else {
        toolbar.append(button);
      }
    }

    if (document.getElementById(`${NS}-fb-toggle`)) return;
    const toggle = el('button', { type: 'button', id: `${NS}-fb-toggle`, class: `${NS}-fb-toggle`, text: '\u2605 Bookmarks' });
    const panel = el('div', { class: `${NS}-fb-panel`, id: `${NS}-fb-panel` });
    toggle.addEventListener('click', () => {
      const open = panel.style.display === 'block';
      panel.style.display = open ? 'none' : 'block';
      if (!open) fbRenderPanel();
    });
    document.body.append(toggle, panel);
  }

  /* ------------------------------------------------------------------ *
   * Time adjuster
   * ------------------------------------------------------------------ */

  function adjustTimes() {
    for (const node of document.querySelectorAll('time[datetime]')) {
      const iso = node.getAttribute('datetime');
      if (!iso) continue;
      const date = new Date(iso);
      if (Number.isNaN(date.getTime())) continue;
      node.title = date.toLocaleString();
    }
  }

  /* ------------------------------------------------------------------ *
   * Settings panel + menu
   * ------------------------------------------------------------------ */

  const TOGGLES = [
    ['linkNewTab', 'External links open in a new tab'],
    ['copyTitle', 'Copy-title button'],
    ['imdbPanel', 'IMDb technical specs & parental guide'],
    ['ratings', 'IMDb / Letterboxd / RT / Metacritic ratings + average'],
    ['wikidata', 'Wikidata metadata chips'],
    ['streaming', 'JustWatch streaming links'],
    ['encodeInfo', 'Encode analysis in Mediainfo (DXVA / stream optimised)'],
    ['blurayLink', 'Blu-ray.com link'],
    ['keybinds', 'Keyboard shortcuts (s l m x d t e b)'],
    ['seedtime', 'Seeding-time indicator'],
    ['torrentFilters', 'Torrent filters (dead / freeleech / internal)'],
    ['quickFilter', 'Quick text filter for torrent lists'],
    ['tableSorting', 'Sortable torrent table'],
    ['randomTorrent', 'Random torrent button'],
    ['highlighter', 'Row highlighting (freeleech / internal)'],
    ['searchByLinks', 'Search by meta link'],
    ['resolutionFilters', 'Resolution quick filters'],
    ['posterZoom', 'Poster hover zoom'],
    ['autofillIds', 'TMDb ID autofill on upload / request pages'],
    ['botHider', 'Hide bot messages in chat'],
    ['forumBookmarks', 'Forum post bookmarks'],
    ['timeAdjuster', 'Show local time in date tooltips']
  ];

  function openSettingsPanel() {
    if (document.getElementById(`${NS}-settings-overlay`)) return;
    const overlay = el('div', { class: `${NS}-overlay`, id: `${NS}-settings-overlay` });
    overlay.addEventListener('click', (event) => { if (event.target === overlay) overlay.remove(); });

    const panel = el('div', { class: `${NS}-settings`, role: 'dialog', 'aria-label': 'UNIT3D Toolkit settings' });
    panel.append(el('h3', { text: 'UNIT3D Toolkit' }));

    const list = el('div', { class: `${NS}-settings-list` });
    for (const [key, label] of TOGGLES) {
      const box = el('input', { type: 'checkbox' });
      box.checked = !!settings[key];
      box.addEventListener('change', () => { settings[key] = box.checked; });
      list.append(el('label', { class: `${NS}-settings-row` }, box, el('span', { text: label })));
    }
    panel.append(list);

    const addField = (key, label, placeholder) => {
      const input = el('input', { type: 'text', placeholder, value: settings[key] || '' });
      input.addEventListener('input', () => { settings[key] = input.value.trim(); });
      panel.append(el('label', { class: `${NS}-settings-field` }, el('span', { text: label }), input));
    };
    addField('omdbKey', 'OMDb API key (Rotten Tomatoes / Metacritic scores)', 'free key from omdbapi.com');
    addField('tmdbKey', 'TMDb API key (ID autofill)', 'themoviedb.org/settings/api');
    addField('botNames', 'Hidden chat names (comma separated)', 'SystemBot');

    const save = el('button', { type: 'button', text: 'Save & reload' });
    save.addEventListener('click', () => { saveSettings(); location.reload(); });
    const close = el('button', { type: 'button', text: 'Close' });
    close.addEventListener('click', () => overlay.remove());
    panel.append(el('div', { class: `${NS}-settings-actions` }, save, close));

    overlay.append(panel);
    document.body.append(overlay);
  }

  function registerMenus() {
    if (typeof GM_registerMenuCommand !== 'function') return;
    GM_registerMenuCommand('UNIT3D Toolkit settings', openSettingsPanel);
    GM_registerMenuCommand('Clear cached metadata', () => { clearCache(); toast('Cache cleared'); });
  }

  /* ------------------------------------------------------------------ *
   * Lifecycle
   * ------------------------------------------------------------------ */

  function refresh() {
    if (!document.body) return;

    if (settings.linkNewTab) linkifyExternalLinks();
    if (settings.copyTitle) mountCopyButton();
    if (settings.searchByLinks) mountSearchByLink();
    if (settings.seedtime) mountSeedtime();

    if (isDetailPage()) {
      if (settings.imdbPanel || settings.ratings) startImdb();
      if (settings.wikidata) startWikidata();
      if (settings.streaming) startStreaming();
      if (settings.blurayLink) runOnce('bluray', mountBluray);
      if (settings.keybinds) mountKeybinds();
    }

    if (settings.encodeInfo) encodeSummary();
    if (isSimilarPage()) mountSimilarLinks();

    if (isListPage()) {
      if (settings.torrentFilters || settings.quickFilter || settings.randomTorrent) mountToolbar();
      if (settings.tableSorting) mountSort();
      if (settings.highlighter) highlightRows();
      if (settings.resolutionFilters) mountResolutionBar();
      if (settings.posterZoom) mountPosterZoom();
    }

    if (isUploadPage() && settings.autofillIds) mountAutofill();
    if (isChatPage() && settings.botHider) mountBotHider();
    if (isForumPage() && settings.forumBookmarks) mountForumBookmarks();
    if (settings.timeAdjuster) adjustTimes();
  }

  const refreshDebounced = debounce(refresh, 250);

  function init() {
    if (!isUnit3dPage()) return;
    injectCss();
    registerMenus();
    refresh();
    new MutationObserver(refreshDebounced).observe(document.body, { childList: true, subtree: true });
    setTimeout(refresh, 1000);
    setTimeout(refresh, 2500);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
