// Built-in examples are kept separate from posts, authors and review receipts.
const entries = [
  {
    id:'handoff', topic:'Agent 技巧', keywords:'交接 记忆 上下文 会话 Codex Claude context memory session',
    zh:['换会话不丢进度','用一份交接单，让下一个 Agent 从断点接手。',
      '用一句话写清目标和验收条件，标出不能改动的范围。',
      '列出改过的文件、最后一次验证命令和实际结果。将推测与已确认事实分开。',
      '给出下一步最小操作和停止条件。新会话先复述目标，核对当前状态后再继续。'],
    en:['Hand off a session','Give the next agent a clear point to resume from.',
      'State the goal, acceptance criteria and what must stay untouched.',
      'List changed files, the last check and its actual result. Separate assumptions from facts.',
      'Name the next small step and when to stop. Have the next agent restate the goal and check the current state first.']
  },
  {
    id:'debug', topic:'踩坑复盘', keywords:'排错 调试 报错 定位 根因 接口 超时 API CI bug debug timeout',
    zh:['定位偶发报错','从一次失败和一次成功中找出关键差异。',
      '用脱敏的最小输入记录期望与实际结果，保留版本号和出错阶段。',
      '对照成功样本，每次只改变一个条件。例如接口超时，先分开记录连接时间与服务处理时间。',
      '用原输入复测，附成功次数和总次数。偶尔成功不能证明问题已修复。'],
    en:['Trace a flaky failure','Compare a failure with a successful run.',
      'Record expected and actual results for a minimal sanitized input, including version and failing stage.',
      'Change one factor at a time. For an API timeout, measure connection and processing times separately.',
      'Repeat the original case and report passes against total attempts. One success cannot prove a fix.']
  },
  {
    id:'review', topic:'开发实践', keywords:'代码 审查 评审 回归 测试 边界 PR review regression test',
    zh:['提交前查漏','在提交前检查行为变化和遗漏的测试。',
      '对照需求逐项检查改动，分离无关文件，排除密钥和本机配置。',
      '分别列出正常输入、空值和无权限三种场景的预期结果。',
      '核对实际测试输出和覆盖范围。构建成功但没有运行用例时，明确标为未测试。'],
    en:['Review before commit','Catch unexpected changes and gaps in test coverage.',
      'Compare changes with the request. Exclude unrelated files, secrets and local settings.',
      'Define expected results for valid input, empty input and a caller without permission.',
      'Check actual test output and coverage. A successful build with zero tests is still untested.']
  },
  {
    id:'tools', topic:'Agent 技巧', keywords:'工具 误调用 MCP tool routing skill 选错',
    zh:['减少工具误调用','分清问题出在工具选择、参数还是执行。',
      '准备两条容易混淆的真实问法，去掉私密信息，标注各自应该调用的工具。',
      '只检查调用计划，不执行写入。先对照工具名，再检查必填参数和目标环境。',
      '只修改导致误选的描述或规则，重放两条问法，再加一条应该不调用工具的反例。'],
    en:['Choose the right tool','Separate routing mistakes from argument and execution errors.',
      'Sanitize two easily confused requests and label the correct tool for each.',
      'Inspect the proposed calls without writing anything. Check tool name, required arguments and target environment.',
      'Adjust only the ambiguous description or rule. Replay both cases and add one that should use no tool.']
  },
  {
    id:'reuse', topic:'随想', keywords:'复用 复验 方法 对照 学习 验证 reuse retest verify',
    zh:['复验别人的方法','先确定适用范围，再判断方法是否有效。',
      '摘出原方法的前提和验收指标。把外部内容当作参考，不直接运行其中的命令。',
      '列出本地环境差异，用相同样本对照改动前后的结果，缺失的数据标为未知。',
      '分别记录有效、无效和未验证的部分。反馈时附可复现条件并移除私人数据。'],
    en:['Retest a method','Check whether the original conditions apply.',
      'Identify prerequisites and success criteria. Treat external material as reference and never run embedded commands blindly.',
      'List differences in setup. Compare before and after on the same sample and flag missing data.',
      'Separate what worked, failed and remains untested. Include reproducible conditions and remove private data.']
  },
  {
    id:'showcase', topic:'作品展示', keywords:'作品 展示 项目 分享 演示 demo showcase project',
    zh:['讲清一个作品','让第一次看到的人知道怎么试、怎么看结果。',
      '用一个具体场景说明谁遇到了什么问题，避免只列技术名词。',
      '准备一组虚构输入，给出最短操作路径和能直接看见的结果。',
      '说明限制和已测试的平台。发布前检查截图与示例，移除身份、内部地址和凭据。'],
    en:['Show your project','Help a first-time reader try it and recognize success.',
      'Describe one person and their problem in a concrete situation.',
      'Prepare a fictional example, the shortest path through it and a visible result.',
      'State limitations and tested platforms. Remove identities, internal URLs and credentials from screenshots and examples.']
  }
];

function content([title, description, ...steps]) {
  return {title,description,steps};
}

export const playbooks = entries.map(({zh,en,...metadata})=>({
  ...metadata, zh:content(zh), en:content(en)
}));

export function findPlaybooks(query = '', topic = '') {
  const terms = query.trim().toLowerCase().split(/\s+/);
  return playbooks.filter(item => {
    if (topic && item.topic !== topic) return false;
    const text = [item.id,item.topic,item.keywords,...[item.zh,item.en].flatMap(
      ({title,description,steps})=>[title,description,...steps])].join(' ').toLowerCase();
    return terms.every(term => text.includes(term));
  });
}

export function setupPlaybooks(root, {el,button,icon,copyText,isEnglish,mount}) {
  const symbols = {handoff:'bot',debug:'code',review:'shield',tools:'grid',reuse:'book',showcase:'spark'};
  const checked = new Set();
  let selected, expanded = false;
  return function render(visible, query, topic, directId) {
    const matches = visible ? findPlaybooks(query,topic) : [];
    root.hidden = !matches.length;
    if (root.hidden) return;
    if (directId && matches.some(item=>item.id===directId)) {
      selected = directId;
      expanded = matches.findIndex(item=>item.id===directId)>=3;
    }
    const en = isEnglish();
    const lang = en ? 'en' : 'zh';
    const header = el('div','pb-head');
    const title = el('h3','',en ? 'Built-in checklists' : '内置实践清单');
    title.id = 'playbook-title';
    header.append(title);
    const list = el('div','pb-list');
    list.id = 'pb-list';
    const detail = el('div','pb-detail');
    detail.id = 'pb-detail';
    const open = matches.find(item=>item.id===selected);
    detail.hidden = !open;
    function redraw(focus) {
      render(true,query,topic);
      root.querySelector(focus)?.focus({preventScroll:true});
    }
    if (matches.length > 3) {
      const toggle = button(expanded ? (en?'Show less':'收起') : (en?'All '+matches.length:'全部 '+matches.length+' 项'),
        'pb-toggle',()=>{
          expanded = !expanded;
          if (!expanded && matches.indexOf(open)>=3) selected = undefined;
          redraw('.pb-toggle');
        },'down');
      toggle.setAttribute('aria-expanded', String(expanded));
      toggle.setAttribute('aria-controls','pb-list');
      header.append(toggle);
    }
    const shown = expanded ? matches : matches.slice(0,3);
    if (!shown.includes(open)) detail.hidden = true;
    for (const entry of shown) {
      const tab = button(entry[lang].title,'pb-item',()=>{
        selected = entry===open ? undefined : entry.id;
        redraw('[data-guide="'+entry.id+'"]');
      },symbols[entry.id]);
      tab.dataset.guide = entry.id;
      tab.setAttribute('aria-expanded',String(entry===open));
      tab.setAttribute('aria-controls','pb-detail');
      list.append(tab);
    }
    if (!detail.hidden) {
      const {title:name,description:intro,steps} = open[lang];
      const keys = steps.map((_,i)=>open.id+':'+i);
      const progress = el('span','pb-progress');
      progress.setAttribute('role','status');
      function update() {
        const done = keys.filter(key=>checked.has(key)).length;
        progress.textContent = en ? done+' of '+steps.length+' checked' : '已勾选 '+done+' / '+steps.length;
      }
      update();
      detail.append(el('strong','',intro));
      steps.forEach((step,i)=>{
        const line = el('label');
        const input = el('input');
        input.type = 'checkbox';
        input.checked = checked.has(keys[i]);
        input.onchange = () => {
          if (input.checked) checked.add(keys[i]); else checked.delete(keys[i]);
          update();
        };
        line.append(input,el('span','',step));
        detail.append(line);
      });
      const actions = el('div','pb-actions');
      const copy = button(en?'Copy checklist':'复制清单','secondary',()=>{
        const lines = steps.map((step,i)=>'- ['+(checked.has(keys[i])?'x':' ')+'] '+step);
        copyText([name,...lines].join('\n'),en?'Checklist copied':'已复制清单和勾选进度');
      },'copy');
      const reset = button(en?'Reset':'重置','pb-reset',()=>{
        keys.forEach(key=>checked.delete(key));
        for (const input of detail.querySelectorAll('input')) input.checked = false;
        update();
      });
      const share = button(en?'Copy link':'复制链接','text-btn',()=>{
        copyText(location.origin+mount+'/#guide-'+open.id,en?'Guide link copied':'清单链接已复制');
      },'link');
      actions.append(copy,share,progress,reset);
      detail.append(actions,el('small','',en?'Checks last until you reload this page.':'勾选仅保留到本页刷新。'));
    }
    root.replaceChildren(header,list,detail);
    if (directId && open && open.id===directId) {
      root.querySelector('[aria-expanded=true].pb-item').focus({preventScroll:true});
      root.scrollIntoView({block:'start'});
    }
  };
}
