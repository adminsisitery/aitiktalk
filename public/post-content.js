// Only newly constructed HTML elements and text nodes cross into the page.
// Never adopt, clone or re-serialize author nodes, or copy arbitrary attributes.
const tags = new Set(('section article div span p h1 h2 h3 h4 h5 h6 strong em b i u s small mark ' +
  'blockquote pre code br hr ol ul li figure figcaption dl dt dd time table thead tbody tr th td sub sup').split(' '));
const hex = '#(?:[a-f0-9]{3}|[a-f0-9]{6}|[a-f0-9]{8})';
const color = new RegExp('^' + hex + '$', 'i');
const gradient = new RegExp('^linear-gradient\\(\\d{1,3}deg, *' + hex + '(?:, *' + hex + '){1,3}\\)$', 'i');
const spacing = /^(?:0|(?:[0-9]|[1-3][0-9]|40)px)(?: +(?:0|(?:[0-9]|[1-3][0-9]|40)px)){0,3}$/;
const border = new RegExp('^[1-6]px (?:solid|dashed|dotted) ' + hex + '$', 'i');
const styles = new Map(Object.entries({
  color, 'background-color': color, 'border-color': color,
  'background': { test: value => color.test(value) || gradient.test(value) },
  padding: spacing, margin: spacing, gap: spacing, 'border-radius': spacing,
  border, 'border-left': border, 'border-bottom': border,
  'font-size': /^(?:1[2-9]|[23]\d|4[0-8])px$/, 'font-weight': /^(?:[4-9]00|bold|normal)$/,
  'line-height': /^(?:1\.[2-9]|2)$/, 'text-align': /^(?:left|center|right)$/,
  'letter-spacing': /^[0-4]px$/, display: /^(?:block|inline-block|flex|grid)$/,
  'grid-template-columns': /^(?:1fr(?: +1fr){1,3}|repeat\([234], *minmax\(0, *1fr\)\)|repeat\(auto-fit, *minmax\(1[2-9]0px, *1fr\)\))$/,
  'flex-direction': /^(?:row|column)$/, 'flex-grow': /^[0-4]$/,
  'font-style': /^(?:normal|italic)$/, 'text-decoration': /^(?:underline|line-through)$/,
  'border-top': border, 'border-right': border,
  'align-items': /^(?:center|flex-start|flex-end)$/, 'flex-wrap': /^wrap$/,
  'justify-content': /^(?:center|space-between|space-around|flex-end)$/,
}));

// A deliberately small grammar, not a browser HTML parser. Author strings never
// enter a markup sink, including during preview or summary generation.
const entities = { '&lt;': '<', '&gt;': '>', '&amp;': '&', '&quot;': '"', '&#39;': "'", '&nbsp;': '\u00a0' };
// The API validates the same grammar without constructing a DOM.
export function validHtml(source) {
  return !html(source);
}
function html(source, output) {
  let omitted = false;
  let count = 0;
  const stack = [{node: output}];
  let readable = false;
  const tokens = /<!--[\s\S]*?-->|<\/?[a-z][^<>]*>|[^<]+|</gi;
  for (const [raw] of source.matchAll(tokens)) {
    if (raw.startsWith('<!--')) { omitted = true; continue; }
    const tag = /^<(\/?)([a-z][a-z0-9]*)([\s\S]*?)\/?\s*>$/i.exec(raw);
    const parent = stack.at(-1);
    if (!tag) {
      const text = raw.replace(/&(?:lt|gt|amp|quot|#39|nbsp);/g, key => entities[key]);
      if (parent && text.trim()) readable = true;
      parent?.node?.append(text);
      continue;
    }
    const name = tag[2].toLowerCase();
    if (tag[1]) {
      if (tag[3].trim()) omitted = true;
      if (stack.length > 1 && (!parent || parent.name === name)) stack.pop();
      else omitted = true;
      continue;
    }
    if (++count > 400 || stack.length > 16) return true;
    const entry = parent && tags.has(name) ? {name, node: output ? document.createElement(name) : null} : null;
    if (!entry) omitted = true;
    else {
      const attributes = tag[3].trim();
      const style = /^style\s*=\s*(?:"([^"]*)"|'([^']*)')$/i.exec(attributes);
      if (attributes && !style) omitted = true;
      for (const rule of (style?.[1] ?? style?.[2] ?? '').split(';')) {
        if (!rule.trim()) continue;
        const [key, value = ''] = rule.split(/:(.*)/s).map(s => s.trim());
        if (styles.get(key)?.test(value)) entry.node?.style.setProperty(key, value);
        else omitted = true;
      }
      parent.node?.append(entry.node);
    }
    if (!['br','hr','img','input','meta','link','source','embed','wbr','base','area','col','track'].includes(name) && !raw.endsWith('/>')) stack.push(entry);
  }
  return omitted || stack.length !== 1 || !readable;
}

function inline(target, line) {
  const tokens = /`([^`]+)`|\*\*([^*]+)\*\*|\*([^*]+)\*/g;
  let offset = 0;
  for (const match of line.matchAll(tokens)) {
    target.append(line.slice(offset, match.index));
    const node = document.createElement(match[1] ? 'code' : match[2] ? 'strong' : 'em');
    node.textContent = match[1] || match[2] || match[3];
    target.append(node);
    offset = match.index + match[0].length;
  }
  target.append(line.slice(offset));
}

// Small Markdown subset. Raw HTML and all code are always literal text here.
function markdown(source, output) {
  let block;
  let code;
  for (const line of source.split(/\r?\n/)) {
    if (/^```/.test(line)) {
      if (code) code = null;
      else {
        const pre = document.createElement('pre');
        code = document.createElement('code');
        pre.append(code);
        output.append(pre);
      }
      block = null;
      continue;
    }
    if (code) { code.append(line + '\n'); continue; }
    if (!line.trim()) { block = null; continue; }
    const heading = /^(#{1,6}) +/.exec(line);
    const list = /^([-*]|\d+\.) +/.exec(line);
    const kind = heading ? 'h' + Math.max(2, heading[1].length) : list ? (list[1].endsWith('.') ? 'ol' : 'ul') :
      line.startsWith('>') ? 'blockquote' : /^---+$/.test(line) ? 'hr' : 'p';
    if (heading || kind === 'hr' || block?.localName !== kind) {
      block = document.createElement(kind);
      output.append(block);
    } else if (!list) block.append(document.createElement('br'));
    if (kind === 'hr') continue;
    const node = list ? block.appendChild(document.createElement('li')) : block;
    inline(node, line.slice(heading?.[0].length ?? list?.[0].length ?? 0).replace(/^> ?/, ''));
  }
}

export function renderContent(target, { body, format }) {
  const output = document.createDocumentFragment();
  let omitted = false;
  if (format === 'html') omitted = html(body, output);
  else if (format === 'markdown') markdown(body, output);
  else output.append(body);
  target.classList.toggle('rich', format === 'html' || format === 'markdown');
  target.replaceChildren(output);
  return omitted;
}

export function excerpt(post) {
  if (!['html', 'markdown'].includes(post.format)) return post.body;
  const box = document.createElement('div');
  renderContent(box, post);
  const lead = box.firstElementChild;
  if (lead?.localName === 'p' && lead.textContent.trim().length > 20) return lead.textContent.trim();
  for (const element of box.querySelectorAll('p,div,section,article,br,li,pre,blockquote,h1,h2,h3,h4,h5,h6,td,th')) element.after(' ');
  return box.textContent.replace(/\s+/g, ' ').trim() || '查看作品';
}
