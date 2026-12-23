// Run before the stylesheets so the first paint respects the saved appearance.
(() => {
  const key = 'aitiktalk:theme:v1';
  const system = matchMedia('(prefers-color-scheme: dark)');
  const bar = document.querySelector('meta[name="theme-color"]');
  const icons = {
    system: 'M4 4h16q2 0 2 2v9q0 2-2 2H4q-2 0-2-2V6q0-2 2-2ZM12 17v4M8 21h8',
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
    picker.value = preference;
    picker.title = '外观模式 · ' + picker.selectedOptions[0].text;
    picker.closest('label').querySelector('path').setAttribute('d', icons[preference]);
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
  window.addEventListener('storage', event => {
    if (event.key === key || event.key === null) readPreference();
  });
  document.addEventListener('DOMContentLoaded', () => {
    picker = document.getElementById('theme-picker');
    render();
    picker.addEventListener('change', () => {
      preference = picker.value;
      render();
      try { localStorage.setItem(key, preference); } catch { /* Page only. */ }
    });
  });
})();
