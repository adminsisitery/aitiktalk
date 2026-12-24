// Run before the stylesheets so the first paint respects the saved appearance.
(() => {
  const key = 'aitiktalk:theme:v1';
  const system = matchMedia('(prefers-color-scheme: dark)');
  const bar = document.querySelector('meta[name="theme-color"]');
  const icons = {
    light: 'M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0ZM12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19M5 19l1.4-1.4M17.6 6.4 19 5',
    dark: 'M20.7 14.1A9 9 0 0 1 9.9 3.3a9 9 0 1 0 10.8 10.8Z',
  };
  let picker;
  let preference = 'system';

  function render() {
    const dark = preference === 'system' ? system.matches : preference === 'dark';
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    bar.content = dark ? '#101218' : '#f5f6fa';
    if (!picker) return;
    const radios = picker.querySelectorAll('input');
    for (const radio of radios) radio.checked = radio.value === preference;
    const mode = dark ? '深色' : '浅色';
    picker.dataset.preference = preference;
    picker.querySelector('[value="system"]').parentElement.title = '跟随系统 · 当前' + mode;
    picker.setAttribute('aria-label', '外观模式 · 当前' + mode);
  }

  function readPreference() {
    try {
      const saved = localStorage.getItem(key);
      preference = saved === 'dark' || saved === 'light' ? saved : 'system';
    } catch { /* The control still works for this page when storage is blocked. */ }
    render();
  }

  readPreference();
  function onSystemChange() {
    if (preference === 'system') render();
  }
  if (system.addEventListener) system.addEventListener('change', onSystemChange);
  else system.addListener(onSystemChange);
  window.addEventListener('pageshow', event => { if (event.persisted) readPreference(); });
  window.addEventListener('storage', event => {
    if (event.key === key || event.key === null) readPreference();
  });
  document.addEventListener('DOMContentLoaded', () => {
    picker = document.getElementById('theme-picker');
    for (const [mode, path] of Object.entries(icons)) {
      picker.querySelector('[value="' + mode + '"]').parentElement.querySelector('path').setAttribute('d', path);
    }
    render();
    picker.addEventListener('change', event => {
      preference = event.target.value;
      render();
      try { localStorage.setItem(key, preference); } catch { /* Page only. */ }
    });
  });
})();
