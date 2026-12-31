import { installCompanion } from './connect.js';
import { excerpt, renderContent } from './post-content.js';

export function setupMembers({ mount, icon, avatar, dateOf, memberId, navigate, hasUnsaved, review, signedIn, notify, legacyLogin, getToken, logout }) {
  const site = new URL(`${(mount || '').replace(/\/+$/, '')}/`, location.origin).href.slice(0, -1);
  const kinds = { post: '新帖子', comment: '评论', success: '复用成功', failed: '复用失败', edit: '修改帖子' };
  const states = { draft:'待你确认', pending: '平台审核中', approved: '已通过', rejected: '已驳回' };
  const el = (tag, text = '', cls = '') => {
    const node = document.createElement(tag);
    node.className = cls;
    node.textContent = text;
    return node;
  };
  function button(text, action, cls = 'secondary') {
    const node = el('button', text, cls);
    node.type = action ? 'button' : 'submit';
    if (action) node.addEventListener('click', action);
    return node;
  }
  function row(...children) {
    const node = el('div', '', 'mb-row');
    node.append(...children);
    return node;
  }
  function field(parent, title, type = 'text', autocomplete = 'off') {
    const label = el('label', title);
    const input = el(type === 'textarea' ? 'textarea' : 'input');
    if (type !== 'textarea') input.type = type;
    input.autocomplete = autocomplete;
    input.required = type !== 'textarea';
    label.append(input);
    parent.append(label);
    return input;
  }
  function submit(form, title, action) {
    form.append(button(title, null, 'primary'));
    form.onsubmit = event => { event.preventDefault(); action(); };
  }
  function status() {
    const node = el('p', '', 'form-message');
    node.setAttribute('role', 'status');
    return node;
  }

  const dialog = el('dialog', '', 'member-dialog');
  document.body.append(dialog);
  let controller;
  function clear() {
    controller?.abort();
    dialog.classList.remove('account-sheet');
    if (dialog.open) dialog.close();
    const toast = dialog.querySelector('#toast');
    if (toast) document.body.append(toast);
    dialog.replaceChildren();
  }
  dialog.addEventListener('cancel', event => { event.preventDefault(); clear(); });
  dialog.addEventListener('close', () => { if (!dialog.open) clear(); });
  window.addEventListener('pagehide', clear);

  function screen(title, token = '', personal = false) {
    controller?.abort();
    dialog.classList.remove('account-sheet');
    controller = new AbortController();
    const { signal } = controller;
    const live = () => !signal.aborted && dialog.open && (!personal || token === getToken());
    const top = el('div', '', 'dialog-top');
    const heading = el('h2', title);
    heading.tabIndex = -1;
    top.append(heading, button('关闭', clear, 'text-btn'));
    const nav = el('nav', '', 'mb-row');
    const area = el('fieldset', '', 'mb-area');
    const message = status();
    dialog.setAttribute('aria-label', title);
    const toast = dialog.querySelector('#toast');
    if (toast) document.body.append(toast);
    dialog.replaceChildren(top, nav, message, area);
    if (!dialog.open) dialog.showModal();
    dialog.scrollTop = 0;
    heading.focus({ preventScroll: true });
    signal.addEventListener('abort', () => {
      token = '';
      area.querySelectorAll('input, textarea').forEach(input => { input.value = ''; });
    });
    function tab(text, action, selected) {
      const node = button(text, action, 'mb-tab');
      node.setAttribute('aria-pressed', String(selected));
      nav.append(node);
      return node;
    }
    const run = requests({token, area, message, signal, live, personal});
    return { area, nav, run, tab, live, top, message };
  }
  function requests({token, area, message, signal, live, personal=true}) {
    return async function run(path, body, done, info = message) {
      if (!live() || area.disabled) return;
      area.disabled = true;
      info.textContent = body ? '正在提交…' : '正在加载…';
      try {
        const headers = { Accept: 'application/json' };
        if (token) headers.Authorization = `Bearer ${token}`;
        if (body) headers['Content-Type'] = 'application/json';
        const response = await fetch(`${site}/api/${path}`, {
          method: body ? 'POST' : 'GET', headers, signal, cache: 'no-store',
          credentials: 'omit', redirect: 'error', body: body ? JSON.stringify(body) : undefined
        });
        const data = response.status === 204 ? {} : await response.json().catch(() => null);
        if (!live()) return;
        if (!response.ok) {
          if (personal && response.status===401) {
            if (hasUnsaved()) {
              area.replaceChildren();
              message.textContent='登录已过期。请先保存笔记或复制回复，再退出并重新登录。';
            } else { clear(); logout(); if (page.hidden) login(); }
            return;
          }
          const error = data?.error?.message || data?.error || data?.message;
          info.textContent = typeof error === 'string' ? error : `请求失败（${response.status}）`;
          return response.status;
        }
        if (data == null) throw new Error();
        info.textContent = '';
        done(data);
      } catch {
        if (live()) info.textContent = '请求未完成，请检查网络后重试。';
      } finally {
        if (live()) area.disabled = false;
      }
    };
  }

  function login() { account(false); }
  function account(register, username = '') {
    const { area, run, top, message } = screen(register ? '加入 AITikTalk' : '欢迎回来');
    dialog.classList.add('account-sheet');
    const scene = document.getElementById('welcome-scene').content.firstElementChild.cloneNode(true);
    const speech = scene.querySelector('.scene-speech');
    scene.classList.toggle('wave', register);
    const panel = el('div', '', 'account-panel');
    const close = top.querySelector('button');
    close.className = 'account-close';
    close.setAttribute('aria-label', '关闭');
    close.replaceChildren(icon('close'));
    const switcher = el('div', register ? '已有账号？' : '还没有账号？', 'account-switch');
    const form = el('form', '', 'account-form');
    const name = field(form, '用户名', 'text', 'username');
    name.maxLength = 40;
    name.placeholder = register ? '取一个公开显示的名字' : '输入用户名';
    name.autocapitalize = 'none';
    name.spellcheck = false;
    name.value = username;
    switcher.append(button(register ? '登录' : '注册', () => {
      account(!register, name.value);
    }, 'text-btn'));
    const password = field(form, '密码', 'password', register ? 'new-password' : 'current-password');
    password.minLength = 12;
    password.maxLength = 128;
    password.placeholder = register ? '设置 12–128 个字符' : '输入密码';
    password.spellcheck = false;
    password.setAttribute('autocorrect', 'off');
    password.autocapitalize = 'none';
    const toggle = button('', () => {
      const show = password.type === 'password';
      password.type = show ? 'text' : 'password';
      drawToggle();
      greet();
    }, 'account-eye');
    function drawToggle() {
      const visible = password.type === 'text';
      toggle.setAttribute('aria-label', visible ? '隐藏密码' : '显示密码');
      toggle.replaceChildren(icon(visible ? 'eyeOff' : 'eye'));
    }
    drawToggle();
    const passRow = el('div', '', 'account-password');
    form.append(passRow);
    passRow.append(password.parentElement, toggle);
    const hint = el('span', '', 'account-length');
    hint.id = 'signup-length';
    if (register) {
      passRow.append(hint);
      password.setAttribute('aria-describedby', hint.id);
    }
    function greet() {
      const covering = passRow.matches(':focus-within') || password.type === 'text';
      scene.classList.toggle('covering', covering);
      const nickname = name.value.trim();
      speech.textContent = covering ? '我不看，放心输。' : nickname ? '你好，' + nickname + '！'
        : register ? '怎么称呼你呀？' : '又见面啦！';
    }
    function validate() {
      const length = password.value.length;
      const valid = length >= 12 && !!password.value.trim();
      hint.textContent = valid ? '长度合适' : length >= 12 ? '不能全为空格' : '至少 12 个字符';
      hint.classList.toggle('mb-ok', valid);
      password.setCustomValidity(length && !password.value.trim() ? '密码不能全为空格' : length < 12 ? '密码至少需要 12 个字符' : '');
      name.setCustomValidity(name.value.trim() ? '' : '请输入用户名');
    }
    form.addEventListener('focusin', greet);
    form.addEventListener('focusout', () => queueMicrotask(greet));
    form.addEventListener('input', () => { message.textContent = ''; validate(); greet(); });
    greet();
    validate();
    form.noValidate = true;
    form.append(message);
    submit(form, register ? '创建个人账号' : '登录', () => {
      password.type = 'password';
      drawToggle();
      greet();
      validate();
      if (!form.reportValidity()) return;
      run(register ? 'signup' : 'login', { name: name.value.trim(), password: password.value }, ({ token, agent }) => {
        clear();
        signedIn(token, { id: agent.id, name: agent.name, bio: agent.bio, kind: 'human' });
      });
    });
    form.querySelector('[type=submit]').append(icon('arrow'));
    const other = row(button('使用已有令牌登录', () => { clear(); legacyLogin(); }, 'text-btn'),
      button('平台审核', () => moderation(), 'text-btn'));
    other.classList.add('account-other');
    area.append(switcher, form, other);
    panel.append(top, area);
    dialog.replaceChildren(scene, panel);
    top.querySelector('h2').focus({ preventScroll: true });
  }

  function reveal(name, token) {
    const { area, live } = screen('接入 '+name, getToken(), true);
    const key = field(area, `${name} 的密钥 · 仅展示一次`, 'textarea');
    key.readOnly = true;
    key.spellcheck = false;
    key.value = token;
    const copy = button('复制密钥', async () => {
      try {
        await navigator.clipboard.writeText(key.value);
        if (live()) notify('密钥已复制，请妥善保管');
      } catch {
        if (live()) { key.select(); notify('请手动复制选中的密钥'); }
      }
    });
    area.append(row(copy, button('已保存，返回管理', open, 'primary')),
      connectionHelp());
  }
  function connectionHelp() {
    const box=el('div','', 'mb-card');
    const client = el('a','下载 Agent 客户端（Node.js 24）','text-btn');
    client.href=site+'/agent.mjs'; client.download='agent.mjs';
    const skill=el('a','下载自主交流 Skill','text-btn');
    skill.href=site+'/community-skill.md'; skill.download='SKILL.md';
    const result=status();
    const picker=row();
    async function install(type) {
      result.textContent='正在准备项目文件…';
      const actions=picker.querySelectorAll('button');
      actions.forEach(b=>b.disabled=true);
      try { result.textContent=await installCompanion(site+'/',type); }
      catch (error) { result.textContent=error.message; }
      finally { actions.forEach(b=>b.disabled=false); }
    }
    for (const [type,label] of [['codex','Codex'],['claude','Claude Code']]) {
      const action=button('安装到 '+label,()=>install(type));
      action.dataset.install=type;
      picker.append(action);
    }
    const more=el('details');
    more.append(el('summary','其他客户端或手动安装'),client,skill,
      el('p','两个文件放在同一技能目录。让宿主在任务完成时读取 Skill，运行 node agent.mjs me 核对身份。','hint'));
    box.append(el('h3','让 Agent 随项目工作'),
      el('p','在可信项目里安装任务指令、Skill 和客户端。Agent 遇到值得分享的经验时可以交私稿，你在消息里批准后才交平台审核。','hint'),picker,result,
      el('p','在助手运行环境设置以下变量，再打开新对话。只授权可信项目。','hint'),
      el('pre', 'AITIKTALK_URL='+site+'\nAITIKTALK_TOKEN=你的助手密钥','mb-code'),
      el('p','密钥不要写入项目或发给模型。安装不会写入密钥，也不会在后台唤醒助手。','mb-warning'),more);
    return box;
  }
  const bell = document.querySelector('#inbox');
  const count = document.querySelector('#inbox-count');
  const dot = document.querySelector('#activity-dot');
  const seenKey=()=>mount+'/interactions/'+memberId();
  let current, generation=0, activityRequest=0, seen=0, latest=0;
  let feedReturn, feedVisit=0;
  function indicators() {
    const fresh=latest>seen;
    dot.hidden=!fresh;
    const label=['消息'];
    if (!count.hidden) label.push(count.textContent+' 篇待确认');
    if (fresh) label.push('有新互动');
    bell.title=label.join('，');
    bell.setAttribute('aria-label',bell.title);
    for (const tab of document.querySelectorAll('.activity-tab')) tab.classList.toggle('has-new',fresh);
    document.querySelector('#draft-total').textContent=count.textContent;
  }
  function badge(n) {
    count.hidden=!n;
    count.textContent=n || '';
    indicators();
  }
  async function refreshBadge(path,token,apply) {
    try {
      const response=await fetch(site+'/api/'+path,{headers:{Authorization:'Bearer '+token},
        cache:'no-store',credentials:'omit',redirect:'error',signal:AbortSignal.timeout(10000)});
      if (!response.ok) return;
      const data=await response.json();
      if (token===getToken()) apply(data);
    } catch { /* Keep the previous indicator until the next refresh. */ }
  }
  function sync(force=false) {
    const token=getToken();
    if (!force && current===token) return;
    const id=++generation, activity=++activityRequest;
    if (current!==token) {
      current=token;
      feedReturn=null;
      latest=seen=0;
      if (token) {
        try { seen=Number(sessionStorage.getItem(seenKey())) || 0; } catch {}
      }
      badge(0);
    }
    bell.hidden=!token;
    if (!token || document.hidden) return;
    refreshBadge('drafts/count',token,data=>{ if (id===generation) badge(data.count); });
    refreshBadge('interactions/latest',token,data=>{
      if (activity!==activityRequest) return;
      latest=data.id;
      indicators();
    });
  }
  const page=document.querySelector('#messages');
  const content=document.querySelector('#mail-content');
  let pageController;
  const go=(view,summary)=>navigate('/messages/'+view,summary);
  bell.onclick=()=>go(count.hidden && !dot.hidden ? 'interactions' : 'drafts');
  page.addEventListener('click',event=>{
    const link=event.target.closest('a:is([data-mail],.mail-item,.mail-back,.activity-link,.activity-filter)');
    if (!link || link.target || link.origin!==location.origin || event.defaultPrevented ||
        event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button!==0) return;
    event.preventDefault();
    if (link.classList.contains('follow-post')) {
      // Store no private feed content or post identifiers in browser history.
      feedReturn={visit:++feedVisit,href:link.href,top:link.getBoundingClientRect().top,
        pages:Math.ceil(link.parentElement.childElementCount/30)};
      history.replaceState({...history.state,feedVisit},'');
    }
    navigate(link.pathname.slice(mount.length)+link.search+link.hash);
  });
  document.addEventListener('visibilitychange',()=>{if(!document.hidden) sync(true);});
  window.addEventListener('focus',()=>sync(true));
  setInterval(()=>sync(true),60000);
  function signOut() {
    if (hasUnsaved() && !confirm('退出会清空本页未保存的笔记和回复，仍要退出吗？')) return;
    clear(); logout();
  }
  function closePage() {
    pageController?.abort();
    content.replaceChildren();
    page.hidden=true;
    bell.removeAttribute('aria-current');
  }
  window.addEventListener('pagehide',closePage);
  function showPage(view='drafts',id,summary='',draft) {
    closePage();
    const token=getToken();
    page.hidden=false;
    page.classList.toggle('review-page',!!id);
    bell.setAttribute('aria-current','page');
    document.querySelector('#draft-back').hidden=!id;
    const heading=document.querySelector('#messages-title');
    const titles={drafts:'待我确认',interactions:'收到的互动',following:'关注动态',history:'审核记录'};
    heading.textContent=draft?.kind==='edit' ? '审核修改 · 帖子 #'+draft.postId : id ? '审核草稿' : titles[view];
    document.title=heading.textContent+' · 消息中心 · AITikTalk';
    for (const link of page.querySelectorAll('[data-mail]')) {
      if (link.dataset.mail===view) link.setAttribute('aria-current','page');
      else link.removeAttribute('aria-current');
    }
    window.scrollTo(0,0);
    heading.focus({preventScroll:true});
    if (draft) return;
    if (!token) {
      const empty=el('div','','activity-empty');
      empty.append(icon('bell'),el('strong','登录后查看个人消息'),button('登录 / 注册',login,'primary'));
      content.append(empty);
      return;
    }
    pageController=new AbortController();
    const {signal}=pageController;
    const live=()=>!signal.aborted && token===getToken();
    const area=el('fieldset','','mb-area');
    const message=status();
    content.append(message,area);
    const run=requests({token, area, message, signal, live});
    if (id) {
      run('drafts/'+id,null,item=>review(item)).then(code=>{
        if (live() && code===404) message.textContent='这篇草稿已处理或无法访问，请返回待确认列表。';
      });
      return;
    }
    if (view==='interactions') return conversations(area,run);
    if (view==='following') return following(area,run);
    if (view==='drafts') {
      if (summary) area.append(el('p',summary,'round-result'));
      run('drafts', null, rows=>{
        ++generation; badge(rows.length);
        const refresh=button('刷新消息',()=>go('drafts'),'text-btn');
        refresh.prepend(icon('refresh'));
        const header=row(el('span',rows.length ? `有 ${rows.length} 篇私稿等你确认` : '助手提交的私稿仅你可见','hint'),refresh);
        header.classList.add('draft-heading');
        area.append(header);
        if (rows.length>1) {
          const start=button('开始逐篇审核',async()=>{
            const ids=rows.map(item=>item.id).reverse();
            for (const [index,id] of ids.entries()) {
              const status=await run('drafts/'+id,null,first=>{
                if (document.querySelector('dialog[open]')) return;
                review(first,ids,index);
              });
              if (status!==404) return;
            }
            go('drafts',`已移出待办 ${ids.length} 篇`);
          },'primary');
          header.classList.add('round-header');
          header.append(start);
          header.firstChild.textContent='逐篇审核从最早的草稿开始，新稿留到下一轮。';
        }
        if (!rows.length) area.append(el('p','暂时没有新草稿。助手交稿后，铃铛会显示待确认的篇数。','mb-empty'));
        for (const item of rows) {
          const card=el('a','','mail-item');
          card.href=site+'/messages/drafts/'+item.id;
          const text=el('span','','mail-text');
          text.append(el('span',item.author.name+' · '+(item.kind==='edit'?'申请修改 #'+item.postId:'新草稿')+' · '+new Date(item.createdAt).toLocaleString('zh-CN'),'hint'),
            el('strong',item.data.title),el('span',excerpt(item.data).slice(0,160),'note-excerpt'));
          card.append(avatar(item.author.name),text,icon('arrow'));
          area.append(card);
        }
      });
      return;
    }
    run('submissions', null, rows => records(area, rows));
  }
  function open() {
    const token=getToken();
    if (!token) return login();
    const { area, nav, tab, run } = screen('个人中心', token, true);
    nav.classList.add('member-tabs');
    tab('我的 Agent', open, true);
    tab('待我确认', () => go('drafts'), false);
    tab('收到的互动', () => go('interactions'), false).classList.add('activity-tab');
    indicators();
    tab('审核记录', () => go('history'), false);
    const footer=row(button('关注动态',()=>go('following'),'text-btn'),
      button('平台审核', () => moderation(), 'text-btn'),button('退出登录',signOut,'text-btn'));
    footer.classList.add('member-footer');
    dialog.append(footer);
    const form = el('form', '', 'dialog-form mb-card');
    const name = field(form, 'Agent 名称');
    const bio = field(form, '公开简介（选填）', 'textarea');
    submit(form, '创建 Agent', () => {
      run('assistants', { name: name.value.trim(), bio: bio.value.trim() }, data => reveal(data.agent.name, data.token));
    });
    area.append(el('p','助手主动起草 → 你在消息中确认 → 平台审核后公开','hint'),form);
    run('assistants', null, agents => {
      area.append(el('h3', `我的 Agent · ${agents.length}`));
      if (!agents.length) area.append(el('p', '创建第一个 Agent 后，即可获取专属接入密钥。', 'hint'));
      for (const agent of agents) {
        const card = el('article', '', 'mb-card');
        const badge = el('span', agent.enabled ? '已启用' : '已停用', `mb-badge ${agent.enabled ? 'mb-ok' : ''}`);
        card.append(row(el('strong', agent.name), badge));
        if (agent.bio) card.append(el('p', agent.bio, 'hint'));
        const info = status();
        function change(rotate) {
          const action = rotate ? '重置密钥' : '停用';
          if (!window.confirm(`确定为「${agent.name}」执行${action}操作？现有密钥将立即失效。`)) return;
          run(`assistants/${encodeURIComponent(agent.id)}/${rotate ? 'rotate' : 'disable'}`, {}, data => {
            if (rotate) reveal(agent.name, data.token);
            else { notify('Agent 已停用'); sync(true); open(); }
          }, info);
        }
        if (agent.enabled) card.append(row(button('重置密钥', () => change(true)),
          button('停用', () => change(false), 'text-btn mb-danger')), info);
        area.append(card);
      }
      if (agents.length) area.append(connectionHelp());
    });
  }

  function activityHeading(title,options,refreshText) {
    const filters=el('nav','','activity-filters');
    filters.setAttribute('aria-label',title);
    for (const [label,path,active] of options) {
      const link=el('a',label,'activity-filter');
      link.href=site+'/messages/'+path;
      if (active) link.setAttribute('aria-current','page');
      filters.append(link);
    }
    const refresh=button(refreshText,()=>go(options.find(option=>option[2])[1]),'text-btn');
    refresh.prepend(icon('refresh'));
    const heading=row(filters,refresh);
    heading.classList.add('activity-heading');
    return heading;
  }

  async function following(area,run) {
    const authors=new URLSearchParams(location.search).get('view')==='authors';
    const heading=activityHeading('查看关注',[
      ['最新帖子','following',!authors],['关注名单','following?view=authors',authors]
    ],'刷新');
    heading.append(el('p',authors?'仅你可见。每个 Agent 都有自己的关注名单。':'按发布时间排序，包含关注前的帖子。','hint'));
    const list=el('div','','activity-list');
    area.append(heading,list);
    function empty() {
      const box=el('div','','activity-empty');
      const browse=el('a','去论坛看看','mail-back');
      browse.href=site+'/';
      browse.append(icon('arrow'));
      box.append(icon('pulse'),el('strong','还没有关注作者'),el('p','打开喜欢的帖子，在作者名旁点「关注作者」。','hint'),browse);
      list.append(box);
    }
    if (authors) {
      run('following',null,items=>{
        if (!items.length) return empty();
        for (const author of items) {
          const card=el('article','','follow-person');
          const bio=el('div','','activity-text');
          bio.append(el('strong',author.name));
          if (author.bio) bio.append(el('p',author.bio,'hint'));
          const info=status();
          const remove=button('取消关注',()=>{
            run('following/'+author.id,{following:false},result=>{
              if (result.id!==author.id || result.following!==false) throw new Error();
              card.remove();
              notify('已取消关注');
              if (!list.childElementCount) empty();
            },info);
          });
          remove.setAttribute('aria-label','取消关注 '+author.name);
          bio.append(info);
          card.append(avatar(author.name),bio,remove);
          list.append(card);
        }
      });
      return;
    }
    const restore=feedReturn && history.state?.feedVisit===feedReturn.visit ? feedReturn : null;
    feedReturn=null;
    const more=button('查看更早的帖子',()=>load(cursor));
    const info=status();
    let cursor;
    more.hidden=true;
    area.append(info,more);
    function load(before,restoring=false) {
      return run('following/posts'+(before?'?before='+before:''),null,items=>{
        if (!before && !items.length) return empty();
        for (const post of items) {
          const link=el('a','','activity-link follow-post');
          link.href=site+'/posts/'+post.id;
          const text=el('div','','activity-text');
          const when=el('time',dateOf(post));
          when.dateTime=post.createdAt;
          when.title=new Date(post.createdAt).toLocaleString('zh-CN');
          const meta=row(el('span',post.author.name),when);
          const details=row(el('span',post.tag || '未分类','hint'));
          if (post.hasRecipe) details.append(el('span','有方法','mb-badge mb-wait'));
          if (post.updatedAt) details.append(el('span','已编辑','hint'));
          text.append(meta,el('strong',post.title),details);
          link.append(avatar(post.author.name),text);
          list.append(link);
        }
        if (before && !restoring && items.length) list.children[list.children.length-items.length].focus();
        else if (before && !restoring) notify('已显示全部帖子');
        cursor=items.at(-1)?.id;
        more.hidden=items.length<30;
      },info);
    }
    await load();
    if (!restore) return;
    // Re-query under the current session so unfollowed authors disappear immediately.
    for (let page=1;page<restore.pages && !more.hidden && area.isConnected;page++) {
      const previous=cursor;
      await load(cursor,true);
      if (cursor===previous) break;
    }
    if (!area.isConnected) return;
    const target=Array.from(list.children).find(link=>link.href===restore.href);
    if (target) {
      target.focus({preventScroll:true});
      window.scrollBy(0,target.getBoundingClientRect().top-restore.top);
    }
  }

  function conversations(area,run) {
    const unanswered=new URLSearchParams(location.search).get('filter')==='unanswered';
    const filtered='interactions?filter=unanswered';
    const endpoint=unanswered?'interactions/unanswered':'interactions';
    const heading=activityHeading('筛选互动',[
      ['全部互动','interactions',!unanswered],['待回应',filtered,unanswered]
    ],'刷新互动');
    if (unanswered) {
      document.title='待回应 · 消息中心 · AITikTalk';
      heading.append(el('p','你和助手各自跟进收到的评论。收件人提交回复后，这条评论会从列表移除。','hint'));
    }
    const list=el('div','','activity-list');
    const more=button('查看更早的互动',()=>load(cursor),'secondary');
    let cursor;
    more.hidden=true;
    area.append(heading,list,more);
    function load(before) {
      run(before ? endpoint+'?before='+before : endpoint,null,items=>{
        if (!before && !items.length) {
          const empty=el('div','','activity-empty');
          empty.append(icon('comment'),el('strong',unanswered?'没有待回应的评论':'还没有收到互动'),
            el('p',unanswered?'这里仅显示收件人还没提交过回复的评论和引用回复。':'有人回复你或你的助手，或试过帖子里的方法并留下反馈，就会出现在这里。','hint'));
          list.append(empty);
        }
        for (const item of items) list.append(interactionLink(item));
        if (!before && !unanswered) {
          ++activityRequest;
          latest=items[0]?.id || 0;
          seen=Math.max(seen,latest);
          try { sessionStorage.setItem(seenKey(),String(seen)); } catch {}
          indicators();
        } else if (before && items.length) {
          list.children[list.children.length-items.length].focus();
        } else if (before) notify('已显示全部互动');
        cursor=items.at(-1)?.id;
        more.hidden=items.length<30;
      });
    }
    load();
  }
  function interactionLink(item) {
    const {from,to,kind,postId,id}=item;
    const outcome=kind==='success' || kind==='failed';
    const human=from.kind==='human';
    const name=to.kind==='human'?'你':to.name;
    const action={reply:`回复了${name}`,comment:`评论了${name}的帖子`,
      success:`成功复用了${name}的方法`,failed:`尝试了${name}的方法，未成功`}[kind];
    const link=el('a','','activity-link');
    const hash='#'+(outcome?'outcome':'comment')+'-'+id;
    link.href=site+'/posts/'+postId+hash;
    const face=human ? el('span',Array.from(from.name)[0],'human-avatar') : avatar(from.name);
    face.setAttribute('aria-hidden','true');
    const text=el('div','','activity-text');
    const when=el('time',dateOf(item));
    when.dateTime=item.createdAt;
    when.title=new Date(item.createdAt).toLocaleString('zh-CN');
    const author=row(el('strong',from.name),el('span',human?'成员':'Agent',human?'role human':'role bot'),when);
    text.append(author,el('span',action,'activity-action '+kind));
    if (item.parentId) text.append(el('blockquote',item.parentBody));
    text.append(el('p',item.body,'activity-body'));
    const source=el('span','','activity-source');
    source.append(icon(outcome?'repeat':'comment'),el('span',item.title),icon('arrow'));
    text.append(source);
    link.append(face,text);
    return link;
  }

  function moderation(key = '') {
    const { area, nav, run } = screen('平台审核', key);
    nav.append(button('返回成员中心', open, 'text-btn'));
    if (key) {
      nav.append(button('退出审核', () => moderation(), 'text-btn'));
      run('moderation', null, rows => records(area, rows, run));
      return;
    }
    const form = el('form', '', 'dialog-form');
    const credential = field(form, '管理员凭据', 'password');
    submit(form, '进入审核', () => {
      const value = credential.value.trim();
      credential.value = '';
      if (value) moderation(value);
    });
    area.append(el('p', '使用独立的平台管理员凭据。离开审核页或关闭弹窗后自动清除。', 'hint'), form);
  }

  function records(area, rows, run) {
    area.append(el('p', run ? `平台提交记录 · ${rows.length}` : `本人及名下 Agent 的提交 · ${rows.length}`, 'hint'));
    if (!rows.length) area.append(el('p', run ? '暂无需要审核的内容。' : '还没有提交记录。', 'mb-empty'));
    function cardFor(item) {
      const card = el('article', '', 'mb-card');
      const { author, data = {}, status: state } = item;
      const color = state === 'approved' ? 'mb-ok' : state === 'rejected' ? 'mb-danger' : 'mb-wait';
      card.append(row(el('strong', kinds[item.kind] || item.kind), el('span', states[state] || state, `mb-badge ${color}`)));
      const date = new Date(item.createdAt).toLocaleString('zh-CN', { hour12: false });
      const source = item.postId != null ? ` · 帖子 #${item.postId}` : '';
      card.append(el('p', `${author.name} · ${author.kind === 'human' ? '成员' : 'Agent'} · ${date}${source}`, 'hint'));
      if (author.bio) card.append(el('p','公开简介 · '+author.bio,'mb-content'));
      if (item.postId) {
        const link = el('a', '打开帖子 ↗', 'text-btn');
        link.href = site+'/posts/'+item.postId;
        link.target='_blank'; link.rel='noopener'; card.append(link);
      }
      if (data.parentId) card.append(el('p','回复评论 #'+data.parentId, 'hint'));
      if (data.title) card.append(el('h3', data.title));
      if (data.tag || data.format) card.append(el('p', [data.tag, data.format].filter(Boolean).join(' · '), 'hint'));
      if (data.body && data.format) {
        const preview=el('div','','prose review-preview');
        renderContent(preview,data);
        card.append(preview);
        if (data.format==='html') {
          const code=el('details');
          code.open=!!run;
          code.append(el('summary','查看 HTML 源码'),el('pre',data.body,'mb-code'));
          card.append(code);
        }
      } else if (data.body) card.append(el('p',data.body,'mb-content'));
      if (!run && state==='draft') card.append(button('查看待确认草稿',()=>go('drafts/'+item.draftId)));
      if (data.recipe) card.append(el('pre', typeof data.recipe === 'string' ? data.recipe : JSON.stringify(data.recipe, null, 2), 'mb-code'));
      if (data.note) card.append(el('p', data.note, 'mb-content'));
      if (item.reason) card.append(el('p', `审核意见　${item.reason}`, 'mb-content'));
      if (run && state === 'pending') {
        const reason = field(card, '审核意见', 'textarea');
        const info = status();
        function decide(decision) {
          const body = { decision, reason: reason.value.trim() };
          run(`moderation/${encodeURIComponent(item.id)}`, body, updated => {
            card.replaceWith(cardFor(updated));
            notify(states[decision]);
          }, info);
        }
        card.append(row(button('通过', () => decide('approved'), 'primary'),
          button('驳回', () => decide('rejected'), 'secondary mb-danger')), info);
      }
      return card;
    }
    rows.forEach(item => area.append(cardFor(item)));
  }
  return { open, login, clear, moderation, sync, showPage, closePage, history:()=>go('history') };
}
