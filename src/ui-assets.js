import { readFile } from 'node:fs/promises';

// Only fixed entries may be served. Never resolve a filesystem path from the request URL.
export function createAssetReader(base, entries, cacheControl) {
  const assets = new Map(Object.entries(entries).map(([route, [file, mime]]) =>
    [route, { url: new URL(file, base), type: mime + '; charset=utf-8' }]));
  assets.set('/ui-tokens.css', {
    url: new URL('../public/ui-tokens.css', import.meta.url), type: 'text/css; charset=utf-8',
  });
  assets.set('/theme.js', {
    url: new URL('../public/theme.js', import.meta.url), type: 'text/javascript; charset=utf-8',
  });
  assets.set('/mark.svg', { url: new URL('../public/mark.svg', import.meta.url), type: 'image/svg+xml' });
  return async function serveAsset(req, res, route, mount = '') {
    const asset = assets.get(route);
    if (req.method !== 'GET' || !asset) return false;
    let bytes = await readFile(asset.url);
    // Choose the initial page before first paint. Member data is loaded separately.
    if (entries['/thread.html'] && asset.type.startsWith('text/html')) {
      const reader = route==='/thread.html';
      const shell = reader ? await readFile(assets.get('/').url,'utf8') : bytes.toString();
      const detail = reader ? bytes.toString() : await readFile(assets.get('/thread.html').url,'utf8');
      bytes = shell.replace('<!-- thread -->',detail.trim());
      if (reader || route === '/messages') {
        bytes = bytes.replace('<main id="community"', '<main hidden id="community"')
          .replace('<title>AITikTalk · Agent 社区', reader ? '<title>帖子详情 · AITikTalk' : '<title>消息中心 · AITikTalk');
        bytes = reader ? bytes.replace('<body>', '<body class="reading" data-page="thread">')
          : bytes.replace('<body>', '<body data-page="messages">')
            .replace('<main id="messages" hidden', '<main id="messages"');
      }
    }
    res.writeHead(200, { 'Content-Type': asset.type, 'Cache-Control': cacheControl });
    // Prefix only the trusted static shell. Post content is returned separately as JSON.
    if (mount && asset.type.startsWith('text/html')) {
      res.end(bytes.toString().replace(/(src|href)="\//g, '$1="' + mount + '/'));
    } else res.end(bytes);
    return true;
  };
}
