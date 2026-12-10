(() => {
  const isX = /(^|\.)(x|twitter)\.com$/.test(location.hostname);
  const match = isX
    ? url => /\/graphql\/[^/]+\/HomeTimeline\b/.test(url)
    : url => /\/(api\/)?graphql\b/.test(url);
  const post = (type, data = {}) => window.postMessage({ __smb: type, ...data }, location.origin);
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const origFetch = window.fetch;

  let template = null;
  let cursor = null;
  let paging = false;
  let stopped = false;
  let threadsPagerDoc = null;
  let wantPaging = false;
  let seenBefore = [];
  let seenNoted = false;
  const xSeen = new Set();
  const observers = new Set();

  // IntersectionObserver wrapper — minimized windows never fire it, so kick() fires it by hand
  const OrigIO = window.IntersectionObserver;
  if (OrigIO) {
    window.IntersectionObserver = class extends OrigIO {
      constructor(cb, opts) {
        super(cb, opts);
        this.__smbCb = cb;
        this.__smbTargets = new Set();
        observers.add(this);
      }
      observe(t) { this.__smbTargets.add(t); return super.observe(t); }
      unobserve(t) { this.__smbTargets.delete(t); return super.unobserve(t); }
      disconnect() { this.__smbTargets.clear(); return super.disconnect(); }
    };
  }

  function kick() {
    for (const o of observers) {
      const targets = [...o.__smbTargets].filter(t => t.isConnected);
      if (!targets.length) continue;
      const entries = targets.map(target => {
        const r = target.getBoundingClientRect();
        return { target, isIntersecting: true, intersectionRatio: 1, time: performance.now(), boundingClientRect: r, intersectionRect: r, rootBounds: null };
      });
      try { o.__smbCb(entries, o); } catch {}
    }
  }

  const plainHeaders = h => {
    const out = {};
    if (!h) return out;
    if (h instanceof Headers) h.forEach((v, k) => { out[k] = v; });
    else if (Array.isArray(h)) for (const [k, v] of h) out[k] = v;
    else Object.assign(out, h);
    return out;
  };

  function walk(node, fn, depth = 0) {
    if (!node || typeof node !== 'object') return;
    if (fn(node, depth) === false) return;
    for (const k in node) walk(node[k], fn, depth + 1);
  }

  function parseAll(text) {
    const s = String(text).replace(/^\s*for\s*\(;;\);/, '');
    try { return [JSON.parse(s)]; } catch {}
    return s.split('\n').map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  }

  let xCursorInfo = '';

  // xCursor — bottom cursor of a HomeTimeline response
  function xCursor(text) {
    let c = null;
    const kinds = new Set();
    for (const root of parseAll(text)) {
      walk(root, o => {
        const type = o.cursorType || o.cursor_type;
        if (type) kinds.add(type);
        if (typeof o.entryId === 'string' && /^cursor-/.test(o.entryId)) kinds.add(o.entryId.split('-').slice(0, 2).join('-'));
        if (type && /bottom/i.test(type) && typeof o.value === 'string') c = o.value;
        else if (!c && typeof o.entryId === 'string' && /^cursor-bottom/.test(o.entryId)) c = o.content?.value || o.content?.itemContent?.value || null;
      });
    }
    xCursorInfo = `cursor kinds: ${[...kinds].join(', ') || 'none'}, ${String(text).length} chars`;
    return c;
  }

  let lastInfo = '';
  const seenNames = new Set();

  // threadsCursor — end_cursor of the shallowest connection, which is the feed itself
  function threadsCursor(text) {
    let c = null;
    let best = Infinity;
    const infos = [];
    for (const root of parseAll(text)) {
      walk(root, (o, depth) => {
        if (!o.page_info || !Array.isArray(o.edges)) return;
        infos.push(`depth ${depth} edges ${o.edges.length} next ${o.page_info.has_next_page}`);
        if (depth < best && o.page_info.has_next_page && o.page_info.end_cursor) {
          best = depth;
          c = o.page_info.end_cursor;
        }
      });
    }
    lastInfo = infos.join('; ') || `no page_info, ${String(text).length} chars, starts ${String(text).slice(0, 80)}`;
    return c;
  }

  const threadsName = body => new URLSearchParams(body || '').get('fb_api_req_friendly_name') || '';
  const isThreadsFeedQuery = name => /Feed\w*Query$/.test(name) && !/Custom|Picker|Feedback/.test(name);

  const note = text => post('note', { text });

  function onResponse(req, text, replay) {
    post('payload', { body: text });
    if (isX) {
      if (!replay && !template) {
        template = req;
        note(`feed request seen (${req.method}, ${Object.keys(req.headers).length} headers)`);
      }
      for (const m of String(text).matchAll(/"entryId":"tweet-(\d+)"/g)) xSeen.add(m[1]);
      cursor = xCursor(text) || cursor;
      if (!cursor) note(`no next-page cursor yet (${xCursorInfo})`);
      resumeIfReady();
      return;
    }
    const name = threadsName(req.body);
    if (seenNames.size < 12 && !seenNames.has(name)) seenNames.add(name);
    if (!isThreadsFeedQuery(name)) return;

    if (!replay && (!template || /Pagination/.test(name))) {
      template = req;
      dataOverrides = {};
      let vars = {};
      try { vars = JSON.parse(new URLSearchParams(req.body).get('variables') || '{}'); } catch {}
      const shown = Object.fromEntries(Object.entries(vars).filter(([k]) => !/^__relay_internal__/.test(k) && k !== 'data'));
      note(`feed request seen (${name}); variables ${shape(shown)}; data keys ${Object.keys(vars.data || {}).join(', ') || 'none'}; ${viewInfoShape(vars.data)}; ${stateShape(vars.data?.feed_state)}`);
      if (!keysNoted) { keysNoted = true; note(`response layout ${responseKeys(text)}`); }
    }
    cursor = threadsCursor(text) || cursor;
    recordEdges(text);
    adoptState(text);
    const fresh = countNew(text);
    if (pagesNoted < 25) {
      pagesNoted++;
      note(`${replay ? 'copied' : 'page'} request: ${lastInfo}; ${fresh}`);
    }
    resumeIfReady();
  }

  let pagesNoted = 0;
  let keysNoted = false;

  // responseKeys — field names of the first levels of a feed response, no values
  function responseKeys(text) {
    const root = parseAll(text)[0];
    const keys = (o, depth) => {
      if (Array.isArray(o)) return `[${o.length}]`;
      if (!o || typeof o !== 'object') return '';
      if (depth > 3) return '{…}';
      return `{${Object.keys(o).filter(k => !/^\d+$/.test(k)).slice(0, 12).map(k => k + keys(o[k], depth + 1)).join(', ')}}`;
    };
    return keys(root, 0) || 'none';
  }
  const seenCodes = new Set();
  const postIds = new Map();
  let dataOverrides = {};
  let stateFromResponse = false;
  let viewInfoNoted = false;

  // countNew — Threads posts in a response that weren't in earlier pages
  function countNew(text) {
    let total = 0;
    let fresh = 0;
    for (const root of parseAll(text)) {
      walk(root, o => {
        if (typeof o.code !== 'string' || !o.taken_at) return;
        total++;
        if (!postIds.has(o.code)) postIds.set(o.code, { pk: o.pk != null ? String(o.pk) : null, id: o.id != null ? String(o.id) : null, code: o.code });
        if (!seenCodes.has(o.code)) { seenCodes.add(o.code); fresh++; }
      });
    }
    return `${fresh} new of ${total}`;
  }

  const KEEP_DATA = /^(session_id|reason|pagination_source|feed_view_info)$/;

  // adoptState — takes updated feed state strings from a response, e.g. feed_state
  function adoptState(text) {
    if (!template) return;
    let data;
    try { data = JSON.parse(new URLSearchParams(template.body).get('variables') || '{}').data; } catch {}
    if (!data || typeof data !== 'object') return;
    const wanted = Object.keys(data).filter(k => typeof data[k] === 'string' && !KEEP_DATA.test(k));
    if (!wanted.length) return;
    for (const root of parseAll(text)) {
      walk(root, o => {
        for (const k of wanted) if (typeof o[k] === 'string' && o[k]) {
          dataOverrides[k] = o[k];
          if (k === 'feed_state') stateFromResponse = true;
        }
      });
    }
  }

  function parseViewInfo(data) {
    if (!data || typeof data.feed_view_info !== 'string') return null;
    try {
      const list = JSON.parse(data.feed_view_info);
      return Array.isArray(list) ? list : null;
    } catch { return null; }
  }

  // viewInfoShape — entry count and keys of feed_view_info, no values
  function viewInfoShape(data) {
    if (!data || !('feed_view_info' in data)) return 'no feed_view_info';
    const list = parseViewInfo(data);
    if (!list) return `feed_view_info ${typeof data.feed_view_info}, not a list`;
    const idKey = list[0] && typeof list[0] === 'object' ? findIdKey(list[0]) : null;
    return `feed_view_info ${list.length} entries${list.length ? ' ' + shape(list[0]) : ''}${idKey ? `, id key ${idKey}` : ''}`;
  }

  const knownIds = () => new Set([...postIds.values()].flatMap(p => [p.pk, p.id, p.code]).filter(Boolean));

  function findIdKey(entry) {
    const known = knownIds();
    for (const [k, v] of Object.entries(entry)) if ((typeof v === 'string' || typeof v === 'number') && known.has(String(v))) return k;
    return Object.keys(entry).find(k => /^(media_id|media_pk|post_id|pk|id)$/.test(k) && (typeof entry[k] === 'string' || typeof entry[k] === 'number')) || null;
  }

  // idFor — a post's id in the same form as sample (pk, pk_user or code)
  function idFor(code, sample) {
    const p = postIds.get(code);
    if (!p) return null;
    const s = String(sample);
    for (const q of postIds.values()) for (const f of ['pk', 'id', 'code']) if (q[f] === s && p[f]) return p[f];
    if (s.includes('_')) return p.id?.includes('_') ? p.id : p.pk ? `${p.pk}_${s.split('_')[1]}` : null;
    return /^\d+$/.test(s) ? p.pk : p.code;
  }

  function decodeState(s) {
    if (typeof s !== 'string' || !s) return null;
    try { return { kind: 'json', value: JSON.parse(s) }; } catch {}
    if (!/^[A-Za-z0-9+/_-]+=*$/.test(s)) return { kind: 'opaque', value: null };
    try {
      const raw = new TextDecoder().decode(Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0)));
      return { kind: 'base64 json', value: JSON.parse(raw), urlSafe: /[-_]/.test(s), padded: /=$/.test(s) };
    } catch {}
    return { kind: 'opaque base64', value: null };
  }

  function encodeState(d) {
    const json = JSON.stringify(d.value);
    if (d.kind === 'json') return json;
    let b = btoa(String.fromCharCode(...new TextEncoder().encode(json)));
    if (d.urlSafe) b = b.replace(/\+/g, '-').replace(/\//g, '_');
    return d.padded ? b : b.replace(/=+$/, '');
  }

  let lastPageState = null;

  // stateShape — kind, length and key names of feed_state, no values
  function stateShape(s) {
    if (typeof s !== 'string') return `feed_state ${s === undefined ? 'missing' : typeof s}`;
    const d = decodeState(s);
    const changed = lastPageState === null ? '' : s === lastPageState ? ', same as last page request' : ', changed since last page request';
    lastPageState = s;
    const items = d?.value?.last_n_items;
    const inner = d?.value && typeof d.value === 'object' ? ` ${shape(d.value)}${Array.isArray(items) && items.length ? `; item ${shape(items[items.length - 1])}` : ''}` : '';
    return `feed_state ${d?.kind || 'empty'}, ${s.length} chars${inner}${changed}${stateFromResponse ? ', also sent back by site' : ''}`;
  }

  let stateNoted = false;
  const feedEdges = [];
  const edgeKeys = new Set();

  // flatIds — id-like scalar fields of an object, by path
  function flatIds(node, prefix = '', depth = 0, out = {}) {
    if (!node || typeof node !== 'object' || depth > 5) return out;
    for (const [k, v] of Object.entries(node)) {
      const path = prefix ? `${prefix}.${k}` : k;
      if ((typeof v === 'string' || typeof v === 'number') && /(^|_)(id|pk|code)$/i.test(k)) out[path] = String(v);
      else if (v && typeof v === 'object') flatIds(v, path, depth + 1, out);
    }
    return out;
  }

  // recordEdges — remembers each feed item in arrival order, for feed_state
  function recordEdges(text) {
    let edges = null;
    let best = Infinity;
    for (const root of parseAll(text)) {
      walk(root, (o, depth) => {
        if (o.page_info && Array.isArray(o.edges) && depth < best) { best = depth; edges = o.edges; }
      });
    }
    for (const e of edges || []) {
      const ids = flatIds(e);
      const key = Object.values(ids).slice(0, 3).join('|');
      if (!key || edgeKeys.has(key)) continue;
      edgeKeys.add(key);
      feedEdges.push(ids);
    }
  }

  const getPath = (o, path) => path.split('.').reduce((v, k) => (v == null ? v : v[k]), o);
  function setPath(o, path, val) {
    const keys = path.split('.');
    const last = keys.pop();
    const target = keys.reduce((v, k) => v[k], o);
    target[last] = typeof target[last] === 'number' ? Number(val) : val;
  }

  // withFeedItems — appends items read by copied requests to last_n_items and bumps the counters, like the page does
  function withFeedItems(d) {
    const state = d.value;
    const items = state.last_n_items;
    const sample = items[items.length - 1];
    if (!sample || typeof sample !== 'object') {
      if (!stateNoted) note(`feed_state has no items to copy (${items.length})`);
      stateNoted = true;
      return null;
    }
    const map = {};
    for (const [ip, val] of Object.entries(flatIds(sample))) {
      for (const e of feedEdges) {
        const ep = Object.keys(e).find(k => e[k] === val);
        if (ep) { map[ip] = ep; break; }
      }
    }
    const paths = Object.keys(map);
    if (!paths.length) {
      if (!stateNoted) note(`feed_state items don't match read posts; item ${shape(sample)}`);
      stateNoted = true;
      return null;
    }
    const keyPath = paths[0];
    const have = new Set(items.map(it => String(getPath(it, keyPath))));
    const added = [];
    for (const e of feedEdges) {
      const v = e[map[keyPath]];
      if (v == null || have.has(v)) continue;
      have.add(v);
      const it = JSON.parse(JSON.stringify(sample));
      for (const ip of paths) if (e[map[ip]] != null) setPath(it, ip, e[map[ip]]);
      added.push(it);
    }
    state.last_n_items = [...items, ...added].slice(-500);
    for (const k of Object.keys(state)) if (/^num_/.test(k) && typeof state[k] === 'number') state[k] += added.length;
    if ('last_request_time_ms' in state) state.last_request_time_ms = Date.now();
    if (!stateNoted) {
      stateNoted = true;
      note(`updating feed_state: ${added.length} items added to ${items.length}, matched by ${paths.join(', ')}`);
    }
    return encodeState(d);
  }

  // withSeenState — keeps feed_state in step with the posts read so far
  function withSeenState(s) {
    const d = decodeState(s);
    if (!d?.value || typeof d.value !== 'object') return s;
    if (Array.isArray(d.value.last_n_items)) return withFeedItems(d) || s;
    const known = knownIds();
    let added = 0;
    const lists = [];
    walk(d.value, (o, depth) => {
      if (!Array.isArray(o)) return;
      const hit = o.find(v => (typeof v === 'string' || typeof v === 'number') && known.has(String(v)));
      if (hit == null) return;
      lists.push(depth);
      const have = new Set(o.map(String));
      for (const code of seenCodes) {
        const id = idFor(code, hit);
        if (!id || have.has(id)) continue;
        have.add(id);
        o.push(typeof hit === 'number' ? Number(id) : id);
        added++;
      }
    });
    if (!stateNoted) {
      stateNoted = true;
      note(lists.length ? `marking read posts in feed_state: ${added} added to ${lists.length} list(s)` : `no post id list inside feed_state (${d.kind})`);
    }
    if (!lists.length) return s;
    try { return encodeState(d); } catch { return s; }
  }

  function freshTimes(v) {
    if (typeof v === 'number' && v > 1e12 && v < 1e14) return Date.now();
    if (typeof v === 'number' && v > 1e9 && v < 1e11) return Math.floor(Date.now() / 1000);
    return v;
  }

  // withSeenPosts — adds every post read so far to feed_view_info, so the next page skips them
  function withSeenPosts(data) {
    const out = { ...data, ...dataOverrides };
    if (typeof out.feed_state === 'string') out.feed_state = withSeenState(out.feed_state);
    const list = parseViewInfo(data);
    const sample = list?.find(e => e && typeof e === 'object');
    const idKey = sample && findIdKey(sample);
    if (!idKey) {
      if (!viewInfoNoted) note(`feed_view_info: can't add read posts (${viewInfoShape(data)}${sample ? ', no id key' : ''})`);
      viewInfoNoted = true;
      return out;
    }
    const have = new Set(list.map(e => e && String(e[idKey])));
    const added = [];
    for (const code of seenCodes) {
      const id = idFor(code, sample[idKey]);
      if (!id || have.has(id)) continue;
      have.add(id);
      const entry = Object.fromEntries(Object.entries(sample).map(([k, v]) => [k, freshTimes(v)]));
      entry[idKey] = typeof sample[idKey] === 'number' ? Number(id) : id;
      added.push(entry);
    }
    if (!viewInfoNoted) {
      viewInfoNoted = true;
      note(`marking read posts as seen: ${added.length} added to ${list.length} (id key ${idKey})`);
    }
    out.feed_view_info = JSON.stringify([...list, ...added].slice(-150));
    return out;
  }

  // shape — variable names and types only, never values
  function shape(v, depth = 0) {
    if (v === null) return 'null';
    if (Array.isArray(v)) return `[${v.length}${v.length && depth < 2 ? ' ' + shape(v[0], depth + 1) : ''}]`;
    if (typeof v === 'object') return depth > 1 ? '{…}' : `{${Object.keys(v).map(k => `${k}:${shape(v[k], depth + 1)}`).join(', ')}}`;
    if (typeof v === 'boolean') return String(v);
    return typeof v;
  }

  function resumeIfReady() {
    if (!wantPaging || paging || stopped || !template || !cursor) return;
    note('resuming direct loading');
    post('resumed');
    paginate();
  }

  window.fetch = async function (...args) {
    const res = await origFetch.apply(this, args);
    try {
      const input = args[0];
      const init = args[1] || {};
      const url = input instanceof Request ? input.url : String(input);
      if (match(url)) {
        const req = {
          url,
          method: (init.method || (input instanceof Request ? input.method : 'GET')).toUpperCase(),
          headers: plainHeaders(init.headers || (input instanceof Request ? input.headers : null)),
          body: typeof init.body === 'string' ? init.body : init.body instanceof URLSearchParams ? init.body.toString() : null,
        };
        res.clone().text().then(t => onResponse(req, t, false), () => {});
      }
    } catch {}
    return res;
  };

  const XHR = XMLHttpRequest.prototype;
  const origOpen = XHR.open;
  const origSetHeader = XHR.setRequestHeader;
  const origSend = XHR.send;
  XHR.open = function (method, url, ...rest) {
    this.__smb = { method: String(method).toUpperCase(), url: new URL(String(url), location.href).href, headers: {} };
    return origOpen.call(this, method, url, ...rest);
  };
  XHR.setRequestHeader = function (k, v) {
    if (this.__smb) this.__smb.headers[k] = v;
    return origSetHeader.call(this, k, v);
  };
  XHR.send = function (body) {
    const req = this.__smb;
    if (req && match(req.url)) {
      req.body = typeof body === 'string' ? body : body instanceof URLSearchParams ? body.toString() : null;
      this.addEventListener('load', () => {
        try {
          const t = this.responseType;
          const text = t === '' || t === 'text' ? this.responseText : t === 'json' ? JSON.stringify(this.response) : null;
          if (text) onResponse(req, text, false);
        } catch {}
      });
    }
    return origSend.call(this, body);
  };

  // withSeenTweets — tells X which posts were already read, this run and earlier ones
  function withSeenTweets(vars) {
    const out = { ...vars, cursor, count: 20 };
    delete out.requestContext;
    if (!Array.isArray(vars.seenTweetIds)) {
      if (!seenNoted) { seenNoted = true; note('feed request has no seenTweetIds, read posts are only filtered locally'); }
      return out;
    }
    out.seenTweetIds = [...new Set([...xSeen, ...seenBefore])].slice(0, 300);
    if (!seenNoted) { seenNoted = true; note(`sending ${out.seenTweetIds.length} read post ids so X skips them`); }
    return out;
  }

  function nextX() {
    const u = new URL(template.url);
    if (template.method === 'GET') {
      u.searchParams.set('variables', JSON.stringify(withSeenTweets(JSON.parse(u.searchParams.get('variables') || '{}'))));
      return { ...template, url: u.href };
    }
    const body = JSON.parse(template.body || '{}');
    body.variables = withSeenTweets(body.variables || {});
    return { ...template, body: JSON.stringify(body) };
  }

  // findThreadsPagerDoc — reads the pagination query id from the page's loaded scripts
  async function findThreadsPagerDoc(containerName) {
    if (threadsPagerDoc) return threadsPagerDoc;
    const want = containerName.replace(/(Container)?Query$/, 'PaginationQuery');
    const found = new Map();
    const srcs = [...new Set([
      ...performance.getEntriesByType('resource').map(e => e.name),
      ...[...document.scripts].map(s => s.src),
    ])].filter(u => /\.js(\?|$)/.test(u));
    for (const src of srcs) {
      try {
        const text = await (await origFetch(src)).text();
        for (const m of text.matchAll(/__d\("(\w+PaginationQuery)_\w*RelayOperation",\[\],\(function\([^)]*\)\{\w\.exports="(\d+)"/g)) found.set(m[1], m[2]);
      } catch {}
      if (found.has(want)) break;
    }
    const name = found.has(want) ? want : [...found.keys()].find(n => isThreadsFeedQuery(n) && /LoggedOut/.test(n) === /LoggedOut/.test(containerName));
    if (name) threadsPagerDoc = { name, id: found.get(name) };
    return threadsPagerDoc;
  }

  async function nextThreads() {
    const params = new URLSearchParams(template.body);
    let name = params.get('fb_api_req_friendly_name');
    if (!/Pagination/.test(name)) {
      const doc = await findThreadsPagerDoc(name);
      if (!doc) return null;
      name = doc.name;
      params.set('doc_id', doc.id);
      params.set('fb_api_req_friendly_name', name);
    }
    const vars = JSON.parse(params.get('variables') || '{}');
    if (vars.data && typeof vars.data === 'object') vars.data = withSeenPosts(vars.data);
    params.set('variables', JSON.stringify({ ...vars, after: cursor, before: null, first: vars.first || 10, last: null }));
    const headers = { ...template.headers };
    for (const k of Object.keys(headers)) if (k.toLowerCase() === 'x-fb-friendly-name') headers[k] = name;
    return { ...template, headers, body: params.toString() };
  }

  // paginate — loads next pages directly, works while the window is minimized
  async function paginate() {
    if (paging) return;
    paging = true;
    const alive = setInterval(() => post('alive'), 5000);
    try {
      await paginateLoop();
    } finally {
      clearInterval(alive);
      paging = false;
    }
  }

  async function paginateLoop() {
    wantPaging = true;
    for (let waited = 0; !stopped && (!template || !cursor); waited++) {
      post('alive');
      if (waited >= 12) {
        paging = false;
        const seen = isX ? '' : `; other requests seen: ${[...seenNames].filter(Boolean).join(', ') || 'none'}`;
        post('need-visible', { reason: (!template ? 'page made no feed request while minimized' : 'no next-page cursor') + seen });
        return;
      }
      if (!isX && waited >= 3 && waited % 2 === 1) {
        if (waited === 3) note('no feed request yet, nudging the page to load more');
        kick();
      }
      await sleep(1000);
    }
    note('loading next pages directly');
    let limited = 0;
    while (!stopped) {
      const req = isX ? nextX() : await nextThreads();
      if (!req) { paging = false; post('need-visible', { reason: 'next-page query id not found' }); return; }
      let res;
      try {
        res = await origFetch(req.url, { method: req.method, headers: req.headers, body: req.method === 'GET' ? undefined : req.body, credentials: 'include', signal: AbortSignal.timeout(30000) });
      } catch (e) {
        paging = false;
        wantPaging = false;
        post('need-visible', { reason: `network error ${e?.message || ''}` });
        return;
      }
      const text = res.ok || res.status === 429 ? await res.text() : '';
      if (res.status === 429 || /rate limit|1675004|"code":88\b/i.test(text.slice(0, 400))) {
        if (++limited > 4) {
          paging = false;
          note('still rate limited after 4 waits, keeping what was read');
          post('done');
          return;
        }
        const wait = 15 + limited * 15;
        note(`site says slow down, waiting ${wait}s (try ${limited} of 4)`);
        for (let t = 0; t < wait && !stopped; t += 5) { post('alive'); await sleep(5000); }
        continue;
      }
      limited = 0;
      if (!res.ok) {
        paging = false;
        wantPaging = false;
        post('need-visible', { reason: `site answered HTTP ${res.status}` });
        return;
      }
      const before = cursor;
      onResponse(req, text, true);
      if (cursor === before) { note(`no further page cursor (${lastInfo})`); post('done'); return; }
      await sleep(3000 + Math.random() * 3000);
    }
  }

  window.addEventListener('message', e => {
    if (e.source !== window || e.data?.__smb !== 'cmd') return;
    if (e.data.cmd === 'paginate') paginate();
    if (e.data.cmd === 'stop') stopped = true;
    if (e.data.cmd === 'seen' && Array.isArray(e.data.ids)) seenBefore = e.data.ids.filter(id => /^\d+$/.test(id));
  });

  if (!isX) {
    document.addEventListener('DOMContentLoaded', () => {
      for (const s of document.querySelectorAll('script[type="application/json"]')) {
        if (!s.textContent.includes('"taken_at"')) continue;
        if (!cursor) cursor = threadsCursor(s.textContent);
        recordEdges(s.textContent);
        countNew(s.textContent);
      }
      note(cursor ? 'first posts embedded in page, cursor found' : 'no cursor in embedded page data');
    });
  }
})();
