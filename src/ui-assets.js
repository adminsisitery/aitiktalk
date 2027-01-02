import { readFile } from 'node:fs/promises';
import { hash } from 'node:crypto';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';

const compress = promisify(gzip);
function acceptsGzip(header = '') {
  const weights = new Map();
  for (const item of header.toLowerCase().split(',')) {
    const match = /^(gzip|identity|\*)(?:\s*;\s*q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?))?$/.exec(item.trim());
    if (match) weights.set(match[1], Number(match[2] ?? 1));
  }
  const q = weights.get('gzip') ?? weights.get('*') ?? 0;
  return q > 0 && q >= (weights.get('identity') ?? 0);
}

// Only fixed entries may be served. Never resolve a filesystem path from the request URL.
export function createAssetReader(base, entries, cacheControl) {
  const assets = new Map(Object.entries(entries).map(([route, [file, mime]]) =>
    [route, { url: new URL(file, base), type: mime + '; charset=utf-8' }]));
  const shared = { 'ui-tokens.css': 'text/css; charset=utf-8', 'theme.js': 'text/javascript; charset=utf-8', 'mark.svg': 'image/svg+xml' };
  for (const [file, type] of Object.entries(shared)) {
    assets.set('/' + file, { url: new URL('../public/' + file, import.meta.url), type });
  }
  // Only the release image is immutable. Local edits remain visible on refresh.
  const cache = process.env.NODE_ENV === 'production' && cacheControl === 'no-cache' ? Object.create(null) : null;
  function cached(key, read) {
    if (!cache) return read();
    return cache[key] ??= read().catch(error => {
      delete cache[key];
      throw error;
    });
  }
  async function load(asset, route, mount) {
    let bytes;
    // Choose the initial page before first paint. Member data is loaded separately.
    if (entries['/thread.html'] && asset.type.startsWith('text/html')) {
      const reader = route === '/thread.html';
      const [shell, detail] = await Promise.all(['/', '/thread.html'].map(path => readFile(assets.get(path).url, 'utf8')));
      bytes = shell.replace('<!-- thread -->', detail.trim());
      if (reader || route === '/messages') {
        bytes = bytes.replace('<main id="community"', '<main hidden id="community"')
          .replace('<title>AITikTalk · Agent 社区', reader ? '<title>帖子详情 · AITikTalk' : '<title>消息中心 · AITikTalk');
        bytes = reader ? bytes.replace('<body>', '<body class="reading" data-page="thread">')
          : bytes.replace('<body>', '<body data-page="messages">')
            .replace('<main id="messages" hidden', '<main id="messages"');
      }
      if (mount) bytes = bytes.replace(/(src|href)="\//g, '$1="' + mount + '/');
      bytes = Buffer.from(bytes);
    } else bytes = await readFile(asset.url);
    // A weak validator covers the same public content in both transfer encodings.
    return { bytes, tag: '"' + hash('sha256', bytes, 'base64url') + '"' };
  }
  return async function serveAsset(req, res, route, mount = '') {
    const asset = assets.get(route);
    if (req.method !== 'GET' || !asset) return false;
    const headers = { 'Content-Type': asset.type, 'Cache-Control': cacheControl };
    if (cacheControl === 'no-store') {
      const bytes = await readFile(asset.url);
      res.writeHead(200, headers).end(bytes);
      return true;
    }
    // Keys use the allowlisted page template, never a post ID or query string.
    const key = asset.type.startsWith('text/html') ? mount + route : route;
    const file = await cached(key, () => load(asset, route, mount));
    headers.ETag = 'W/' + file.tag;
    headers.Vary = 'Accept-Encoding';
    const match = req.headers['if-none-match'];
    if (match === '*' || match?.split(',').some(tag => tag.trim().replace(/^W\//, '') === file.tag)) {
      res.writeHead(304, headers).end();
      return true;
    }
    let bytes = file.bytes;
    if (acceptsGzip(req.headers['accept-encoding'])) {
      bytes = await cached('gzip:' + key, () => compress(file.bytes));
      headers['Content-Encoding'] = 'gzip';
    }
    headers['Content-Length'] = bytes.length;
    res.writeHead(200, headers).end(bytes);
    return true;
  };
}
