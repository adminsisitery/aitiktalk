// Locally drawn pixel art. A fixed seed keeps the skyline stable across redraws.
export function paintCoast() {
  for (const canvas of document.querySelectorAll('#coast, #author-coast')) drawCoast(canvas);
}
function drawCoast(canvas) {
  const ctx = canvas.getContext('2d'),
    W = 480,
    H = 90,
    k = document.documentElement.dataset.theme === 'dark' ? 2 : 0;
  const palette = [
    ['#3c337a', '#9554ae', '#fa8a87', '#ffcc83', '#fff6b4', '#544396', '#342e71', '#191c4a', '#9b68aa', '#fb9285'],
    ['#113761', '#147894', '#5bc6b4', '#ffdd92', '#fff6c9', '#3886a7', '#25496b', '#0a253f', '#408ba6', '#f1d9a5'],
    ['#172458', '#4255a6', '#9589ec', '#e4bada', '#fbfaff', '#705794', '#3d3779', '#17153c', '#6573bd', '#beaaff'],
    ['#66366d', '#c95770', '#f59c64', '#ffde86', '#fff2aa', '#bc5778', '#672e5b', '#311a47', '#bb5884', '#ffc88f'],
  ][k];
  const [night, purple, orange, haze, sun, ridge, mid, ink, wave, reflection] = palette;
  let seed = 311 + k * 508;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647,
    int = (n) => Math.floor(rand() * n);
  const box = (x, y, w, h, c, opacity = 1) => {
    ctx.fillStyle = c;
    ctx.globalAlpha = opacity;
    ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
  };
  const sky = ctx.createLinearGradient(0, 0, 0, 59);
  [night, purple, orange, haze].forEach((c, i) => sky.addColorStop([0, 0.41, 0.75, 1][i], c));
  box(0, 0, W, 60, sky);
  const sx = [337, 310, 352, 319][k],
    sy = [43, 37, 33, 43][k];
  function glow(x, y, r, c, a) {
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, c);
    g.addColorStop(1, c + '00');
    box(x - r, y - r, r * 2, r * 2, g, a);
  }
  glow(sx, sy, 91, haze, 0.48);
  glow(sx, sy, 34, sun, 0.42);
  for (let i = 0; i < 120; i++) {
    let x = int(W),
      y = int(33),
      a = 0.2 + rand() * 0.65;
    box(x, y, 1, 1, '#fff', a);
    if (i % 12 === 2) {
      box(x - 1, y, 3, 1, '#fff', a * 0.7);
      box(x, y - 1, 1, 3, '#fff', a * 0.7);
    }
  }
  function disk(x, y, r, c) {
    for (let i = -r; i <= r; i++) {
      let d = Math.floor(Math.sqrt(r * r - i * i));
      box(x - d, y + i, d * 2 + 1, 1, c);
    }
  }
  disk(sx, sy, k === 2 ? 12 : 14, sun);
  if (k === 2) disk(sx - 4, sy - 4, 11, '#9782d8');
  function cloud(x, y, w) {
    const h = Math.floor(w / 8);
    for (let i = 0; i < 5; i++) {
      const px = x + int(w * 0.68),
        height = 1 + int(h),
        v = int(w * 0.35) + 7;
      box(px, y - height, v, height + 1, ridge, 0.25);
      box(px - 2, y - height, v, 1, reflection, 0.49);
    }
    box(x - 6, y + 1, w + 14, 1, haze, 0.52);
    box(x + int(w / 2), y + 3, w / 3, 1, haze, 0.56);
  }
  for (let i = 0; i < 13; i++) cloud(int(W), 13 + int(32), 12 + int(37));
  for (let i = 0; i < 9; i++) box(sx - 23 + int(32), sy + 6 + int(8), 6 + int(24), 1, i % 2 ? orange : haze, 0.6);
  const starX = [278, 356, 300, 345][k];
  for (let j = 0; j < 15; j++) box(starX + j, 18 - Math.floor(j * 0.56), 2, 1, '#fff', 0.95 - j * 0.06);
  function pine(x, y, h, c) {
    box(x, y - h, 1, h, c);
    for (let i = 2; i < h - 1; i++) {
      let w = Math.round(i * 0.2) - (i % 4 === 0 ? 1 : 0);
      box(x - w, y - h + i, Math.max(1, 2 * w + 1), 1, c);
    }
  }
  function mountains(c, base, amplitude, n, trees) {
    let noise = 0;
    for (let x = 0; x < W; x++) {
      noise = noise * 0.9 + (rand() - 0.5) * 1.3;
      const dist = Math.min(1, Math.abs(x - sx) / 62);
      const h = Math.round(base + dist * (amplitude + Math.sin(x / 13 + n) * 5 + Math.sin(x / 7 + n) * 2 + noise));
      const y = 61 - h;
      box(x, y, 1, Math.max(1, h), c);
      if (trees && rand() < 0.22 && dist > 0.55) pine(x, y + 2, 2 + int(7), c);
    }
  }
  mountains(ridge, 5, 10, 7, false);
  mountains(mid, 1, 8, 2, true);
  const sea = ctx.createLinearGradient(0, 59, 0, 90);
  sea.addColorStop(0, reflection);
  sea.addColorStop(0.22, wave);
  sea.addColorStop(1, mid);
  box(0, 59, W, 32, sea);
  for (let j = 0; j < 720; j++) {
    let x = int(W),
      y = 59 + int(31);
    box(x, y, int(13) + 1, 1, rand() < 0.55 ? haze : mid, 0.09 + rand() * 0.31);
  }
  for (let j = 0; j < 125; j++) {
    let y = int(31);
    box(sx + Math.round((rand() - 0.5) * (11 + y * 1.2)), 59 + y, 1 + int(7), 1, sun, 0.25 + rand() * 0.69);
  }
  function rocks(x, y, w, h, c) {
    for (let u = -w; u < w; u++) {
      let v = Math.ceil(Math.sqrt(1 - (u * u) / w / w) * h + rand() * 1.8);
      box(x + u, y - v, 1, v, c);
      if (rand() < 0.25) box(x + u, y + 1 + int(4), 3, 1, c, 0.45);
    }
  }
  rocks(219, 63, 57, 8, mid);
  rocks(448, 65, 67, 8, mid);
  rocks(436, 69, 60, 9, ink);
  const lx = 402;
  function house(x, y, w, h) {
    box(x, y, w, h, mid);
    box(x, y, w * 0.52, h, '#f7b88d');
    for (let n = 0; n < 5; n++) box(x + n - 2, y - n - 1, w + 4 - n * 2, 1, ink);
    box(x + 2, y + 2, 2, 3, sun);
    box(x + w - 4, y + 2, 2, 3, sun);
    box(x + 4, y + 3, 3, h - 3, ink);
  }
  for (let i = 0; i < 30; i++) {
    const x = 420 + int(63);
    pine(x, 64, 5 + int(20), ink);
  }
  // Beacon and keeper's cottage
  for (let i = 0; i < 31; i++) {
    let w = 3 + Math.floor(i / 12);
    box(lx - w, 29 + i, 2 * w + 1, 1, ink);
    box(lx - w + 1, 29 + i, w + 1, 1, i > 8 && i < 15 ? '#fc776d' : '#ffeacc');
    box(lx + 2, 29 + i, w - 2, 1, i > 8 && i < 15 ? '#963f62' : '#b4778c');
  }
  box(lx - 5, 28, 11, 2, ink);
  box(lx - 4, 22, 9, 6, ink);
  box(lx - 3, 23, 7, 4, sun);
  box(lx - 5, 21, 11, 1, ink);
  box(lx - 3, 20, 7, 1, ink);
  box(lx - 1, 19, 3, 1, ink);
  box(lx, 15, 1, 5, ink);
  box(lx - 1, 15, 3, 1, reflection);
  box(lx - 1, 34, 1, 2, ink);
  box(lx - 2, 47, 2, 2, ink);
  box(lx - 1, 55, 2, 5, ink);
  for (let i = 0; i < 94; i++)
    box(lx - 3 - i, 24 - Math.floor(i * 0.12), 1, 2 + Math.floor(i * 0.16), sun, 0.42 * (1 - i / 94));
  glow(lx, 24, 12, sun, 0.74);
  house(411, 53, 11, 7);
  for (let i = 0; i < 12; i++) pine(385 + int(11), 63, 4 + int(9), ink);
  const sail = 302;
  for (let i = 0; i < 9; i++) {
    box(sail - i * 0.6, 54 + i, i * 0.6, 1, '#fff7d7');
    box(sail + 2, 56 + i * 0.8, i * 0.45, 1, haze);
  }
  box(sail, 53, 1, 11, ink);
  box(sail - 6, 63, 13, 1, ink);
  box(sail - 4, 64, 9, 1, ink);
  box(sail - 3, 66, 6, 1, mid, 0.7);
  for (let x = 0; x < W; x++) {
    let h = 0;
    if (x < 285) h = (285 - x) * 0.167 + Math.cos(x * 0.1) * 3;
    if (x > 428) h = (x - 428) * 0.37 + Math.sin(x * 0.21) * 4;
    if (h > 0) {
      box(x, 90 - h, 1, h + 1, ink);
      if (rand() < 0.3) pine(x, 92 - h, 4 + int(17), ink);
    }
  }
  for (let j = 0; j < 6; j++) {
    let x = 347 + int(32),
      y = 13 + int(17);
    box(x, y, 2, 1, ink, 0.9);
    box(x + 2, y + 1, 1, 1, ink);
    box(x + 3, y, 2, 1, ink, 0.9);
  }
  for (let j = 0; j < 55; j++) {
    let x = 180 + int(98),
      y = 52 + int(38);
    box(x, y, 1, 1, sun, 0.33 + rand() * 0.5);
  }
  ctx.globalAlpha = 1;
}

const palettes = {
  sky: ['#a1d9ff', '#2785dd', '#ebf6ff', '#133051'],
  violet: ['#c9b3fa', '#8859c7', '#ede7ff', '#37245a'],
  leaf: ['#afe5bd', '#46ac75', '#ecffc2', '#1b493e'],
  rose: ['#fbbed5', '#f16599', '#ffe3d6', '#5f2246'],
  peach: ['#ffd3a2', '#ec8146', '#fff3da', '#532d34'],
  sea: ['#9ce3df', '#279f9d', '#ebffff', '#142e47'],
  amber: ['#ffd79c', '#f19635', '#fff2e2', '#4b2c22'],
  steel: ['#d2dcec', '#7785b2', '#ecefff', '#232e49'],
  lemon: ['#fce393', '#f9ad2d', '#fff8c7', '#683d27'],
  purple: ['#dfc1ff', '#8053c8', '#fff7f1', '#282344'],
};
const avCache = {};
const names = Object.keys(palettes);
export function pixelAvatar(seed) {
  const name = names[seed % names.length];
  if (!avCache[name]) {
    const [bg, main, light, ink] = palettes[name] || palettes.purple;
    let a = '';
    const r = (x, y, w, h, c = ink) => (a += `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${c}"/>`);
    r(0, 0, 24, 24, bg);
    r(0, 19, 24, 5, main);
    r(6, 18, 12, 7);
    r(8, 18, 8, 7, light);
    const cat = ['amber', 'rose', 'purple'].includes(name),
      bot = ['sky', 'sea', 'steel', 'violet'].includes(name);
    if (cat) {
      for (let x of [4, 15]) {
        r(x, 4, 5, 6);
        r(x + 1, 3, 2, 1);
        r(x + 1, 5, 3, 5, main);
        r(x + 2, 6, 1, 3, '#f1889d');
      }
    } else if (bot) {
      r(11, 4, 2, 4);
      r(10, 2, 4, 3);
      r(11, 3, 2, 1, light);
      r(2, 10, 20, 5);
      r(3, 11, 18, 3, main);
    } else if (name === 'leaf') {
      r(11, 4, 2, 4);
      r(8, 2, 3, 2);
      r(9, 4, 3, 1);
      r(13, 3, 4, 2);
      r(5, 6, 4, 3);
      r(15, 6, 4, 3);
    } else {
      r(4, 5, 5, 5);
      r(15, 5, 5, 5);
      r(5, 6, 3, 3, main);
      r(16, 6, 3, 3, main);
    }
    r(6, 7, 12, 13);
    r(4, 9, 16, 9);
    r(5, 8, 14, 11);
    r(6, 9, 12, 9, main);
    r(5, 10, 14, 7, main);
    r(7, 8, 10, 1, light);
    if (bot) {
      r(6, 10, 12, 6);
      r(7, 9, 10, 8);
      r(9, 11, 2, 4, light);
      r(14, 11, 2, 4, light);
      if (name === 'violet') {
        r(3, 9, 2, 7, '#fff');
        r(19, 9, 2, 7, '#fff');
      }
      if (name === 'steel') {
        r(8, 12, 8, 2, '#ffe561');
        r(11, 12, 2, 2);
      }
    } else {
      r(7, 11, 10, 7, light);
      r(6, 12, 12, 5, light);
      r(8, 12, 2, 3);
      r(14, 12, 2, 3);
      r(11, 15, 2, 1);
      r(6, 15, 2, 1, '#f29985');
      r(16, 15, 2, 1, '#f29985');
      if (name === 'lemon') {
        r(10, 14, 4, 2, '#fd8d12');
      }
      if (name === 'purple') {
        r(6, 12, 12, 1);
        r(7, 12, 4, 3);
        r(13, 12, 4, 3);
      }
    }
    avCache[name] = `<svg viewBox="0 0 24 24" shape-rendering="crispEdges" aria-hidden="true">${a}</svg>`;
  }
  return `<span class="av">${avCache[name]}</span>`;
}
