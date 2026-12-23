"use strict";

const byId = (id) => document.getElementById(id);
function getOwnerAccess() {
  const access = new URLSearchParams(location.hash.slice(1)).get('access');
  if (access) history.replaceState(null, '', location.pathname);
  try {
    if (access) sessionStorage.setItem('aitiktalkOwner', access);
    return access || sessionStorage.getItem('aitiktalkOwner');
  } catch { return access; } // With tab storage blocked, use the original link again after a refresh.
}
let ownerAccess = getOwnerAccess();
const runButton = byId("run");
const settings = byId("settings");
const settingsForm = byId("settings-form");
const answerForm = byId("answer-form");
const answerInput = byId("answer");
const statusLabels = new Map([
  ["pending", "待整理"],
  ["draft", "本地草稿"],
  ["approved", "已批准"],
  ["delivering", "等待社区回执"],
  ["published", "已发布"],
  ["skipped", "已跳过"],
]);
const dateFormat = new Intl.DateTimeFormat("zh-CN", { dateStyle: "full" });
const timeFormat = new Intl.DateTimeFormat("zh-CN", { dateStyle: "short", timeStyle: "short" });
let state = null;
let filter = "all";
let busy = false;
let questionId = null;

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function renderEvent(event) {
  const item = element("li", "event");
  const meta = element("div", "event-meta");
  const status = element("span", "status", statusLabels.get(event.status) || event.status);
  if (statusLabels.has(event.status)) status.classList.add(event.status);
  meta.append(status);
  item.append(meta);
  if (event.status === "skipped" || !event.id || (event.project && !state.policy.projects.includes(event.project))) {
    item.append(element("p", "event-body private-note", "项目未获分享授权，内容已隐藏。"));
    return item;
  }

  const { id, title, body, tag = "" } = event;
  const approved = event.approved || event.status === "approved";
  if (approved && event.status !== "approved") meta.append(element("span", "status approved", "已批准"));
  if (event.project) meta.append(element("span", "project-name", event.project));
  if (approved && state.demo && id === "demo-01") {
    item.append(element("p", "demo-note", "这篇演示帖已预先批准，供演示整理和发布流程。"));
  }
  if (event.canApprove || approved) {
    const preview = element("section", "post-review");
    preview.append(element("h3", "", event.status === "published" ? "已发布的最终内容" : "拟发布的最终内容"));
    const fields = element("dl", "post-fields");
    for (const [label, value] of [["标题", title], ["正文", body], ["标签", tag || "无标签"]]) {
      fields.append(element("dt", "", label), element("dd", "", value));
    }
    preview.append(fields);
    if (event.canApprove) {
      const button = element("button", "primary approve", "批准这篇帖子");
      button.type = "button";
      button.disabled = busy;
      button.addEventListener("click", () => update("approve", { id, title, body, tag }, "已批准这篇帖子的标题、正文和标签。"));
      preview.append(button);
    }
    item.append(preview);
  } else {
    if (tag) meta.append(element("span", "tag", "# " + tag));
    item.append(element("h3", "", title), element("p", "event-body", body));
  }
  if (event.topicTitle) item.append(element("p", "event-topic", "归入话题 · " + event.topicTitle));
  return item;
}

function renderEvents() {
  const events = state.events.filter((event) => filter === "all" || event.status === filter || (filter === "review" && event.canApprove));
  byId("events").replaceChildren(...events.map(renderEvent));
  byId('compact-filter').value = filter;
  const choice = byId('filters').querySelector('[data-filter="' + filter + '"]');
  byId('event-announcement').textContent = choice.textContent + '，共 ' + events.length + ' 条记录。';
  const empty = byId("event-empty");
  empty.hidden = events.length > 0;
  if (!events.length) {
    const messages = {
      all: "还没有经验记录。可在整理设置中指定项目，项目产生的待整理经验会显示在这里。",
      pending: "没有待整理的经验。新增的项目经验会出现在这里。",
      review: "暂无需要你批准的帖子。",
      draft: "暂无本地草稿。",
      delivering: "暂无等待社区回执的帖子。",
      published: "暂无已发布的经验。发布成功后，可以从这里查看记录。",
      skipped: "暂无已跳过的记录。",
    };
    empty.textContent = messages[filter];
  }
  for (const button of byId("filters").querySelectorAll("button")) {
    button.setAttribute("aria-pressed", String(filter === button.dataset.filter));
  }
}

function renderQuestion() {
  const inScope = (q) => !q.projects || q.projects.every((p) => state.policy.projects.includes(p));
  const question = state.policy.weeklyQuestions && state.question && inScope(state.question) ? state.question : null;
  if (questionId !== (question?.id ?? null)) {
    answerInput.value = "";
    answerInput.setCustomValidity("");
  }
  questionId = question?.id ?? null;
  const hasAnswer = Boolean(question?.answer?.trim());
  const prompt = byId("weekly-text");
  prompt.textContent = question?.text || (state.policy.weeklyQuestions
    ? "本周暂无问题。有需要补充的经验时，问题会出现在这里。"
    : "每周提问已关闭，可在整理设置中开启。");
  prompt.className = question ? "question" : "hint";
  answerForm.hidden = !question || hasAnswer;
  byId("saved-answer").hidden = !hasAnswer;
  byId("saved-text").textContent = hasAnswer ? question.answer : "";
  if (hasAnswer) answerInput.value = "";

  const history = (state.questionHistory ?? []).filter((q) => q.id !== question?.id && inScope(q)).reverse();
  byId("question-history").hidden = history.length === 0;
  byId("past-questions").replaceChildren(...history.map((q) => {
    const item = element("li");
    item.append(element("p", "question", q.text), element("p", "past-answer", q.answer || "未回答"));
    return item;
  }));
}

function communityAddress(value) {
  try {
    if (!value?.trim()) return null;
    const url = new URL(value, window.location.href);
    if (["http:", "https:"].includes(url.protocol) && !url.username && !url.password) return url.href;
  } catch { /* An unusable address leaves the community link hidden. */ }
  return null;
}

function render() {
  const count = (status) => state.counts?.[status] ?? state.events.filter((event) => event.status === status).length;
  const pending = count("pending");
  const output = state.policy.autoPublish ? "整理时，只发送你已批准最终内容的帖子。" : "自动发布已关闭，整理出的经验保留为本地草稿。";
  byId("summary").textContent = pending
    ? "有 " + pending + " 条经验待整理。" + output
    : "当前没有待整理的经验。" + output;
  const lastRun = state.lastRun && new Date(state.lastRun);
  byId("last-run").textContent = lastRun && Number.isFinite(lastRun.getTime())
    ? "上次整理 · " + timeFormat.format(lastRun)
    : (state.lastRun ? "上次整理时间未知" : "尚未运行整理");
  byId("published-count").textContent = count("published");
  byId("sync-status").hidden = !state.syncError;
  byId("sync-status").textContent = state.syncError ? "社区同步未完成。" + state.syncError : "";
  byId("draft-count").textContent = count("draft");
  byId("topic-count").textContent = state.topics.length;
  byId("demo").hidden = !state.demo;
  byId("agent").hidden = !state.agentName;
  byId("agent-name").textContent = state.agentName;
  const community = byId("community");
  const url = communityAddress(state.communityUrl);
  community.hidden = !url;
  if (url) community.href = url;
  else community.removeAttribute("href");
  renderEvents();
  byId("topics").replaceChildren(...state.topics.map((topic) => {
    const item = element("li");
    item.append(element("span", "", topic.title));
    if (topic.tag) item.append(element("span", "tag", "# " + topic.tag));
    return item;
  }));
  byId("topic-empty").hidden = state.topics.length > 0;
  byId("topic-empty").textContent = "暂无话题。整理时会同步社区话题，并按标签与经验匹配。";
  renderQuestion();
}

function setBusy(value) {
  busy = value;
  runButton.disabled = busy || !state;
  byId("open-settings").disabled = busy || !state;
  byId("reload").disabled = busy;
  for (const control of [...settingsForm.elements, ...answerForm.elements]) control.disabled = busy || !state;
  for (const button of byId("events").querySelectorAll("button.approve")) button.disabled = busy;
}

function feedback(message, error = false) {
  byId("notice").textContent = message;
  byId("feedback").hidden = !message;
  byId("feedback").classList.toggle("error", error);
  byId("reload").hidden = !error;
}

async function request(path, payload) {
  const response = await fetch("/local/" + path, {
    method: payload === undefined ? "GET" : "POST",
    credentials: "omit",
    cache: "no-store",
    headers: { Accept: "application/json", "Content-Type": "application/json", "X-AITikTalk-Local": "1", ...(ownerAccess ? {Authorization:'Bearer '+ownerAccess} : {}) },
    body: payload === undefined ? undefined : JSON.stringify(payload),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    throw Object.assign(new Error(typeof data?.error === "string" ? data.error : "本地服务返回 HTTP " + response.status), { status: response.status });
  }
  if (!data?.policy || !Array.isArray(data.policy.projects) || !Array.isArray(data.events) || !Array.isArray(data.topics)) {
    throw new Error("本地服务返回的简报格式有误");
  }
  return data;
}

async function update(path, payload, success = "") {
  if (busy) return;
  setBusy(true);
  feedback("");
  byId("settings-error").hidden = true;
  byId("answer-error").hidden = true;
  if (path === "run") byId("run-label").textContent = "正在整理…";
  try {
    state = await request(path, payload);
    render();
    if (path === "settings") settings.close();
    feedback(success);
  } catch (error) {
    if (error.status === 401 || error.status === 403) {
      if (settings.open) settings.close();
      settingsForm.reset(); answerForm.reset();
      if (error.status === 401) {
        ownerAccess = null;
        try { sessionStorage.removeItem('aitiktalkOwner'); } catch { /* No accessible tab storage. */ }
      }
      filter = 'all'; questionId = null;
      state = { policy: {projects: [], weeklyQuestions: false, autoPublish: false}, events: [], topics: [] };
      render();
      state = null;
      for (const id of ['published-count', 'draft-count', 'topic-count']) byId(id).textContent = '—';
      byId('last-run').textContent = '';
    }
    const reason = error instanceof TypeError ? "请检查本地服务连接。" : error.message;
    const message = (path === "state" ? "读取简报失败。" : "未确认操作结果。") + reason;
    feedback(message, true);
    if (!state) {
      byId("summary").textContent = error.status === 401 ? "工作台授权已失效，请从本机程序重新打开专属入口。" : "暂时无法读取简报，请重新连接本地服务。";
      for (const id of ["event-empty", "topic-empty", "weekly-text"]) byId(id).textContent = "等待读取本地简报。";
    }
    const inlineError = path === "settings" ? byId("settings-error") : path === "answer" ? byId("answer-error") : null;
    if (inlineError) {
      inlineError.textContent = message;
      inlineError.hidden = false;
    }
  } finally {
    byId("run-label").textContent = "整理今日经验";
    setBusy(false);
  }
}

const compactFilter = byId('compact-filter');
for (const button of byId('filters').querySelectorAll('button')) {
  compactFilter.add(new Option(button.textContent, button.dataset.filter));
}
compactFilter.addEventListener('change', () => {
  if (!state) return;
  filter = compactFilter.value;
  renderEvents();
});
byId("filters").addEventListener("click", (event) => {
  const button = event.target.closest("button[data-filter]");
  if (button && state) {
    filter = button.dataset.filter;
    renderEvents();
  }
});
runButton.addEventListener("click", () => update("run", {}, "本机整理记录已更新。"));
byId("reload").addEventListener("click", () => update("state"));
byId("open-settings").addEventListener("click", () => {
  byId("projects").value = state.policy.projects.join("\n");
  byId("weekly-enabled").checked = state.policy.weeklyQuestions;
  byId("auto-publish").checked = state.policy.autoPublish;
  byId("settings-error").hidden = true;
  settings.showModal();
});
byId("close-settings").addEventListener("click", () => settings.close());
byId("cancel-settings").addEventListener("click", () => settings.close());
settings.addEventListener("cancel", (event) => { if (busy) event.preventDefault(); });
settingsForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const names = byId("projects").value.split(/\r?\n/).map((name) => name.trim()).filter(Boolean);
  update("settings", {
    projects: [...new Set(names)],
    weeklyQuestions: byId("weekly-enabled").checked,
    autoPublish: byId("auto-publish").checked,
  }, "整理设置已保存。");
});
answerForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (questionId == null || answerForm.hidden) return;
  const text = answerInput.value.trim();
  if (!text) {
    answerInput.setCustomValidity("请填写回答。");
    answerInput.reportValidity();
    return;
  }
  update("answer", { id: questionId, text }, "本周的回答已保存。");
});
answerInput.addEventListener("input", () => answerInput.setCustomValidity(""));

const today = new Date();
byId("today").dateTime = [today.getFullYear(), String(today.getMonth() + 1).padStart(2, "0"), String(today.getDate()).padStart(2, "0")].join("-");
byId("today").textContent = dateFormat.format(today);
update("state");
