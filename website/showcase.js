"use strict";

(() => {
  const demo = document.querySelector("[data-ateam-demo]");
  if (!demo) return;

  const project = "官网发布";
  const channel = "发布协作";
  const request = "上线前更新 macOS 下载入口，再验收 390px 窄屏。两项结果都发回这个话题。";
  const agents = ["Claude Code", "Codex"];
  const scenes = { chat: "项目群聊", lead: "Lead 协作", board: "任务看板" };
  const columns = { todo: "待办", active: "进行中", review: "待复核", done: "已完成" };

  function initialTasks() {
    return [
      {
        id: "1-download", sourceId: 1, title: "更新 macOS 下载入口", owner: "Codex", status: "todo",
        detail: "核对公开安装包，更新下载链接。",
        result: "已核对公开安装包，新下载入口已生效。",
        file: "website/index.html",
        before: '<a href="./downloads/Ateam.dmg">下载</a>',
        after: '<a data-download>下载 macOS 版</a>',
      },
      {
        id: "1-mobile", sourceId: 1, title: "验收 390px 窄屏", owner: "Claude Code", status: "todo",
        detail: "检查导航、演示和下载按钮是否有横向溢出。",
        result: "390px 窄屏已验收，导航、看板和下载入口均可操作。",
        file: "website/styles.css",
        before: "grid-template-columns: repeat(4, 1fr);",
        after: "grid-template-columns: repeat(2, minmax(0, 1fr));",
      },
    ];
  }

  const state = {
    scene: "lead",
    sourceId: 1,
    messages: [{
      id: 1,
      text: request,
      lead: agents[0],
      summary: "我把下载入口和窄屏验收拆成两项任务。结果会回到这里。",
      tasks: initialTasks(),
      dispatched: false,
    }],
    draft: "",
    lead: "",
    editing: false,
    selected: null,
  };

  function currentThread() {
    return state.messages.find((item) => item.id === state.sourceId);
  }

  function dispatchedTasks() {
    return state.messages.filter((item) => item.dispatched).flatMap((item) => item.tasks);
  }

  function draftFromMessage(text, lead) {
    const id = state.messages.length + 1;
    const excerpt = [...text.replace(/\s+/g, " ")];
    const subject = excerpt.length > 26 ? excerpt.slice(0, 26).join("") + "…" : excerpt.join("");
    const teammate = agents.find((agent) => agent !== lead);
    return {
      id, text, lead,
      summary: "我会按原需求安排实现与复核，交付会回到这条消息。",
      tasks: [
        {
          id: id + "-implement", sourceId: id, title: "实现需求", owner: teammate, status: "todo",
          detail: "围绕「" + subject + "」完成实现，记录结果。",
          result: "「" + subject + "」的实现记录已提交，等待验收。",
        },
        {
          id: id + "-review", sourceId: id, title: "复核交付", owner: lead, status: "todo",
          detail: "按「" + subject + "」核对结果和边界。",
          result: "已提交「" + subject + "」的复核记录。",
        },
      ],
      dispatched: false,
    };
  }

  function escapeHtml(value) {
    const char = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
    return String(value).replace(/[&<>"']/g, (character) => char[character]);
  }

  function member(name, className) {
    const initial = name === "Claude Code" ? "✳" : name === "Codex" ? "⌘" : "林";
    return '<span class="demo-avatar ' + className + '" aria-hidden="true">' + initial + "</span>";
  }

  function tone(name) {
    return name === agents[0] ? "demo-avatar-clay" : "demo-avatar-violet";
  }

  const tabMarkup = Object.entries(scenes).map(([id, name]) =>
    '<button type="button" id="demo-tab-' + id + '" role="tab" data-demo-tab="' + id +
    '" aria-controls="demo-panel-' + id + '">' + name + "</button>"
  ).join("");

  demo.innerHTML = [
    '<div class="demo-tabs" role="tablist" aria-label="体验 Ateam 协作">' + tabMarkup + "</div>",
    '<div class="demo-window">',
    '<header class="demo-window-bar">',
    '<span class="demo-window-dots" aria-hidden="true"><i></i><i></i><i></i></span>',
    '<strong>Ateam</strong><span class="demo-window-label">演示工作区</span>',
    "</header>",
    '<div class="demo-shell">',
    '<aside class="demo-sidebar" aria-label="演示项目">',
    '<span class="demo-project-label">项目</span>',
    '<strong class="demo-project-name"><span aria-hidden="true">▱</span>' + project + "</strong>",
    '<button type="button" data-demo-action="chat"><span aria-hidden="true">#</span>' + channel + "</button>",
    '<button type="button" data-demo-action="board"><span aria-hidden="true">▤</span>任务看板</button>',
    '<span class="demo-project-label demo-team-label">Agent</span>',
    '<ul class="demo-members">' + agents.map((agent) => "<li>" + member(agent, tone(agent)) + agent + "</li>").join("") + "</ul>",
    "</aside>",
    ...Object.keys(scenes).map((id) =>
      '<div class="demo-panel" id="demo-panel-' + id + '" role="tabpanel" aria-labelledby="demo-tab-' + id + '"></div>'
    ),
    "</div></div>",
    '<p class="demo-announcement" role="status" aria-atomic="true"></p>',
  ].join("");

  const tabs = [...demo.querySelectorAll("[data-demo-tab]")];
  const panels = [...demo.querySelectorAll(".demo-panel")];
  const sidebar = demo.querySelector(".demo-sidebar");
  const announcement = demo.querySelector(".demo-announcement");

  function announce(message) {
    announcement.textContent = message;
  }

  function message(name, data, marker = "") {
    const css = name === "林宁" ? "demo-avatar-user" : tone(name);
    return [
      '<article class="demo-message">',
      member(name, css),
      '<div><header><strong>' + escapeHtml(name) + "</strong>" + marker + "</header>",
      "<p>" + escapeHtml(data) + "</p></div></article>",
    ].join("");
  }

  function options(values, selected) {
    return values.map((value) => '<option' + (value === selected ? " selected" : "") + ">" + value + "</option>").join("");
  }

  function composer() {
    const toggle = state.lead !== "";
    return [
      '<form class="demo-compose">',
      '<textarea name="message" rows="2" maxlength="240" aria-label="群聊消息" placeholder="输入消息…" required>',
      escapeHtml(state.draft),
      "</textarea>",
      '<div class="demo-compose-actions">',
      '<button class="demo-lead-trigger" type="button" data-demo-action="toggle-lead" aria-expanded="' + toggle + '">',
      '<span aria-hidden="true">✦</span> Lead</button>',
      toggle ? '<label class="demo-lead-picker"><span>本条 Lead</span><select name="lead">' + options(agents, state.lead) + "</select></label>" : "",
      '<button class="demo-primary" type="submit">发送</button>',
      "</div></form>",
    ].join("");
  }

  function threadMessages(source) {
    const results = source.tasks.filter((task) => task.status === "review" || task.status === "done").length;
    const open = state.scene === "lead" && state.sourceId === source.id;
    return [
      '<div class="demo-source" data-open="' + open + '">',
      message("林宁", source.text, '<span class="demo-message-lead">Lead · ' + source.lead + "</span>"),
      '<button class="demo-thread-entry" type="button" data-demo-action="thread" data-source="' + source.id + '">',
      '<span aria-hidden="true">↳</span> ' + (results + 1) + " 条话题回复</button></div>",
    ].join("");
  }

  function discussion() {
    return [
      '<section class="demo-discussion" aria-label="项目群聊">',
      '<div class="demo-panel-header"><div><span class="demo-breadcrumb">' + project + ' <span aria-hidden="true">›</span></span>',
      '<h3><span aria-hidden="true">#</span> ' + channel + "</h3></div></div>",
      '<div class="demo-message-list">',
      ...state.messages.map((item) => item.lead ? threadMessages(item) : message("林宁", item.text)),
      "</div>",
      composer(),
      "</section>",
    ].join("");
  }

  function taskDraft(task) {
    if (state.editing) {
      return [
        '<div class="demo-draft-row demo-draft-edit">',
        '<label>任务<input type="text" name="title-' + task.id + '" value="' + escapeHtml(task.title) +
          '" required maxlength="40" aria-label="编辑任务标题"></label>',
        '<label>指派给<select name="owner-' + task.id + '">' + options(agents, task.owner) + "</select></label>",
        "</div>",
      ].join("");
    }
    return [
      '<div class="demo-draft-row"><div><strong>' + escapeHtml(task.title) + "</strong>",
      "<p>" + escapeHtml(task.detail) + "</p></div>",
      '<span class="demo-draft-owner">' + member(task.owner, tone(task.owner)) + task.owner + "</span></div>",
    ].join("");
  }

  function collaborationTrack(source, count) {
    const nodes = [
      { label: "来源", mark: "↳", action: "jump", focus: "source", reached: true },
      { label: "Lead", name: "定位 Lead 回复", mark: "✦", action: "jump", focus: "lead", reached: true },
      { label: "任务 " + source.tasks.length, mark: "▤", action: "flow-tasks", reached: source.dispatched },
      { label: "交付 " + count, mark: "↲", action: "jump", focus: "delivery", reached: count > 0 },
    ];
    return '<ol class="demo-flow" aria-label="Lead 协作轨迹">' + nodes.map((node) =>
      '<li data-reached="' + node.reached + '"><button type="button" data-demo-action="' + node.action + '"' +
      (node.name ? ' aria-label="' + node.name + '"' : "") +
      (node.focus ? ' data-focus="' + node.focus + '"' : "") +
      (node.focus === "delivery" && !node.reached ? " disabled" : "") +
      '><span aria-hidden="true">' + node.mark + "</span>" + node.label + "</button></li>"
    ).join("") + "</ol>";
  }

  function thread() {
    const source = currentThread();
    const deliveries = source.tasks.filter((task) => task.status === "review" || task.status === "done");
    const label = source.dispatched ? "已派工" : "待确认";
    return [
      '<aside class="demo-thread" aria-label="原话题">',
      '<div class="demo-panel-header"><div><span class="demo-breadcrumb">' + channel + '</span>',
      '<h3 tabindex="-1" data-demo-focus="thread">原话题</h3></div>',
      "</div>",
      '<div class="demo-thread-content">',
      collaborationTrack(source, deliveries.length),
      '<blockquote class="demo-thread-source" tabindex="-1" data-demo-focus="source">' + escapeHtml(source.text) + "</blockquote>",
      '<div tabindex="-1" data-demo-focus="lead">' + message(source.lead, source.summary) + "</div>",
      '<form class="demo-proposal">',
      '<header><strong tabindex="-1" data-demo-focus="proposal">' +
        (source.dispatched ? "派工记录" : "任务草案") + '</strong><span class="demo-status-tag" data-status="' +
        (source.dispatched ? "done" : "review") + '">' + label + "</span></header>",
      ...source.tasks.map(taskDraft),
      '<div class="demo-proposal-actions">',
      source.dispatched
        ? '<button type="button" class="demo-primary" data-demo-action="board">查看任务看板 <span aria-hidden="true">→</span></button>'
        : '<button type="button" class="demo-secondary" data-demo-action="edit">' + (state.editing ? "取消编辑" : "编辑分工") +
          '</button><button type="submit" class="demo-primary">确认派工 <span aria-hidden="true">↗</span></button>',
      "</div></form>",
      ...deliveries.map((task, index) =>
        '<div class="demo-delivery" tabindex="-1"' + (index === 0 ? ' data-demo-focus="delivery"' : "") + ">" +
        message(task.owner, task.result, '<span class="demo-delivery-tag">交付</span>') +
        '<button type="button" data-demo-action="task" data-task="' + task.id + '" class="demo-source-link">' +
          escapeHtml(task.title) + ' <span aria-hidden="true">↗</span></button></div>'
      ),
      "</div></aside>",
    ].join("");
  }

  function card(task) {
    const selected = state.selected === task.id;
    return [
      '<button type="button" class="demo-task-card" data-demo-action="task" data-task="' + task.id +
        '" aria-pressed="' + selected + '" aria-label="' + escapeHtml([task.title, task.owner, columns[task.status]].join("，")) + '">',
      "<strong>" + escapeHtml(task.title) + "</strong>",
      '<span>' + member(task.owner, tone(task.owner)) + task.owner + "</span></button>",
    ].join("");
  }

  function taskDetails(task) {
    const nextAction = { todo: "开始任务", active: "提交交付", review: "通过验收" }[task.status];
    const delivered = task.status === "review" || task.status === "done";
    return [
      '<div class="demo-task-detail"><div>',
      '<h4 tabindex="-1" data-demo-focus="task">' + escapeHtml(task.title) + "</h4>",
      "<p>" + escapeHtml(delivered ? task.result : task.detail) + "</p>",
      delivered && task.file
        ? '<details class="demo-file"><summary><code>' + task.file + '</code></summary>' +
          '<pre aria-label="文件改动"><span data-line="removed">− ' + escapeHtml(task.before) +
          '</span><span data-line="added">+ ' + escapeHtml(task.after) + "</span></pre></details>"
        : "",
      '</div><div class="demo-task-detail-actions">',
      '<button type="button" class="demo-secondary" data-demo-action="thread" data-source="' + task.sourceId +
        '">回原话题 <span aria-hidden="true">↗</span></button>',
      nextAction ? '<button type="button" class="demo-primary" data-demo-action="advance" data-task="' +
        task.id + '">' + nextAction + "</button>" : "",
      "</div></div>",
    ].join("");
  }

  function board() {
    const allTasks = dispatchedTasks();
    const selected = allTasks.find((task) => task.id === state.selected);
    return [
      '<section class="demo-board" aria-label="任务看板">',
      '<div class="demo-panel-header"><div><span class="demo-breadcrumb">' + project + "</span>",
      '<h3 tabindex="-1" data-demo-focus="board">任务看板</h3></div></div>',
      allTasks.length
        ? '<div class="demo-columns">' + Object.entries(columns).map(([status, label]) => {
          const tasks = allTasks.filter((task) => task.status === status);
          return '<section class="demo-column"><h4><span class="demo-task-dot" data-status="' + status +
            '" aria-hidden="true"></span>' + label + ' <span class="demo-count">' + tasks.length + "</span></h4>" +
            tasks.map(card).join("") + "</section>";
        }).join("") + "</div>"
        : '<div class="demo-board-empty"><p>确认分工后，任务会进入看板。</p><button type="button" class="demo-primary" data-demo-action="lead">审阅分工</button></div>',
      selected ? taskDetails(selected) : "",
      "</section>",
    ].join("");
  }

  function render({ focus, effect } = {}) {
    for (const tab of tabs) {
      const active = tab.dataset.demoTab === state.scene;
      tab.setAttribute("aria-selected", String(active));
      tab.tabIndex = active ? 0 : -1;
    }
    for (const panel of panels) {
      panel.hidden = panel.id !== "demo-panel-" + state.scene;
      if (panel.hidden) {
        panel.innerHTML = "";
        continue;
      }
      panel.dataset.effect = effect || "";
      panel.innerHTML = state.scene === "board"
        ? board()
        : '<div class="demo-conversation" data-layout="' + state.scene + '">' + discussion() +
          (state.scene === "lead" ? thread() : "") + "</div>";
    }
    sidebar.querySelector('[data-demo-action="chat"]').setAttribute("aria-current", state.scene === "chat" ? "page" : "false");
    sidebar.querySelector('[data-demo-action="board"]').setAttribute("aria-current", state.scene === "board" ? "page" : "false");
    if (focus) demo.querySelector(focus)?.focus();
  }

  function select(scene, focus, effect) {
    state.scene = scene;
    if (scene !== "lead") state.editing = false;
    render({ focus, effect });
  }

  function storeGroupMessage(form) {
    const text = state.draft.trim();
    if (!text) {
      form.elements.message.focus();
      return;
    }
    const lead = state.lead;
    state.draft = "";
    state.lead = "";
    if (lead) {
      const source = draftFromMessage(text, lead);
      state.messages.push(source);
      state.sourceId = source.id;
      state.editing = false;
      select("lead", '[data-demo-focus="thread"]', "thread");
      announce("已发送。本条消息由 " + lead + " 拆分，等待确认分工。");
    } else {
      state.messages.push({ text });
      select("chat", '[name="message"]');
      announce("已发送到项目群聊。");
    }
  }

  function dispatch(form) {
    const source = currentThread();
    if (source.dispatched) return;
    if (state.editing) {
      const values = new FormData(form);
      const titles = source.tasks.map((task) => String(values.get("title-" + task.id)).trim());
      const empty = titles.findIndex((title) => title === "");
      if (empty !== -1) {
        form.elements.namedItem("title-" + source.tasks[empty].id).focus();
        return;
      }
      for (const [index, task] of source.tasks.entries()) {
        task.title = titles[index];
        task.owner = values.get("owner-" + task.id);
      }
    }
    source.dispatched = true;
    state.selected = source.tasks[0].id;
    select("board", '[data-demo-focus="board"]', "dispatch");
    announce("已派发 " + source.tasks.length + " 项任务。");
  }

  demo.addEventListener("input", (event) => {
    if (event.target.name === "message") state.draft = event.target.value;
    if (event.target.name === "lead") state.lead = event.target.value;
  });

  demo.addEventListener("submit", (event) => {
    event.preventDefault();
    if (event.target.matches(".demo-compose")) storeGroupMessage(event.target);
    if (event.target.matches(".demo-proposal")) dispatch(event.target);
  });

  demo.addEventListener("click", (event) => {
    const tab = event.target.closest("[data-demo-tab]");
    if (tab) {
      select(tab.dataset.demoTab);
      return;
    }
    const button = event.target.closest("[data-demo-action]");
    if (!button) return;
    const { demoAction: action, task: taskId } = button.dataset;

    switch (action) {
      case "chat":
        select("chat", '[name="message"]');
        break;
      case "lead":
      case "thread":
        if (button.dataset.source) state.sourceId = Number(button.dataset.source);
        state.editing = false;
        select("lead", '[data-demo-focus="thread"]', "thread");
        break;
      case "board":
        select("board", '[data-demo-focus="board"]');
        break;
      case "toggle-lead":
        state.lead = state.lead ? "" : agents[0];
        render({ focus: state.lead ? '[name="lead"]' : '[data-demo-action="toggle-lead"]' });
        break;
      case "edit":
        state.editing = !state.editing;
        render({ focus: state.editing ? '[name^="title-"]' : '[data-demo-action="edit"]' });
        break;
      case "task":
        state.selected = taskId;
        select("board", '[data-demo-focus="task"]');
        break;
      case "jump":
        demo.querySelector('[data-demo-focus="' + button.dataset.focus + '"]')?.focus();
        break;
      case "flow-tasks": {
        const source = currentThread();
        if (source.dispatched) {
          state.selected = source.tasks[0].id;
          select("board", '[data-demo-focus="task"]');
        } else {
          demo.querySelector('[data-demo-focus="proposal"]')?.focus();
        }
        break;
      }
      case "advance": {
        const task = dispatchedTasks().find((item) => item.id === taskId);
        const next = { todo: "active", active: "review", review: "done" }[task?.status];
        if (!next) return;
        task.status = next;
        render({ focus: '[data-demo-focus="task"]', effect: next });
        announce(task.title + "已移到" + columns[task.status] + (next === "review" ? "，交付已发回原话题。" : "。"));
        break;
      }
    }
  });

  for (const [index, tab] of tabs.entries()) {
    tab.addEventListener("keydown", (event) => {
      const target = {
        ArrowLeft: tabs.at(index - 1),
        ArrowRight: tabs[(index + 1) % tabs.length],
        Home: tabs[0],
        End: tabs.at(-1),
      }[event.key];
      if (!target) return;
      event.preventDefault();
      select(target.dataset.demoTab);
      target.focus();
    });
  }

  render();

  if ("IntersectionObserver" in window) {
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      demo.setAttribute("data-flow-in-view", "");
      observer.disconnect();
    }, { threshold: 0.35 });
    observer.observe(demo);
  }
})();
