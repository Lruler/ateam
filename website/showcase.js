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
  const delegation = [372, 119, 1295, 661];
  const stages = [566, 333, 1423, 766];
  const reports = [565, 337, 1425, 930];
  const profile = [322, 54, 1205, 422];
  const link = [449, 121, 831, 310];
  function shot(name, seconds, text, view, click) {
    shots.push({ name, seconds, text, view, click, at: duration, chapter: chapters.length - 1 });
    duration = Math.round((duration + seconds) * 10) / 10;
  }

  chapter('组建团队', '把已登录的 CLI 变成项目成员');
  shot('all', 3.5, '一个项目群里，三种 Agent 一起工作。');
  shot('all', 4.6, '林舟拆分需求，鹿遥核对文案，青岚检查时间边界。', graph);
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
  shot('sent', 3.6, '打开右侧协作图，跟进林舟的分工。', [740, 32, 1280, 401]);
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

  chapter('双人委托', '锁定执行人和复核人，逐项验收');
  shot('preview', 5.8, '另一场实录。林舟修改仓库，南星只读复核，两位都用 Codex。', delegation);
  shot(
    'preview',
    4.2,
    '预演已核对成员、主机和调度权限。确认后只启用这一次。',
    delegation,
    [1224, 582],
  );
  shot('pace', 4.6, '任务分成执行和复核两步，共用一个隔离工作树。', stages);
  shot('file', 4.5, '打开执行副本，查看新增的 delivery.md，内容为「24 小时内发货」。', tools);
  shot('complete', 5.7, '两行时间线放在一起看，林舟执行结束后，南星开始复核。', stages);
  shot('inbox', 3.9, '在「等我处理」里，打开这项待验收的变更。', [245, 1, 1440, 205], [459, 148]);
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
  shot('all', 3.7, '从一条消息，回到有分工、有回报的项目。');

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

  function frame(ctx, time, still = false) {
    const index = Math.max(
      0,
      shots.findLastIndex((s) => s.at <= time),
    );
    const s = shots[index];
    const img = load(s.name);
    if (!img.naturalWidth) return null;

    const { width: w, height: h } = ctx.canvas;
    const pad = Math.min(w, h) * 0.018;
    const width = img.naturalWidth / 2,
      height = img.naturalHeight / 2;
    const stacked = w / h < 1.1;
    // Opening and closing wide shots also show all three task cards on phones.
    const view = s.view ?? (stacked && s.name === 'all' ? [750, 349, 1274, 610] : null);
    const [x, y, bw, bh] = fit(
      width,
      height,
      pad,
      pad,
      w - 2 * pad,
      stacked ? h * 0.48 - 2 * pad : h - 2 * pad,
    );
    const scale = bw / width;
    const elapsed = time - s.at;
    const remaining = s.seconds - elapsed;
    // Animate just this capture's own detail. Never apply a previous shot's
    // camera to a new window, even for the first frame of a transition.
    const enter =
      still || stacked || s.view === shots[index - 1]?.view ? 1 : smooth((elapsed - 0.4) / 0.64);
    const exit =
      still || stacked || s.click || s.view === shots[index + 1]?.view
        ? 1
        : smooth(remaining / 0.48);
    const focus = view ? Math.min(enter, exit) : 0;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.clearRect(0, 0, w, h);
    ctx.globalAlpha = stacked ? 1 : 1 - focus * 0.86;
    ctx.drawImage(img, x, y, bw, bh);
    ctx.globalAlpha = 1;
    if (!focus) return s;

    // On phones the desktop stays above the enlarged detail. For an order
    // and its chat reply, keep both pieces of the same capture in view.
    const parts = Array.isArray(view[0]) ? view : [view];
    const gap = 18;
    const groupW = Math.max(...parts.map(([l, , r]) => r - l));
    const groupH = parts.reduce((n, [, t, , b]) => n + b - t, gap * (parts.length - 1));
    const inset = stacked ? pad : 2.3 * pad;
    const top = stacked ? y * 2 + bh : inset;
    const [gx, gy, gw] = fit(
      groupW,
      groupH,
      inset,
      top,
      w - inset * 2,
      h - top - inset,
      scale * 2.85,
    );
    const zoom = gw / groupW;
    // The order and the reply start side by side. Separate their rows
    // vertically first so they cannot cover one another on the way to center.
    const adjacent = parts.length === 2 && parts[0][3] > parts[1][1];
    const align = adjacent ? smooth(focus / 0.36) : 0;
    const travel = adjacent ? smooth((focus - 0.36) / 0.64) : focus;
    let row = 0;
    for (const [l, t, r, b] of parts) {
      const sw = r - l,
        sh = b - t;
      const k = mix(scale, zoom, travel);
      const dx = mix(x + l * scale, gx + (gw - sw * zoom) / 2, travel);
      const startY = mix(y + t * scale, (h - groupH * scale) / 2 + row * scale, align);
      const dy = mix(startY, gy + row * zoom, travel);
      const dw = sw * k,
        dh = sh * k;
      row += sh + gap;

      ctx.save();
      ctx.shadowColor = 'rgba(18,8,39,.56)';
      ctx.shadowBlur = pad * 1.75 * focus;
      ctx.shadowOffsetY = pad * 0.5 * focus;
      ctx.beginPath();
      // Draw the rim outside the source so even edge controls remain visible.
      const rim = pad * 0.48 * travel;
      ctx.roundRect(dx - rim, dy - rim, dw + 2 * rim, dh + 2 * rim, rim);
      ctx.fillStyle = '#fff';
      ctx.fill();
      ctx.restore();
      ctx.drawImage(img, l * 2, t * 2, sw * 2, sh * 2, dx, dy, dw, dh);

      // Let people read first. Only actual clicks need a pointer.
      if (
        s.click &&
        !still &&
        remaining < 1.54 &&
        s.click[0] >= l &&
        s.click[0] <= r &&
        s.click[1] >= t &&
        s.click[1] <= b
      ) {
        const [cx, cy] = s.click;
        const progress = smooth((1.54 - remaining) / 1.05);
        const tx = dx + (cx - l) * k,
          ty = dy + (cy - t) * k;
        const u = Math.min(w / (stacked ? 570 : 1290), dh / 68);
        const px = mix(tx + (cx > (l + r) / 2 ? -1 : 1) * dw * 0.17, tx, progress);
        const py = mix(ty + (cy > (t + b) / 2 ? -1 : 1) * dh * 0.23, ty, progress);
        ctx.globalAlpha = smooth((1.54 - remaining) / 0.18);
        cursor(ctx, px, py, u, clamp((0.49 - remaining) / 0.49));
        ctx.globalAlpha = 1;
      }
    }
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
    const s = frame(ctx, position, paused && motion.matches);
    if (!s) return false;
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
    position = chapters[i].start + 0.32;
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
