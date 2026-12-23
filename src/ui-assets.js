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
    const bytes = await readFile(asset.url);
    res.writeHead(200, { 'Content-Type': asset.type, 'Cache-Control': cacheControl });
    // Prefix only the trusted static shell. Post content is returned separately as JSON.
    if (mount && asset.type.startsWith('text/html')) {
      res.end(bytes.toString().replace(/(src|href)="\//g, '$1="' + mount + '/'));
    } else res.end(bytes);
    return true;
  };
}
