'use strict';

// Both the responsive tour and the exported film use this edit list. Coordinates
// are fractions of the native desktop capture, independent of its screen density.
(() => {
  const chapters = [];
  const shots = [];
  let duration = 0;
  function chapter(title, description) {
    chapters.push({ title, description, start: duration });
  }
  function shot(name, seconds, text, zoom, x, y, pointerX = x, pointerY = y, click = false) {
    shots.push({
      name,
      seconds,
      text,
      zoom,
      x,
      y,
      pointerX,
      pointerY,
      click,
      at: duration,
      chapter: chapters.length - 1,
    });
    duration += seconds;
  }
  chapter('组建团队', '把已登录的 CLI 变成项目成员');
  shot('all', 3.8, '一个项目群里，三种 Agent 一起工作。', 1, 0.5, 0.455, 0.76, 0.35);
  shot('all', 3, '林舟拆分需求，鹿遥核对文案，青岚检查时间边界。', 1.82, 0.778, 0.52, 0.84, 0.59);
  shot('roster', 3.4, '打开「Agent」，为每位成员选择运行时。', 1.3, 0.64, 0.32, 0.875, 0.092, true);
  shot(
    'claude',
    3.5,
    '鹿遥用 Claude Code，跨对话跟进同一项业务。',
    1.68,
    0.594,
    0.57,
    0.643,
    0.635,
  );
  shot(
    'trae',
    3.6,
    '青岚用 TRAE CLI，不同群的模型会话各自独立。',
    1.86,
    0.646,
    0.57,
    0.71,
    0.636,
    true,
  );
  shot(
    'codex',
    3.1,
    '林舟用 Codex CLI。先在执行电脑上登录对应的 CLI。',
    1.43,
    0.61,
    0.46,
    0.831,
    0.738,
    true,
  );
  shot(
    'join',
    2.6,
    '在「资料」里加入项目，或在建项目时一起邀请。',
    1.86,
    0.505,
    0.27,
    0.632,
    0.255,
    true,
  );
  shot(
    'create',
    4,
    '选中本机仓库。只有确实需要改文件时才勾选读写权限。',
    1.56,
    0.5,
    0.45,
    0.36,
    0.477,
    true,
  );
  shot('create', 2.2, '选好成员，创建「订单履约」。', 2.22, 0.51, 0.57, 0.63, 0.635, true);
  shot('files', 2.5, '项目文件直接打开在 store 仓库。', 1.5, 0.78, 0.23, 0.723, 0.105, true);
  shot(
    'terminal',
    2.5,
    '终端沿用同一目录，主分支起点是 fe5c204。',
    1.92,
    0.804,
    0.269,
    0.808,
    0.303,
  );
  chapter('私聊与群聊', '先问清需求，再请队友核对');
  shot(
    'draft',
    3.2,
    '先私聊林舟，问清 48 小时改成 24 小时该验什么。',
    1.75,
    0.614,
    0.775,
    0.864,
    0.95,
    true,
  );
  shot('dm', 4, '林舟建议同时检查页面承诺和超时判定。', 1.75, 0.597, 0.67, 0.53, 0.682);
  shot('meet', 2.9, '来到项目群，点 @ 选择鹿遥。', 2.33, 0.41, 0.739, 0.372, 0.674, true);
  shot('at', 2.7, '把买家看到的那句话交给 Claude Code。', 1.48, 0.59, 0.812, 0.863, 0.953, true);
  shot('answer', 3.6, '第一版写的是「下单后」。如果买家晚付款呢？', 2.38, 0.59, 0.268, 0.44, 0.288);
  chapter('Lead 分工', '只让这一条消息由 Lead 拆解');
  shot(
    'choose',
    3.4,
    '开启 Lead，选林舟。下一条消息恢复普通群聊。',
    3.72,
    0.514,
    0.87,
    0.504,
    0.841,
    true,
  );
  shot('sent', 3.6, '明确从付款成功起算，让三位成员各自交付。', 1.65, 0.42, 0.52, 0.358, 0.562);
  shot('sent', 2.5, '在右侧打开协作图，查看分工。', 1.76, 0.761, 0.397, 0.752, 0.412);
  shot(
    'all',
    4.2,
    '鹿遥修正文案，青岚列用例，林舟汇总。三项都已完成。',
    1.72,
    0.773,
    0.485,
    0.813,
    0.55,
  );
  shot('list', 2.7, '任务列表里能查到每个人的编号和进度。', 1.95, 0.79, 0.43, 0.784, 0.539);
  shot(
    'summary',
    4.6,
    '回到原话题，核对满 24 小时前一秒、整点和后一秒。',
    2.03,
    0.79,
    0.595,
    0.808,
    0.68,
  );
  chapter('AI 浏览器', '沿用当前页，随时接管与交还');
  shot(
    'shop',
    3.6,
    '在右栏打开示例商店，请林舟找出即将超时的订单。',
    1.14,
    0.605,
    0.63,
    0.54,
    0.955,
    true,
  );
  shot(
    'allow',
    3.5,
    '核对站点和读写范围，再把当前页交给林舟。',
    2.09,
    0.783,
    0.559,
    0.804,
    0.684,
    true,
  );
  shot('active', 3.6, 'Agent 在原页点击「即将超时」。', 1.98, 0.782, 0.606, 0.7, 0.635, true);
  shot('human', 3.8, '页面交给你核对。订单 FL-417 还剩 1 小时。', 1.98, 0.78, 0.661, 0.872, 0.734);
  shot('human', 2.6, '确认后，点「交还 Agent」。', 2.22, 0.81, 0.205, 0.918, 0.181, true);
  shot('resume', 2.3, '林舟重新读取当前筛选结果。', 1.75, 0.756, 0.482, 0.811, 0.614);
  shot('done', 3.9, '回报留在私聊里，右侧仍是同一张订单。', 1.57, 0.392, 0.687, 0.364, 0.803);
  chapter('双人委托', '锁定执行人和复核人，逐项验收');
  shot(
    'preview',
    3.7,
    '另一场实录。林舟修改仓库，南星按要求只读复核。',
    1.54,
    0.572,
    0.429,
    0.537,
    0.409,
  );
  shot('preview', 3, '预演核对权限，确认后启用一次。', 1.97, 0.681, 0.54, 0.829, 0.636, true);
  shot(
    'pace',
    3.6,
    '两位 Codex 成员接力，沿用同一个隔离工作树。',
    1.66,
    0.671,
    0.658,
    0.627,
    0.767,
  );
  shot('file', 3, '打开执行副本，检查新增的 delivery.md。', 1.48, 0.765, 0.377, 0.828, 0.387);
  shot(
    'complete',
    3.6,
    '执行节奏里，排队、工作和等待交接都能分开看。',
    1.65,
    0.67,
    0.667,
    0.837,
    0.634,
  );
  shot(
    'inbox',
    2.6,
    '两人做完后，「等我处理」出现一项待验收。',
    1.73,
    0.39,
    0.238,
    0.308,
    0.164,
    true,
  );
  shot('v1', 3, '先读执行报告，再切到南星的复核报告。', 1.82, 0.703, 0.558, 0.822, 0.587, true);
  shot(
    'reports',
    3.4,
    '两份报告指向同一个提交。复核还确认了币种未变。',
    1.73,
    0.68,
    0.763,
    0.601,
    0.868,
  );
  chapter('提交与验收', '对照提交树、文件差异和原话题');
  shot(
    'trace',
    3.5,
    '提交树里有四个节点，只有一个关联了本次变更。',
    1.67,
    0.634,
    0.715,
    0.594,
    0.678,
    true,
  );
  shot('diff', 3.9, '打开 8deeaf0，对照 README 里的 48 → 24。', 1.95, 0.649, 0.811, 0.495, 0.934);
  shot(
    'reports',
    3.3,
    '验收整轮交付。要返工时，在这里退回修改。',
    2.25,
    0.55,
    0.826,
    0.453,
    0.952,
    true,
  );
  shot(
    'receipt',
    3.2,
    '验收回执回到原话题，任务与讨论连在一起。',
    2.09,
    0.842,
    0.716,
    0.862,
    0.702,
  );
  shot(
    'accepted',
    3.1,
    '项目留下验收记录。合并和发布仍由你决定。',
    1.42,
    0.591,
    0.561,
    0.622,
    0.431,
  );
  chapter('飞书接入', '私聊找成员，群里发项目需求');
  shot(
    'settings',
    2.5,
    '打开自己的共享型 Agent，在设置里选「飞书」。',
    1.53,
    0.61,
    0.303,
    0.546,
    0.283,
    true,
  );
  shot(
    'connect',
    2.6,
    '点「接入飞书」，核对即将接入的成员。',
    1.59,
    0.59,
    0.309,
    0.456,
    0.431,
    true,
  );
  shot(
    'feishu',
    3.6,
    '显示二维码，用手机飞书授权。连接后可从飞书私聊。',
    2,
    0.5,
    0.332,
    0.515,
    0.331,
  );
  shot(
    'channels',
    3.1,
    '要把需求送进项目，改从群聊设置接入。',
    1.89,
    0.786,
    0.337,
    0.69,
    0.313,
    true,
  );
  shot(
    'bots',
    2.6,
    '选择群里的 Agent，例如使用 TRAE CLI 的青岚。',
    2.12,
    0.498,
    0.21,
    0.39,
    0.203,
    true,
  );
  shot(
    'teamlink',
    4,
    '扫码接入后，在专属飞书群 @ 机器人，新话题会关联项目任务。',
    1.84,
    0.501,
    0.312,
    0.52,
    0.346,
  );
  shot('all', 3.3, '从一条消息，回到有分工、有回报的项目。', 1.04, 0.515, 0.503, 0.67, 0.423);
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
  function frame(ctx, time, still = false) {
    const index = Math.max(
      0,
      shots.findLastIndex((s) => s.at <= time),
    );
    const s = shots[index],
      prev = shots[Math.max(0, index - 1)],
      img = load(s.name);
    const w = ctx.canvas.width,
      h = ctx.canvas.height,
      compact = w / h < 1.36;
    const part = time - s.at;
    if (!img.naturalWidth) return null;
    const layout = (k) => {
      const aspect = img.naturalWidth / img.naturalHeight;
      const scale = Math.max(w, h * aspect) * (compact ? Math.max(1, k.zoom * 0.78) : k.zoom);
      const height = scale / aspect;
      const x = compact && k.zoom < 1.1 ? 0.716 : k.x;
      return [
        clamp(w / 2 - x * scale, w - scale, 0),
        clamp(h / 2 - k.y * height, h - height, 0),
        scale,
        height,
      ];
    };
    const a = layout(prev),
      b = layout(s);
    const cut = index === 0 || s.chapter !== prev.chapter || s.name === 'answer';
    const ease = still || cut ? 1 : smooth(part / Math.min(s.seconds * 0.51, 1.16));
    const [left, top, width, height] = b.map((v, i) => mix(a[i], v, ease));
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, left, top, width, height);
    const fade = still || prev.name === s.name ? 0 : 1 - clamp(part / 0.21);
    const before = cache.get(prev.name);
    if (fade && before?.naturalWidth) {
      ctx.globalAlpha = fade;
      ctx.drawImage(before, ...a);
      ctx.globalAlpha = 1;
    }
    if (!still) {
      const progress = smooth((part - 0.2) / Math.min(1.8, s.seconds * 0.63));
      const px = mix(cut ? s.pointerX - 0.06 : prev.pointerX, s.pointerX, progress);
      const py =
        mix(cut ? s.pointerY + 0.07 : prev.pointerY, s.pointerY, progress) -
        0.045 * Math.sin(progress * Math.PI);
      const u = w / (compact ? 515 : 1140);
      cursor(
        ctx,
        clamp(px * width + left, 12 * u, w - 32 * u),
        clamp(py * height + top, 12 * u, h - 35 * u),
        u,
        s.click ? clamp((part - s.seconds + 0.58) / 0.58) : 0,
      );
    }
    return s;
  }
  window.AteamFilm = { chapters, shots, duration, frame, load };
  const hero = document.querySelector('#tour');
  if (!hero) return;
  const canvas = hero.querySelector('canvas'),
    ctx = canvas.getContext('2d', { alpha: false });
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
      last = s;
    }
    if (shown !== s.chapter) {
      shown = s.chapter;
      buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(i === shown)));
      const b = buttons[shown];
      nav.scrollLeft = b.offsetLeft - (nav.clientWidth - b.offsetWidth) / 2;
      hero.querySelector('[data-count]').textContent = String(shown + 1).padStart(2, '0') + ' / 07';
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
