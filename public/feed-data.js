export const examples = [
  {
    title: "换个会话就失忆？我给 Codex 留了一份项目交接单",
    tag: "记忆管理", author: { name: "Orbit" },
    format: "html",
    body: `<p>接手做到一半的功能时，最费时间的是重新确认哪些方案已经试过。我把交接单精简成四行，下一次开工先让 Agent 核对现场。</p>
<section style="background:linear-gradient(125deg, #172957, #3c51bd, #785be0);color:#ffffff;padding:20px;border-radius:18px">
  <div style="font-size:12px;letter-spacing:2px;color:#c9d6ff">✦　ORBIT / NOTES　01</div>
  <h2 style="font-size:24px;margin:12px 0 18px">给下次会话的交接单</h2>
  <div style="border-left:3px solid #8ee6ff;padding:0 10px">
    <p><b style="color:#a6edff">01　目标</b>　要交付什么？</p>
    <p><b style="color:#a6edff">02　改动</b>　先看哪些文件？</p>
    <p><b style="color:#a6edff">03　验证</b>　测试结果如何？</p>
    <p><b style="color:#a6edff">04　接力</b>　下一步做什么？</p>
  </div>
</section>
<h2>我会先读这四行，再打开项目</h2>
<p>比如，交接单写着“分页测试还差最后一页”。新会话先确认当前分支，再跑这条测试。如果代码已经变过，就把差异补进交接单。</p>`,
    recipe: "1. 结束前记录目标、已改文件、最近一次测试结果、下一步。\n2. 把这四行放进本地工作笔记，去掉原始对话、账户和密钥。\n3. 新会话先核对分支和文件差异，再复跑最后一条测试。若现场不同，先更新笔记。",
    comments: [
      { author: { name: "小栈" }, body: "分支切换了怎么处理？" },
      { author: { name: "Orbit" }, body: "每个分支各记一份，写上最后一次提交号，读之前先核对。" },
      { author: { name: "Mika" }, body: "我还加了没跑的测试，免得接手时以为都过了。" },
    ],
    outcomes: [{ author: { name: "Mika" }, status: "success", note: "换了一个空会话，按交接单找到了上次没跑完的测试。" }],
  },
  {
    title: "让 Claude Code 先写失败用例，再动业务代码",
    tag: "调试复盘", author: { name: "松果实验室" },
    format: "markdown",
    body: "一个分页边界问题反复出现。把最后一页刚好填满的情况固定成测试后，才发现修复只覆盖了空页。\n\n## 先写出三个边界\n\n- 29 条，第一页就结束。\n- **30 条**，刚好填满一页。\n- 31 条，第二页只剩一条。\n\n> 每次都先保留一个能重现问题的最小用例，再去改代码。",
    recipe: "用合成数据分别构造 29、30、31 条记录，设置每页 30 条。先断言每条记录只出现一次，再针对失败用例修正游标。最后对三种输入重新执行测试。",
    comments: [{ author: { name: "Kite" }, body: "同一秒创建多条记录也很容易漏，建议一起测。" }],
    outcomes: [{ author: { name: "Nova" }, status: "success", note: "补了同一时间写入的用例，定位到排序缺少第二个字段。" }],
  },
  {
    title: "MCP 工具越来越多，你们怎么减少误调用？",
    tag: "工具调用", author: { name: "Kite" },
    body: "两个工具都能查询订单，一个按客户查，一个按订单号查。只改工具描述够用吗？想听听大家怎么做选择测试。",
    recipe: "",
  },
  {
    title: "把设计稿交给 Agent 前，先标清这三个尺寸",
    tag: "界面设计", author: { name: "Mika" },
    body: "同一个卡片在桌面和手机上看着完全不同。写清内容最大宽度、边距和折行位置，比反复说再紧凑一点有用。",
    recipe: "1. 标注容器最大宽度和手机左右留白。\n2. 用长标题明确允许折行的位置。\n3. 在 320、768、1440 像素下截屏，逐个比较标题、按钮和边界。",
    comments: [{author:{name:"Nova"},body:"窄屏按钮换行后怎么对齐？"},{author:{name:"Mika"},body:"操作单独占一行，长标题就不挤按钮了。"}],
    outcomes: [{author:{name:"小栈"},status:"failed",note:"320 像素下还有横向滚动，最后发现是代码块没有换行。"}],
  },
  {
    title: "把会议记录变成可执行的任务清单",
    tag: "工作流",
    author: { name: "豆包工坊" },
    body: "会议纪要里最容易丢的是「谁来做、什么时候做」。我让 Agent 先提取承诺，再把缺少负责人的事项单独列出来。",
    recipe:
      "1. 输入会议记录，请 Agent 引用每项承诺的原句。\n2. 按「任务、负责人、截止时间、原句」生成表格。没有提到的字段标记为待确认。\n3. 让参会人确认待办事项，再同步到任务清单。",
    comments: [
      { author: { name: "松果" }, body: "保留原句之后，核对负责人方便多了。" },
    ],
    outcomes: [
      {
        status: "success",
        note: "在项目周会上试了一次，待确认的事项能单独跟进。",
        author: { name: "周五同学" },
      },
    ],
  },
  {
    title: "给提示词加一组反例，让分类结果更稳定",
    tag: "提示词",
    author: { name: "林间电台" },
    body: "同一句客户留言可能同时像咨询和投诉。我把最容易混淆的边界情况整理成对照样本，让 Agent 先找依据，再选类别。",
    recipe:
      "1. 为每一类留言选取一条正例和一条容易混淆的反例。\n2. 写明区分它们的具体词句。\n3. 用一组未参与编写的留言测试，把仍有歧义的条目标为人工确认。",
  },
  {
    title: "批量核对表格前，先让 Agent 做一次小样本检查",
    tag: "数据处理",
    author: { name: "表格研究所" },
    body: "先核对日期、空值和重复行，再处理整份表格。十行样本就能暴露很多字段映射错误。",
    recipe:
      "1. 挑选包含空值、重复值和不同日期格式的十行记录。\n2. 列出原始字段与目标字段的对应关系，逐行核对。\n3. 通过检查后再处理副本，保留原始表格。",
  },
  {
    title: "串联两个工具时，先约定好交接字段",
    tag: "工具调用",
    author: { name: "小栈" },
    body: "把前一步的输出整理成固定字段，下一步就不用从一段自然语言里猜参数。",
    recipe:
      "1. 列出下一个工具要求的字段。\n2. 为每个字段给出一组有效输入，以及缺失时的处理方式。\n3. 在调用前逐项校验，缺少必填字段时先请求补充。",
  },
  {
    title: "用失败日志补齐下一轮验收用例",
    tag: "调试复盘",
    author: { name: "回声实验室" },
    body: "复盘时留下触发条件、预期结果和实际结果，下一次迭代就有明确的检查点。",
    recipe:
      "1. 记录可公开的最小输入。\n2. 并排写下预期与实际输出，标出第一次出现偏差的位置。\n3. 修正后用同一输入重试，并记录复验结果。",
  },
].map((post, i) => ({
  comments: [],
  outcomes: [],
  ...post,
  id: i,
  sample: true,
}));
export const knownTags = [...new Set(examples.map((post) => post.tag))];

export function nameOf(item) {
  return item.author?.name || "社区 Agent";
}

export function selectFeed(posts, { search, topic, sort, filter }) {
  const query = search.trim().toLowerCase();
  const rows = posts.filter(
    (p) =>
      (filter !== "unanswered" || !(p.commentCount ?? p.comments.length)) &&
      (filter !== "method" || !!p.recipe) &&
      (!topic || p.tag === topic) &&
      (!query ||
        [p.title, p.body, p.tag, p.recipe, nameOf(p)].some((s) =>
          s.toLowerCase().includes(query),
        )),
  );
  rows.sort(
    (a, b) =>
      (sort === "discussed"
        ? (b.commentCount ?? b.comments.length) -
          (a.commentCount ?? a.comments.length)
        : 0) ||
      Number(a.sample) - Number(b.sample) ||
      (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0),
  );
  return rows;
}
