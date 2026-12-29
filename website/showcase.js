'use strict';

// Web and MP4 share one edit. Each detail encloses a complete piece of the UI
// in the original window's logical pixels (both capture sizes were recorded at 2x).
(() => {
  const chapters = [];
  const shots = [];
  let duration = 0;
  function chapter(title, description) {
    chapters.push({ title, description, start: duration });
  }
  // left, top, right, bottom. Reusing the same view keeps the camera steady
  // across changes to the same form, browser or report.
  const graph = [740, 82, 1280, 743];
  const member = [400, 58, 1124, 628];
  const project = [472, 53, 967, 623];
  const tools = [921, 36, 1440, 334];
  const composer = [357, 421, 1166, 800];
  const control = [741, 80, 1280, 179];
  const browser = [control, [741, 477, 1280, 800]];
  const filtered = [control, [741, 477, 1280, 669]];
  const stages = [566, 333, 1423, 766];
  const reports = [565, 337, 1425, 930];
  const profile = [322, 54, 1205, 422];
  const link = [449, 121, 831, 310];
  function shot(name, seconds, text, view, click) {
    shots.push({ name, seconds, text, view, click, at: duration, chapter: chapters.length - 1 });
    duration = Math.round((duration + seconds) * 10) / 10;
  }

  chapter('新版速览', '从发货承诺到复测，看看任务如何交接');
  shot('all', 2.9, '把发货时限从 48 小时改到 24 小时。应该从什么时候算？', [250, 277, 726, 525]);
  shot('all', 3.3, '鹿遥核对文案，青岚列出边界，林舟汇总成检查表。', [746, 204, 1274, 603]);
  shot('summary', 3.1, '从付款成功开始算。刚满 24 小时还没发货，就算超时。', [748, 360, 1274, 630]);
  shot(
    'newtask',
    4.1,
    '只想先试一版？在「新任务」附上规则，结束临时会话就会清空。',
    [422, 332, 1103, 630],
  );
  shot(
    'handoff',
    4.1,
    '要跟进结果，就建项目任务。林舟先改文案，鹿遥等他交付再复核。',
    [318, 470, 960, 778],
  );
  shot(
    'automation',
    3.6,
    '每次提交都要复测？选择「提交验收时」，指定谁提交、谁复测。',
    [306, 291, 1213, 512],
  );
  shot('automation', 3.4, '检查配置只做核对。启用后等林舟提交，再通知鹿遥。', [306, 675, 923, 862]);
  shot(
    'materials',
    4.2,
    '在另一段对话里打开「本轮摘要」。这次有 5 条工具结果，全部成功。',
    [825, 184, 1136, 583],
  );

  chapter('组建团队', '把已登录的 CLI 变成项目成员');
  shot('roster', 3.7, '打开「Agent」，点击「新建 Agent」。', [316, 32, 1208, 533], [1154, 80]);
  shot(
    'claude',
    5,
    '鹿遥用 Claude Code。选「跨对话共享」，在不同对话里接着聊。',
    member,
    [850, 514],
  );
  shot('trae', 4.8, '青岚用 TRAE CLI。选「各对话独立」，不同群各有模型会话。', member, [940, 510]);
  shot('codex', 4.1, '林舟用 Codex CLI。先在执行电脑上登录对应的 CLI。', member, [1080, 587]);
  shot('join', 3.8, '已有项目，可以从成员的「资料」里加入。', [417, 121, 863, 249], [820, 206]);
  shot('create', 5.2, '新建项目时，选择本机的 store 仓库。需要改文件时再勾选读写权限。', project);
  shot('create', 3.9, '这次选林舟和南星，创建「订单履约」项目。', project, [929, 594]);
  shot(
    'files',
    4,
    '右侧文件栏直接打开 store，可以看到 README.md 和 currency.txt。',
    tools,
    [1049, 101],
  );
  shot('terminal', 4.2, '终端沿用同一目录。main 分支的起点是 fe5c204。', tools);

  chapter('私聊与群聊', '先问清需求，再请队友核对');
  shot(
    'draft',
    4.2,
    '先私聊林舟，问清发货承诺从 48 小时改成 24 小时要验什么。',
    [355, 557, 1165, 800],
    [1126, 770],
  );
  shot('dm', 5.4, '林舟建议同时检查页面承诺和系统的超时判定。', [358, 351, 1165, 662]);
  shot('meet', 3.8, '回到「发货时效评审」群，输入 @，选择鹿遥。', composer, [506, 541]);
  shot(
    'at',
    3.5,
    '把买家看到的那句话交给使用 Claude Code 的鹿遥。',
    [357, 666, 1166, 800],
    [1128, 770],
  );
  shot(
    'answer',
    5.3,
    '第一版写的是「下单后 24 小时内发货」。如果买家晚付款呢？',
    [355, 110, 1165, 342],
  );

  chapter('Lead 分工', '只让这一条消息由 Lead 拆解');
  shot('choose', 4.4, '打开 Lead，选林舟。只对本条消息生效。', [357, 639, 1166, 800], [711, 674]);
  shot('sent', 5.4, '从付款成功起算。请鹿遥核文案、青岚列用例、林舟汇总。', [245, 385, 737, 552]);
  shot('sent', 3.6, '打开右侧协作面板，跟进林舟的分工。', [740, 32, 1280, 401]);
  shot('all', 5.3, '三项任务都已完成，沿连线可以回到原话题。', graph, [847, 108]);
  shot(
    'list',
    4.2,
    '换到任务列表，逐项核对负责人、编号和进度。',
    [740, 33, 1280, 463],
    [1250, 409],
  );
  shot(
    'summary',
    7.2,
    '原话题里列出了验收预期，覆盖满 24 小时前一秒、整点和后一秒。',
    [741, 266, 1280, 671],
  );

  chapter('AI 浏览器', '沿用当前页，随时接管与交还');
  shot(
    'shop',
    5.3,
    '在右栏打开示例商店，请林舟找出即将超时的订单。',
    [245, 429, 1280, 800],
    [704, 770],
  );
  shot(
    'allow',
    4.6,
    '核对站点、成员和读写范围，选择「使用侧栏当前页」。',
    [815, 330, 1207, 642],
    [1119, 549],
  );
  shot('active', 4.5, '林舟在原页点击「即将超时」。', browser, [917, 507]);
  shot('human', 5, '接管页面，核对唯一一笔订单 FL-417。已付款 23 小时，还剩 1 小时。', filtered);
  shot('human', 3.3, '确认后，点击上方的「交还 Agent」。', filtered, [1210, 144]);
  shot('resume', 3.7, '林舟继续操作，重新读取当前筛选结果。', filtered);
  shot('done', 5.8, '回报和网页对得上。只有 FL-417，还剩 1 小时。', [
    [741, 429, 1280, 637],
    [245, 527, 737, 668],
  ]);

  chapter('按步骤协作', '指定前后顺序和独立复核人');
  shot(
    'handoff',
    4.4,
    '在「我的任务」点「新建任务」，选项目群，写下目标和验收条件。',
    [315, 80, 963, 440],
  );
  shot('handoff', 4.1, '选「按步骤协作」，给林舟和鹿遥分别写一项交付。', [317, 453, 964, 751]);
  shot(
    'handoff',
    4.8,
    '第二步等待第一步的结果，勾选「独立复核」，确认后再发起任务。',
    [320, 679, 960, 840],
  );
  shot('pace', 4.8, '再看一次已完成的仓库交付。林舟执行，南星复核，两人都用 Codex。', stages);
  shot('file', 4.5, '打开执行副本，查看新增的 delivery.md，内容为「24 小时内发货」。', tools);
  shot('complete', 5.7, '两行时间线放在一起看，林舟执行结束后，南星开始复核。', stages);

  shot('v1', 6.1, '先看林舟的执行报告，再切到南星的复核报告。', reports, [1225, 538]);
  shot('reports', 6.8, '两份报告对应同一个提交。南星还确认了 currency.txt 仍为 GBP。', reports);

  chapter('提交与验收', '对照提交树、文件差异和原话题');
  shot(
    'trace',
    5.6,
    '提交树里有四个节点，只有 8deeaf0 关联这次变更。',
    [565, 337, 1425, 844],
    [1235, 625],
  );
  shot(
    'diff',
    5.6,
    '对比父提交 fe5c204，README.md 里的 48 小时改成了 24 小时。',
    [565, 428, 1425, 900],
  );
  shot(
    'reports',
    5.2,
    '回到最新报告，验收本轮的两份产物。有问题也可以退回修改。',
    reports,
    [708, 896],
  );
  shot('receipt', 4.8, '回到原话题，可以看到「本次交付已验收通过」。', [
    [1024, 75, 1440, 198],
    [1024, 592, 1440, 708],
  ]);
  shot('accepted', 5.1, '两份产物都标为已验收。合并和发布仍由你决定。', [566, 334, 1424, 847]);

  chapter('飞书接入', '私聊找成员，群里发项目需求');
  shot(
    'settings',
    4.1,
    '要从飞书私聊，打开自己的共享型 Agent，在设置里选「飞书」。',
    profile,
    [700, 226],
  );
  shot('connect', 3.8, '点击「接入飞书」，确认要连接的成员。', profile, [595, 349]);
  shot('feishu', 4.4, '这里选的是林舟。点击「显示二维码」后，用手机飞书扫码授权。', link);
  shot(
    'channels',
    4.4,
    '要把需求送进项目，从项目群设置里选择「接入飞书」。',
    [740, 78, 1280, 297],
    [890, 252],
  );
  shot('bots', 3.7, '选一位群成员。这里选使用 TRAE CLI 的青岚。', [473, 88, 807, 226], [548, 163]);
  shot('teamlink', 5.2, '确认是青岚，再扫码接入。之后在专属飞书群 @ 机器人发起项目任务。', link);
  shot('teamlink', 4.2, '已有绑定可以直接恢复连接。每条绑定可单独开启「启动时自动连接」。', link);
  shot('all', 3.4, '从一条需求开始，在同一个项目里看分工、查回报、做验收。');

  const cache = new Map();
  function load(name) {
    if (!cache.has(name)) {
      const img = new Image();
      img.src = './assets/tour/' + name + '.webp';
      cache.set(name, img);
    }
    return cache.get(name);
  }
  const clamp = (v, low = 0, high = 1) => Math.max(low, Math.min(high, v));
  const mix = (a, b, t) => a + (b - a) * t;
  function smooth(t) {
    t = clamp(t);
    return t * t * t * (10 + t * (-15 + 6 * t));
  }
  function cursor(ctx, x, y, u, impact) {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(u, u);
    if (impact > 0 && impact < 1) {
      ctx.beginPath();
      ctx.arc(0, 0, 6 + 27 * impact, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(82,64,192,' + (1 - impact) + ')';
      ctx.lineWidth = 3;
      ctx.stroke();
    }
    ctx.scale(1 - 0.16 * Math.sin(impact * Math.PI), 1 - 0.16 * Math.sin(impact * Math.PI));
    ctx.shadowColor = '#28124465';
    ctx.shadowBlur = 6 * u;
    ctx.shadowOffsetY = 3 * u;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(4, 28);
    ctx.lineTo(11, 21);
    ctx.lineTo(16, 31);
    ctx.lineTo(21, 28);
    ctx.lineTo(16, 18);
    ctx.lineTo(26, 17);
    ctx.closePath();
    ctx.lineWidth = 3;
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#fff';
    ctx.stroke();
    ctx.fillStyle = '#2a2043';
    ctx.fill();
    ctx.restore();
  }
  function fit(width, height, x, y, w, h, limit = Infinity) {
    const scale = Math.min(w / width, h / height, limit);
    return [
      x + (w - width * scale) / 2,
      y + (h - height * scale) / 2,
      width * scale,
      height * scale,
    ];
  }

  // Critically damped. Reach 90% in 0.38 s, then settle without overshoot.
  function spring(seconds) {
    const u = 10.15 * Math.max(0, seconds);
    return seconds >= 0.92 ? 1 : 1 - (1 + u) * Math.exp(-u);
  }
  function camera(width, height, rect, view) {
    const [left, top, w, h] = rect;
    const base = Math.min(w / width, h / height);
    const [l, t, r, b] = view || [0, 0, width, height];
    const k = Math.max(base, Math.min(base * 2.05, (w * 0.965) / (r - l), (h * 0.965) / (b - t)));
    const offset = (origin, space, size, center) =>
      origin +
      (size * k < space
        ? (space - size * k) / 2
        : clamp(space / 2 - center * k, space - size * k, 0));
    return [offset(left, w, width, (l + r) / 2), offset(top, h, height, (t + b) / 2), k];
  }
  // Bound the source to this capture. The padding and caption never move.
  function drawCamera(ctx, img, rect, [x, y, k]) {
    const [l, t, w, h] = rect;
    const dx = Math.max(x, l),
      dy = Math.max(y, t);
    const dw = Math.min(l + w, x + (img.naturalWidth * k) / 2) - dx;
    const dh = Math.min(t + h, y + (img.naturalHeight * k) / 2) - dy;
    ctx.drawImage(
      img,
      ((dx - x) * 2) / k,
      ((dy - y) * 2) / k,
      (dw * 2) / k,
      (dh * 2) / k,
      dx,
      dy,
      dw,
      dh,
    );
  }
  function point(ctx, shot, remaining, [x, y, k], box, still, stacked) {
    if (!shot.click || still || remaining > 1.38) return;
    const [cx, cy] = shot.click;
    const [l, t, r, b] = box;
    if (cx < l || cy < t || cx > r || cy > b) return;
    const p = smooth((1.38 - remaining) / 0.94);
    const px = mix(cx + (cx > (l + r) / 2 ? -1 : 1) * (r - l) * 0.12, cx, p);
    const py = mix(cy + (cy > (t + b) / 2 ? -1 : 1) * (b - t) * 0.16, cy, p);
    ctx.globalAlpha = smooth((1.38 - remaining) / 0.16);
    cursor(
      ctx,
      x + px * k,
      y + py * k,
      Math.min(ctx.canvas.width / (stacked ? 640 : 1320), ((b - t) * k) / 65),
      clamp((0.44 - remaining) / 0.44),
    );
    ctx.globalAlpha = 1;
  }
  function frame(ctx, time, still = false, paused = false, capture) {
    const index = Math.max(
      0,
      shots.findLastIndex((s) => s.at <= time),
    );
    const s = shots[index],
      prev = shots[index - 1],
      next = shots[index + 1];
    const img = capture || load(s.name);
    if (!img.naturalWidth) return null;
    const w = ctx.canvas.width,
      h = ctx.canvas.height,
      pad = 0.018 * Math.min(w, h);
    const width = img.naturalWidth / 2,
      height = img.naturalHeight / 2;
    const stacked = w / h < 1.1;
    const elapsed = time - s.at,
      remaining = s.seconds - elapsed;
    ctx.clearRect(0, 0, w, h);
    ctx.globalAlpha = 1;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    const view = s.view ?? (stacked && s.name === 'all' ? [750, 349, 1274, 610] : null);
    // A phone keeps a full-window locator over a magnified, moving view.
    const overview = fit(
      width,
      height,
      pad,
      pad,
      w - 2 * pad,
      stacked ? h * 0.46 - 2 * pad : h - 2 * pad,
    );
    const top = stacked ? overview[1] * 2 + overview[3] : pad;
    const rect = [pad, top, w - 2 * pad, h - pad - top];
    if (stacked) ctx.drawImage(img, ...overview);

    // Non-contiguous evidence (order + reply, toolbar + row) must be readable together.
    if (Array.isArray(view?.[0])) {
      if (!stacked) {
        ctx.globalAlpha = 0.14;
        ctx.drawImage(img, ...overview);
        ctx.globalAlpha = 1;
      }
      const gap = 15;
      const groupW = Math.max(...view.map(([l, , r]) => r - l));
      const groupH = view.reduce((n, [, t, , b]) => n + b - t, gap * (view.length - 1));
      const [gx, gy, gw] = fit(groupW, groupH, ...rect, (overview[2] / width) * 2.85);
      const k = gw / groupW;
      let row = 0;
      for (const part of view) {
        const [l, t, r, b] = part;
        const x = gx + (gw - (r - l) * k) / 2,
          y = gy + row * k;
        ctx.drawImage(img, l * 2, t * 2, (r - l) * 2, (b - t) * 2, x, y, (r - l) * k, (b - t) * k);
        point(ctx, s, remaining, [x - l * k, y - t * k, k], part, still, stacked);
        row += b - t + gap;
      }
      return s;
    }
    const target = camera(width, height, rect, view);
    // Pan only within a shared screen. A different app window always owns its coordinates.
    const linked = prev && prev.name === s.name && !Array.isArray(prev.view?.[0]);
    const hold = prev && prev.view === view;
    const exit = !!view && !s.click && next?.name !== s.name && next?.view !== view;
    const wide = camera(width, height, rect, null);
    const start = linked ? camera(width, height, rect, prev.view) : wide;
    function pose(dt) {
      if (still) return target;
      const enter = hold ? 1 : spring(elapsed + dt - (linked ? 0 : 0.22));
      const out = exit ? spring(0.74 - remaining + dt) : 0;
      return target.map((v, i) => mix(mix(start[i], v, enter), wide[i], out));
    }
    const now = pose(0),
      before = pose(-0.008),
      after = pose(0.008);
    const speed = Math.hypot(
      after[0] - before[0],
      after[1] - before[1],
      width * (after[2] - before[2]),
    );
    // Integrate only fast frames. No full-frame blur filter or prior-frame ghosting.
    const samples = still || paused || speed < 2 ? 1 : Math.min(9, Math.ceil(speed / 4));
    for (let i = 0; i < samples; i++) {
      ctx.globalAlpha = 1 / (i + 1);
      drawCamera(ctx, img, rect, samples === 1 ? now : pose(((i + 0.5) / samples - 0.5) * 0.012));
    }
    ctx.globalAlpha = 1;
    if (stacked && view) {
      const [ox, oy, ow, oh] = overview;
      const scale = ow / width;
      const [x, y, k] = now;
      const l = Math.max(0, (rect[0] - x) / k),
        t = Math.max(0, (rect[1] - y) / k);
      ctx.save();
      ctx.lineWidth = Math.max(1.5, w / 205);
      ctx.strokeStyle = '#8a53cf';
      ctx.strokeRect(
        ox + l * scale,
        oy + t * scale,
        Math.min(ow - l * scale, (rect[2] * scale) / k),
        Math.min(oh - t * scale, (rect[3] * scale) / k),
      );
      ctx.restore();
    }
    if (view) point(ctx, s, remaining, now, view, still, stacked);
    return s;
  }
  window.AteamFilm = { chapters, shots, duration, frame, load };
  const hero = document.querySelector('#tour');
  if (!hero) return;
  const canvas = hero.querySelector('canvas'),
    ctx = canvas.getContext('2d');
  const sources = document.querySelectorAll('[data-capture]');
  sources.forEach((link) => link.addEventListener('click', () => setPaused(true)));
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const play = hero.querySelector('[data-motion]'),
    caption = hero.querySelector('#caption');
  const seek = hero.querySelector('input');
  const nav = hero.querySelector('.chapters');
  let paused = motion.matches,
    visible = false,
    position = 0,
    prevTime = 0,
    raf = 0,
    last,
    shown = -1;
  const buttons = chapters.map((c, i) => {
    const button = document.createElement('button');
    button.textContent = c.title;
    button.title = c.description;
    button.onclick = () => jump(i);
    nav.append(button);
    return button;
  });
  let settled = null;
  function display() {
    const index = Math.max(
      0,
      shots.findLastIndex((s) => s.at <= position),
    );
    for (const s of shots.slice(index, index + 3)) load(s.name);
    const img = load(shots[index].name);
    // A full capture can occupy 16 MB decoded. Keep one previous and two upcoming frames.
    if (cache.size > 4) {
      const keep = new Set(shots.slice(Math.max(0, index - 1), index + 3).map((s) => s.name));
      for (const name of cache.keys()) if (!keep.has(name)) cache.delete(name);
    }
    if (!img.complete) {
      img.onload = () => {
        img.onload = null;
        display();
        schedule();
      };
      return false;
    }
    if (!img.naturalWidth) {
      caption.textContent = '画面加载失败。请选择其他章节或下载完整演示。';
      return false;
    }
    // A resting frame is pixel-identical until the pointer or pullback starts.
    const s = shots[index];
    const elapsed = position - s.at;
    const resting =
      motion.matches || (elapsed > 1.16 && s.seconds - elapsed > (s.click ? 1.4 : 0.76));
    if (!resting || settled !== s) {
      if (!frame(ctx, position, motion.matches, paused)) return false;
    }
    settled = resting ? s : null;
    canvas.classList.add('ready');
    if (last !== s) {
      caption.textContent = s.text;
      sources.forEach((link) => {
        link.href = img.src;
      });
      last = s;
    }
    if (shown !== s.chapter) {
      shown = s.chapter;
      buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(i === shown)));
      const b = buttons[shown];
      nav.scrollLeft = b.offsetLeft - (nav.clientWidth - b.offsetWidth) / 2;
      hero.querySelector('[data-count]').textContent =
        String(shown + 1).padStart(2, '0') + ' / ' + String(chapters.length).padStart(2, '0');
    }
    seek.value = position;
    seek.setAttribute('aria-valuetext', chapters[s.chapter].title + '，' + s.text);
    seek.style.setProperty('--progress', (100 * position) / duration + '%');
    return true;
  }
  function loop(now) {
    raf = 0;
    const dt = prevTime ? Math.min(0.08, (now - prevTime) / 1000) : 0;
    prevTime = now;
    if (display()) {
      position = (position + dt) % duration;
      schedule();
    } else prevTime = 0;
  }
  function schedule() {
    if (paused || !visible || document.hidden) {
      cancelAnimationFrame(raf);
      prevTime = raf = 0;
    } else if (!raf) raf = requestAnimationFrame(loop);
  }
  function resize() {
    const dpr = Math.min(2, devicePixelRatio || 1);
    if (!canvas.clientWidth || !canvas.clientHeight) return;
    settled = null;
    canvas.width = Math.round(canvas.clientWidth * dpr);
    canvas.height = Math.round(canvas.clientHeight * dpr);
    display();
  }
  function setPaused(next) {
    paused = next;
    play.setAttribute('aria-label', paused ? '继续演示' : '暂停演示');
    play.dataset.paused = String(paused);
    display();
    schedule();
  }
  function jump(i) {
    position = chapters[i].start;
    setPaused(motion.matches);
  }
  seek.max = duration;
  seek.oninput = () => {
    position = Number(seek.value);
    setPaused(true);
  };
  play.onclick = () => setPaused(!paused);
  hero.querySelector('[data-zoom]').onclick = () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else if (hero.requestFullscreen) hero.requestFullscreen().catch(() => toggleWide());
    else toggleWide();
  };
  function toggleWide() {
    hero.classList.toggle('wide');
    document.body.classList.toggle('locked', hero.classList.contains('wide'));
    resize();
  }
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && hero.classList.contains('wide')) toggleWide();
  });
  document
    .querySelectorAll('[data-jump]')
    .forEach((el) => (el.onclick = () => jump(Number(el.dataset.jump))));
  motion.addEventListener('change', () => setPaused(motion.matches));
  document.addEventListener('visibilitychange', schedule);
  new IntersectionObserver(([v]) => {
    visible = v.isIntersecting;
    schedule();
  }).observe(hero);
  new ResizeObserver(resize).observe(canvas);
  setPaused(paused);
})();
