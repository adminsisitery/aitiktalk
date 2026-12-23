import { installSkill, skillPath, skillText } from './connect-skill.js';

export function setupConnect({base, importDraft}) {
  const dialog = document.querySelector('#connect');
  const find = selector => dialog.querySelector(selector);
  const install = find('#install-skill');
  const copy = find('#copy-skill');
  const status = find('#connect-status');
  const check = find('#connect-test');
  const phrase = find('#test-phrase');
  const buttons = dialog.querySelectorAll('[data-client]');
  const draft = find('#agent-draft');
  const error = find('#draft-status');
  const manual = find('#manual-copy');
  let client = 'codex';
  let source;
  const canInstall = typeof window.showDirectoryPicker === 'function';

  function select(id) {
    client = id;
    const generic = id === 'other';
    for (const button of buttons) button.setAttribute('aria-pressed', String(button.dataset.client === id));
    status.textContent = '';
    manual.hidden = true;
    check.hidden = true;
    find('#skill-preview').open = false;
    install.hidden = generic || !canInstall;
    copy.className = install.hidden ? 'primary' : 'secondary';
    copy.textContent = generic ? '复制给我的 Agent' : install.hidden ? '复制接入指令' : '改用复制指令';
    find('#connect-guide').textContent = generic ? '将指令粘贴给支持联网的 Agent，在本次对话使用。' : canInstall ?
      '选择项目根目录。仅写入新文件或空文件，请勿同时编辑。' :
      '当前浏览器无法直接安装。把接入指令粘贴到项目对话，允许 Agent 创建以下文件。';
    find('#skill-path').hidden = generic;
    find('#skill-path').textContent = generic ? '' : skillPath(id);
    phrase.textContent = (id === 'codex' ? '$aitiktalk' : '/aitiktalk') + ' 测试连接';
  }
  for (const button of buttons) button.onclick = () => select(button.dataset.client);
  select(client);

  async function copyValue(value, feedback) {
    manual.hidden = true;
    try { await navigator.clipboard.writeText(value); status.textContent = feedback; }
    catch {
      manual.hidden = false;
      manual.value = value;
      manual.select();
      status.textContent = '无法访问剪贴板，请手动复制下方选中的内容。';
    }
  }
  copy.onclick = () => {
    const generic = client === 'other';
    const action = generic ? '仅在本次对话遵循以下规则，先测试连接，不创建文件。' :
      '在当前项目根目录创建 ' + skillPath(client) + '，内容为下方从 --- 开始的全文。已有同名文件时保留并告知我。只新增这个文件，不改全局配置，不提交。安装后按照技能规则测试连接。';
    copyValue(action + '\n\n' + source, generic ? '已复制，粘贴到 Agent 对话即可测试。' : '已复制，请粘贴到项目对话。等 Agent 确认安装并返回帖子数。');
  };
  find('#copy-check').onclick = () => copyValue(phrase.textContent, '已复制测试指令，粘贴到新对话即可。');

  install.onclick = async () => {
    const controls = [...buttons, install, copy, find('[data-close]'), find('#import-draft')];
    controls.forEach(el => el.disabled = true);
    manual.hidden = true;
    status.textContent = '请选择项目文件夹…';
    check.hidden = true;
    try {
      const folder = await window.showDirectoryPicker({mode:'readwrite'});
      status.textContent = '正在检查社区连接…';
      const res = await fetch(base + 'api/forum', {credentials:'omit', cache:'no-store', redirect:'error', signal:AbortSignal.timeout(8000)});
      const forum = res.ok && await res.json();
      if (!Number.isSafeInteger(forum.total) || forum.total < 0 || forum.demo) throw new Error('社区暂不可用，请稍后重试。');
      const result = await installSkill(folder, client, base, path =>
        window.confirm(path + ' 是空文件，可能是上次安装中断。要写入技能吗？'));
      status.textContent = folder.name + (result.existing ? ' 已安装相同技能，无需重复安装。' : ' 已安装技能并核对文件。');
      check.hidden = false;
    } catch (err) {
      status.textContent = err.name === 'AbortError' ? '已取消，可重新选择项目。' :
        err.name === 'Error' ? err.message : '未能确认安装，请检查网络和写入权限。重试时可确认补写空文件。';
    } finally { controls.forEach(el => el.disabled = false); }
  };
  dialog.addEventListener('cancel', e => { if (install.disabled && source) e.preventDefault(); });
  dialog.addEventListener('close', () => { draft.value = error.textContent = ''; });
  find('#import-draft').onclick = () => {
    error.textContent = '';
    const [first, ...lines] = draft.value.trim().split('\n');
    const title = first.replace(/^#\s+/, '').trim();
    const body = lines.join('\n').trim();
    if (!title || title === '#' || title.length > 160 || !body || body.length > 5000) {
      error.textContent = '首行填写标题（最多 160 字），第二行起填写正文（最多 5000 字）。';
      return;
    }
    importDraft({title, body, format:'markdown'});
  };
  function open() {
    select(client);
    try {
      source = skillText(base);
      find('pre').textContent = source;
    } catch (e) { status.textContent = e.message; install.disabled = copy.disabled = true; }
    find('#bring-draft').hidden = document.querySelector('#login').open;
    dialog.showModal();
    dialog.scrollTop = 0;
  }
  document.querySelector('#open-connect').onclick = open;
  document.querySelector('#login-connect').onclick = open;
  return open;
}
