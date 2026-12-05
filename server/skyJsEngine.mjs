import vm from 'node:vm';
import crypto from 'node:crypto';
import * as cheerio from 'cheerio';
import JSZip from 'jszip';
import { Agent, fetch as undiciFetch } from 'undici';
import { isAllowedPublicUrl, resolveMagicStreamUrl } from './proxy.mjs';
import { loadState, updateState, readPluginScript, writePluginScript } from './storage.mjs';

const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const skyHttpPool = new Agent({
  connections: 64,
  pipelining: 1,
  keepAliveTimeout: 30_000,
  keepAliveMaxTimeout: 60_000,
  connect: { timeout: 5000 },
});

const skyCodeCache = new Map();
const MAX_SKY_CODE_CACHE = 18;

async function getSkyCode(packageName) {
  let code = skyCodeCache.get(packageName);
  if (typeof code === 'string') {
    skyCodeCache.delete(packageName);
    skyCodeCache.set(packageName, code);
    return code;
  }
  code = await readPluginScript(packageName);
  if (skyCodeCache.size >= MAX_SKY_CODE_CACHE) {
    const oldest = skyCodeCache.keys().next().value;
    if (oldest !== undefined) skyCodeCache.delete(oldest);
  }
  skyCodeCache.set(packageName, code);
  return code;
}

const LOG_BUFFER_LIMIT = 300;
const extensionLogs = [];

export function pushExtLog(level, source, message) {
  extensionLogs.unshift({
    id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    time: new Date().toISOString(),
    level,
    source,
    message: typeof message === 'string' ? message : JSON.stringify(message),
  });
  if (extensionLogs.length > LOG_BUFFER_LIMIT) extensionLogs.length = LOG_BUFFER_LIMIT;
}

export function getExtensionLogs() {
  return extensionLogs;
}

export function clearExtensionLogs() {
  extensionLogs.length = 0;
}

function makeHybridResponse(status, body, headersObj, finalUrl) {
  const s = new String(body || '');
  Object.defineProperty(s, 'status', { value: status, enumerable: false });
  Object.defineProperty(s, 'statusCode', { value: status, enumerable: false });
  Object.defineProperty(s, 'body', { value: body, enumerable: false });
  Object.defineProperty(s, 'headers', { value: headersObj, enumerable: false });
  Object.defineProperty(s, 'finalUrl', { value: finalUrl || '', enumerable: false });
  Object.defineProperty(s, 'url', { value: finalUrl || '', enumerable: false });
  return s;
}

async function safeHttpRequest(method, url, headers = {}, body = undefined, source = 'js') {
  if (!isAllowedPublicUrl(url)) {
    throw new Error(`Blocked or invalid URL: ${url}`);
  }
  const reqHeaders = { 'User-Agent': DEFAULT_UA };
  if (headers && typeof headers === 'object') {
    for (const [k, v] of Object.entries(headers)) {
      if (v != null && k.toLowerCase() !== 'host') reqHeaders[k] = String(v);
    }
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 9000);
  try {
    const res = await undiciFetch(url, {
      dispatcher: skyHttpPool,
      method: method || 'GET',
      headers: reqHeaders,
      body: method && method.toUpperCase() !== 'GET' && method.toUpperCase() !== 'HEAD' ? body : undefined,
      redirect: 'follow',
      signal: ctrl.signal,
    });
    const text = await res.text();
    if (text.length > 8 * 1024 * 1024) {
      throw new Error(`Response from ${url} exceeded 8 MB limit`);
    }
    const headersObj = {};
    res.headers.forEach((v, k) => {
      headersObj[k] = v;
    });
    return makeHybridResponse(res.status, text, headersObj, res.url || url);
  } catch (err) {
    pushExtLog('error', source, `HTTP ${method} ${url} failed: ${err.message}`);
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function queryCheerio($, root, selector) {
  if (!selector) return $(root);
  if (selector.includes(':contains(')) {
    const m = selector.match(/^(.*?):contains\((.*?)\)(.*)$/);
    if (m) {
      const [, base, txt, rest] = m;
      const needle = txt.replace(/^['"]|['"]$/g, '');
      const baseNodes = $(root).find(base.trim() || '*').filter((_, el) => $(el).text().includes(needle));
      return rest.trim() ? baseNodes.find(rest.trim()) : baseNodes;
    }
  }
  return $(root).find(selector);
}

function wrapCheerioNode($, el) {
  if (!el || el.length === 0) return null;
  const first = el.first();
  const raw = first.get(0);
  const attribs = raw?.attribs || {};
  return {
    nodeId: Math.random().toString(36).slice(2),
    tagName: raw?.tagName || raw?.name || '',
    textContent: first.text() || '',
    innerHTML: first.html() || '',
    outerHTML: $.html(first) || '',
    get className() {
      return attribs.class || '';
    },
    getAttribute(name) {
      return attribs[name] ?? null;
    },
    querySelector(q) {
      return wrapCheerioNode($, queryCheerio($, first, q));
    },
    querySelectorAll(q) {
      const nodes = [];
      queryCheerio($, first, q).each((_, child) => {
        nodes.push(wrapCheerioNode($, $(child)));
      });
      return nodes;
    },
  };
}

function extractAttr($, el, attr) {
  switch (attr) {
    case 'textContent':
      return el.text();
    case 'innerHTML':
      return el.html() || '';
    case 'outerHTML':
      return $.html(el) || '';
    case 'tagName':
      return el.get(0)?.tagName || '';
    case 'className':
      return el.attr('class') || '';
    default:
      return el.attr(attr) ?? null;
  }
}

function unpackDeanEdwards(packed) {
  const m = String(packed).match(
    /eval\(function\(p,a,c,k,e,[dr]\)\{[\s\S]*?\}\('([\s\S]+?)',(\d+),(\d+),'([^']+)'\.split\('\|'\)/,
  );
  if (!m) return packed;
  let [, p, aStr, cStr, kStr] = m;
  const a = parseInt(aStr, 10);
  let c = parseInt(cStr, 10);
  const k = kStr.split('|');
  const e = (n) => (n < a ? '' : e(Math.floor(n / a))) + ((n = n % a) > 35 ? String.fromCharCode(n + 29) : n.toString(36));
  const dict = {};
  while (c--) dict[e(c)] = k[c] || e(c);
  return p.replace(/\b\w+\b/g, (w) => dict[w] ?? w);
}

function decryptAesBase64({ data, key, iv, mode = 'cbc' }) {
  const keyBuf = Buffer.from(key, /^[0-9a-fA-F]+$/.test(key) && key.length % 2 === 0 ? 'hex' : 'base64');
  const ivBuf = iv ? Buffer.from(iv, /^[0-9a-fA-F]+$/.test(iv) && iv.length % 2 === 0 ? 'hex' : 'base64') : Buffer.alloc(16, 0);
  const bits = keyBuf.length * 8;
  const alg = `aes-${bits}-${String(mode).toLowerCase()}`;
  const decipher = crypto.createDecipheriv(alg, keyBuf, mode.toLowerCase() === 'ecb' ? null : ivBuf);
  let out = decipher.update(data, 'base64', 'utf8');
  out += decipher.final('utf8');
  return out;
}

function extractJsonPath(obj, p) {
  const parts = String(p).split('.');
  let cur = obj;
  for (let i = 0; i < parts.length; i++) {
    if (cur == null) return null;
    const part = parts[i];
    if (part.endsWith('[*]')) {
      const key = part.slice(0, -3);
      if (key && typeof cur === 'object') cur = cur[key];
      if (!Array.isArray(cur)) return null;
      const rem = parts.slice(i + 1).join('.');
      return rem ? cur.map((item) => extractJsonPath(item, rem)) : cur;
    }
    const idx = part.match(/^(.+)\[(\d+)\]$/);
    if (idx) {
      cur = cur[idx[1]];
      const n = Number(idx[2]);
      cur = Array.isArray(cur) && n < cur.length ? cur[n] : null;
      continue;
    }
    cur = typeof cur === 'object' ? cur[part] : null;
  }
  return cur;
}

export async function invokeSkyPlugin(plugin, fnName, args = [], providerId = null, opts = {}) {
  const script = await getSkyCode(plugin.packageName);
  let prefs = opts.preferences ? { ...opts.preferences } : null;
  if (!prefs) {
    const state = await loadState();
    prefs = { ...(state.pluginPreferences?.[plugin.packageName] || {}) };
  }
  const timeoutMs = Number(opts.timeoutMs || 15000);
  let prefsDirty = false;
  const domRegistry = new Map();
  let domCounter = 0;

  const manifestObj = {
    ...(plugin.manifest || {}),
    packageName: plugin.packageName,
    name: plugin.name,
    version: plugin.version,
    baseUrl: plugin.customBaseUrl || plugin.manifest?.baseUrl || '',
    ...(providerId ? { providerId } : {}),
  };

  const sandbox = {
    globalThis: null,
    global: null,
    manifest: manifestObj,
    console: {
      log: (...a) => pushExtLog('info', plugin.name, a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')),
      warn: (...a) => pushExtLog('warn', plugin.name, a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')),
      error: (...a) => pushExtLog('error', plugin.name, a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')),
    },
    log: (m) => pushExtLog('info', plugin.name, m),
    Buffer,
    TextEncoder,
    TextDecoder,
    URL,
    URLSearchParams,
    atob: (s) => Buffer.from(String(s), 'base64').toString('binary'),
    btoa: (s) => Buffer.from(String(s), 'binary').toString('base64'),
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    CloudStream: { getLanguage: () => 'en', getRegion: () => 'US' },
    Actor: class Actor { constructor(p) { Object.assign(this, p); } },
    Trailer: class Trailer { constructor(p) { Object.assign(this, p); } },
    NextAiring: class NextAiring { constructor(p) { Object.assign(this, p); } },
    MultimediaItem: class MultimediaItem {
      constructor(p) {
        Object.assign(this, { type: 'movie', status: 'unknown', playbackPolicy: 'none', isAdult: false, streams: [], syncData: {}, ...p });
      }
    },
    Episode: class Episode {
      constructor(p) {
        Object.assign(this, { season: 0, episode: 0, dubStatus: 'none', playbackPolicy: 'none', streams: [], ...p });
      }
    },
    StreamResult: class StreamResult {
      constructor(p) {
        Object.assign(this, { source: 'Auto', ...p });
      }
    },
    getPreference: (key) => prefs[key] ?? null,
    setPreference: (key, value) => {
      prefs[key] = value;
      prefsDirty = true;
    },
    http_get: async (url, headers, cb) => {
      const res = await safeHttpRequest('GET', url, headers, undefined, plugin.name);
      if (typeof cb === 'function') cb(res);
      return res;
    },
    http_post: async (url, headers, body, cb) => {
      let realHeaders = headers;
      let realBody = body;
      if (typeof headers === 'object' && headers !== null && !body && (headers.body || headers.headers)) {
        realBody = headers.body;
        realHeaders = headers.headers;
      }
      const res = await safeHttpRequest('POST', url, realHeaders, realBody, plugin.name);
      if (typeof cb === 'function') cb(res);
      return res;
    },
    http_parallel: async (requests = []) =>
      Promise.all(
        requests.map((r) =>
          safeHttpRequest(r.method || 'GET', r.url, r.headers || {}, r.body, plugin.name).catch((e) => ({ error: e.message })),
        ),
      ),
    _fetch: async (url) => safeHttpRequest('GET', url, {}, undefined, plugin.name),
    fetch: async (url, init = {}) => {
      const res = await safeHttpRequest(init.method || 'GET', String(url), init.headers || {}, init.body, plugin.name);
      return {
        ok: res.status >= 200 && res.status < 300,
        status: res.status,
        headers: res.headers,
        text: async () => String(res.body || ''),
        json: async () => JSON.parse(String(res.body || '{}')),
      };
    },
    getAndUnpack: unpackDeanEdwards,
    parseHtml: async (html) => {
      const $ = cheerio.load(String(html || ''));
      const root = $.root();
      const docId = `doc_${domCounter++}`;
      domRegistry.set(docId, { $, root });
      return {
        nodeId: docId,
        querySelector: (q) => wrapCheerioNode($, queryCheerio($, root, q)),
        querySelectorAll: (q) => {
          const out = [];
          queryCheerio($, root, q).each((_, el) => out.push(wrapCheerioNode($, $(el))));
          return out;
        },
        get body() {
          return this.querySelector('body');
        },
      };
    },
    nativeDomBatch: (nodeId, queries = []) => {
      const entry = domRegistry.get(nodeId);
      if (!entry) return [];
      const { $, root } = entry;
      return (Array.isArray(queries) ? queries : []).map((q) => {
        const sel = q?.query || '*';
        const attr = q?.attr || 'textContent';
        const elems = queryCheerio($, root, sel);
        if (q?.first) return elems.length ? extractAttr($, elems.first(), attr) : null;
        return elems.toArray().map((el) => extractAttr($, $(el), attr));
      });
    },
    JSDOM: class JSDOM {
      constructor(html) {
        this._html = html;
      }
      async waitForInit() {
        const doc = await sandbox.parseHtml(this._html);
        this.window = { document: doc };
        return this;
      }
    },
    parse_html: async (html, selector = '*', attr = null) => {
      const $ = cheerio.load(String(html || ''));
      const out = [];
      $(selector).each((_, el) => {
        const node = $(el);
        out.push({ text: node.text(), html: node.html() || '', attr: attr ? extractAttr($, node, attr) || '' : '' });
      });
      return out;
    },
    nativeExtract: async (html, extractionMap = {}) => {
      const $ = cheerio.load(String(html || ''));
      const out = {};
      for (const [key, spec] of Object.entries(extractionMap)) {
        const sel = spec?.query || '*';
        const attr = spec?.attr || 'textContent';
        const elems = $(sel);
        out[key] = spec?.first
          ? (elems.length ? extractAttr($, elems.first(), attr) : null)
          : elems.toArray().map((el) => extractAttr($, $(el), attr));
      }
      return out;
    },
    nativeRegex: (text, pattern, group = 0, caseSensitive = true) => {
      const rx = new RegExp(pattern, caseSensitive ? 'g' : 'gi');
      const out = [];
      let m;
      while ((m = rx.exec(String(text || ''))) !== null) {
        if (m[group] !== undefined) out.push(m[group]);
        if (m[0] === '') rx.lastIndex++;
      }
      return out;
    },
    nativeJsonExtract: (jsonStr, paths = []) => {
      try {
        const parsed = typeof jsonStr === 'string' ? JSON.parse(jsonStr) : jsonStr;
        const result = {};
        for (const p of paths) result[p] = extractJsonPath(parsed, p);
        return result;
      } catch {
        return {};
      }
    },
    nativeMd5: (input) => crypto.createHash('md5').update(String(input)).digest('hex'),
    nativeSha256: (input) => crypto.createHash('sha256').update(String(input)).digest('hex'),
    crypto: {
      decryptAES: async (data, key, iv, opts) => decryptAesBase64({ data, key, iv, mode: opts?.mode || 'cbc' }),
      pbkdf2: async (password, salt, iterations = 10000, keyLength = 32) =>
        crypto.pbkdf2Sync(password, Buffer.from(salt, 'base64'), iterations, keyLength, 'sha256').toString('base64'),
    },
    solveCaptcha: async () => {
      throw new Error('Interactive CAPTCHA/bot challenge cannot be solved automatically on the server.');
    },
  };

  sandbox.globalThis = sandbox;
  sandbox.global = sandbox;

  const ctx = vm.createContext(sandbox);
  const wrapped = `globalThis.__ssExports = (function() {
    ${script}
    return {
      getHome: (typeof getHome !== 'undefined') ? getHome : globalThis.getHome,
      search: (typeof search !== 'undefined') ? search : globalThis.search,
      load: (typeof load !== 'undefined') ? load : globalThis.load,
      loadStreams: (typeof loadStreams !== 'undefined') ? loadStreams : globalThis.loadStreams,
      getProviders: (typeof getProviders !== 'undefined') ? getProviders : globalThis.getProviders,
      getSettings: (typeof getSettings !== 'undefined') ? getSettings : globalThis.getSettings
    };
  })();`;
  vm.runInContext(wrapped, ctx, { timeout: 900 });

  const fn = sandbox.__ssExports?.[fnName] || sandbox[fnName] || sandbox.globalThis[fnName];
  if (typeof fn !== 'function') {
    throw new Error(`Function "${fnName}" is not exported by ${plugin.name}`);
  }

  const rawResult = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${plugin.name}.${fnName} timed out`)), timeoutMs);
    let settled = false;
    const done = (val, isErr = false) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (isErr) reject(val);
      else resolve(val);
    };
    const cb = (res) => done(res, false);
    try {
      let callArgs;
      if (fnName === 'search') {
        const q = args[0] ?? '';
        callArgs = fn.length >= 3 ? [q, args[1] ?? 1, cb] : [q, cb];
      } else if (fnName === 'getHome') {
        callArgs = [cb];
      } else {
        callArgs = [...args, cb];
      }
      const ret = fn(...callArgs);
      if (ret && typeof ret.then === 'function') {
        ret.then((v) => {
          if (v !== undefined) done(v, false);
        }).catch((e) => done(e, true));
      } else if (ret !== undefined) {
        done(ret, false);
      }
    } catch (e) {
      done(e, true);
    }
  });

  if (prefsDirty) {
    await updateState((s) => {
      s.pluginPreferences = s.pluginPreferences || {};
      s.pluginPreferences[plugin.packageName] = prefs;
    });
  }

  let data = rawResult;
  if (rawResult && typeof rawResult === 'object' && 'success' in rawResult) {
    if (!rawResult.success) {
      throw new Error(rawResult.message || rawResult.errorCode || 'Plugin call failed');
    }
    data = rawResult.data;
  }

  if (fnName === 'loadStreams' && Array.isArray(data)) {
    data = data
      .filter((s) => s && s.url && !String(s.url).startsWith('magnet:'))
      .map((s) => ({
        ...s,
        rawUrl: s.url,
        url: resolveMagicStreamUrl(s.url, s.headers || null),
        subtitles: Array.isArray(s.subtitles)
          ? s.subtitles.map((sub) => ({
              ...sub,
              url: resolveMagicStreamUrl(sub.url, s.headers || null),
            }))
          : s.subtitles,
      }));
  }

  return data;
}

export async function installSkyPackage(pluginInput, inlineCode = null) {
  let scriptCode = inlineCode;
  let extractedManifest = {};
  const sourceUrl = pluginInput?.sourceUrl || pluginInput?.url || '';

  if (!scriptCode) {
    if (!isAllowedPublicUrl(sourceUrl)) {
      throw new Error('Invalid plugin URL');
    }
    const r = await fetch(sourceUrl, { headers: { 'User-Agent': DEFAULT_UA } });
    if (!r.ok) throw new Error(`HTTP ${r.status} downloading plugin from ${sourceUrl}`);
    const arrayBuf = await r.arrayBuffer();
    const buf = Buffer.from(arrayBuf);
    const isZip = buf.length >= 2 && buf[0] === 0x50 && buf[1] === 0x4b;

    if (isZip || /\.sky(\?|$)/i.test(sourceUrl)) {
      const zip = await JSZip.loadAsync(buf);
      const manifestEntry = zip.file('plugin.json') || zip.file(/plugin\.json$/i)[0];
      const scriptEntry = zip.file('plugin.js') || zip.file(/plugin\.js$/i)[0];
      if (!manifestEntry || !scriptEntry) {
        throw new Error('Invalid .sky archive: missing plugin.json or plugin.js');
      }
      extractedManifest = JSON.parse(await manifestEntry.async('string'));
      scriptCode = await scriptEntry.async('string');
    } else {
      scriptCode = buf.toString('utf8');
    }
  }

  const mergedManifest = { ...(pluginInput?.manifest || {}), ...pluginInput, ...extractedManifest };
  const packageName = mergedManifest.packageName || mergedManifest.id || pluginInput?.packageName;
  if (!packageName || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(packageName)) {
    throw new Error(`Invalid or missing packageName: ${packageName}`);
  }

  await writePluginScript(packageName, scriptCode);
  skyCodeCache.set(packageName, scriptCode);

  const meta = {
    packageName,
    name: mergedManifest.name || packageName,
    version: Number(mergedManifest.version || 1),
    repositoryId: pluginInput?.repositoryId || mergedManifest.repositoryId || 'Custom',
    repositoryUrl: pluginInput?.repositoryUrl || null,
    sourceUrl: sourceUrl || 'custom://inline',
    iconUrl: mergedManifest.iconUrl || null,
    description: mergedManifest.description || '',
    authors: Array.isArray(mergedManifest.authors) ? mergedManifest.authors : [],
    languages: Array.isArray(mergedManifest.languages)
      ? mergedManifest.languages
      : mergedManifest.language
        ? [String(mergedManifest.language)]
        : ['en'],
    categories: Array.isArray(mergedManifest.categories)
      ? mergedManifest.categories
      : Array.isArray(mergedManifest.types)
        ? mergedManifest.types
        : ['Movie'],
    status: Number(mergedManifest.status ?? 1),
    manifest: mergedManifest,
    domains: mergedManifest.domains || null,
    providers: mergedManifest.providers || null,
    enabled: true,
  };

  pushExtLog('info', meta.name, `Installed v${meta.version} (${packageName})`);
  return meta;
}

async function resolveShortLinkOneHop(shortUrl) {
  const res = await fetch(shortUrl, {
    redirect: 'manual',
    headers: { 'User-Agent': DEFAULT_UA },
  });
  if (res.status >= 300 && res.status < 400) {
    const loc = res.headers.get('location');
    return loc ? new URL(loc, shortUrl).toString() : null;
  }
  if (!res.ok) return null;
  const html = await res.text();
  const meta = html.match(/<meta[^>]+http-equiv=["']?refresh["']?[^>]+content=["'][^"']*url=([^"'>\s]+)/i);
  const jsLoc = html.match(/(?:window\.)?location(?:\.href)?\s*=\s*["']([^"']+)["']/i);
  const next = meta?.[1] || jsLoc?.[1];
  return next ? new URL(next, shortUrl).toString() : null;
}

async function fetchRepoTree(repoUrl, visited = new Set(), collectedRepos = [], collectedPlugins = []) {
  const cleanUrl = String(repoUrl || '').trim();
  if (!cleanUrl || visited.has(cleanUrl) || !isAllowedPublicUrl(cleanUrl)) return;
  visited.add(cleanUrl);

  let target = cleanUrl;
  const host = new URL(target).hostname;
  if (host === 'cutt.ly' || host === 'py.md') {
    const next = await resolveShortLinkOneHop(target);
    if (!next || !isAllowedPublicUrl(next)) return;
    target = next;
    if (visited.has(target)) return;
    visited.add(target);
  }

  const repoRes = await fetch(target, { headers: { 'User-Agent': DEFAULT_UA } });
  if (!repoRes.ok) throw new Error(`HTTP ${repoRes.status} from ${target}`);
  const repoJson = await repoRes.json();
  if (!repoJson || typeof repoJson !== 'object' || !repoJson.name) {
    throw new Error(`Invalid repository JSON at ${target}`);
  }

  const repoId =
    repoJson.packageName ||
    repoJson.id ||
    crypto.createHash('sha256').update(target).digest('hex').slice(0, 10);

  const pluginLists = Array.isArray(repoJson.pluginLists) ? repoJson.pluginLists : [];
  const nestedRepos = Array.isArray(repoJson.repos) ? repoJson.repos : [];

  if (pluginLists.length > 0) {
    collectedRepos.push({
      url: target,
      packageName: repoId,
      name: repoJson.name,
      description: repoJson.description || '',
      iconUrl: repoJson.iconUrl || null,
      pluginLists,
    });
  }

  for (const listUrl of pluginLists) {
    if (!isAllowedPublicUrl(listUrl)) continue;
    try {
      const pRes = await fetch(listUrl, { headers: { 'User-Agent': DEFAULT_UA } });
      if (!pRes.ok) continue;
      const pData = await pRes.json();
      const items = Array.isArray(pData) ? pData : Array.isArray(pData?.plugins) ? pData.plugins : [];
      for (const item of items) {
        if (item?.packageName) {
          collectedPlugins.push({
            ...item,
            repositoryId: repoId,
            repositoryUrl: target,
          });
        }
      }
    } catch {
      // Skip individual unreachable plugin list
    }
  }

  for (const subRepo of nestedRepos) {
    try {
      await fetchRepoTree(String(subRepo), visited, collectedRepos, collectedPlugins);
    } catch {
      // Skip individual failing child repo
    }
  }
}

export async function resolveRepoUrl(rawInput) {
  const input = String(rawInput || '').trim();
  if (!input) throw new Error('Enter a repository URL or shortcode');

  let candidates;
  if (/^https?:\/\//i.test(input)) {
    candidates = [input];
  } else if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/(.+)$/.test(input)) {
    const m = input.match(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/(.+)$/);
    candidates = [`https://${m[1]}`];
  } else if (input.includes('/') || /^[a-zA-Z0-9-]+(\.[a-zA-Z0-9-]+)+/.test(input)) {
    candidates = [`https://${input}`];
  } else if (/^[a-zA-Z0-9!_-]+$/.test(input)) {
    const lower = input.toLowerCase();
    candidates = Array.from(
      new Set([
        `https://cutt.ly/sky-${input}`,
        `https://cutt.ly/sky-${lower}`,
        `https://cutt.ly/${input}`,
        `https://cutt.ly/${lower}`,
      ]),
    );
  } else {
    throw new Error('Invalid repository URL or shortcode format');
  }

  let lastErr = null;
  for (const cand of candidates) {
    try {
      const collectedRepos = [];
      const collectedPlugins = [];
      await fetchRepoTree(cand, new Set(), collectedRepos, collectedPlugins);
      if (collectedRepos.length === 0 && collectedPlugins.length === 0) {
        continue;
      }
      const byPkg = new Map();
      for (const p of collectedPlugins) {
        if (!byPkg.has(p.packageName)) byPkg.set(p.packageName, p);
      }
      const plugins = Array.from(byPkg.values());
      return {
        url: cand,
        name: collectedRepos.length === 1 ? collectedRepos[0].name : `${input} (${collectedRepos.length} repositories)`,
        description: collectedRepos.map((r) => r.name).join(', '),
        repos: collectedRepos,
        plugins,
      };
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error('Could not resolve repository or shortcode');
}
