'use strict';
(() => {
  const $ = (s) => document.querySelector(s);
  const crew = {
    claude: ['鹿遥', 'Claude Code', 0],
    gpt: ['林舟', 'Codex CLI', 0],
    trae: ['青岚', 'TRAE CLI', 1],
  };
  function select(group, render, initial = 0) {
    const buttons = [...$(group).querySelectorAll('button')];
    const change = (i) => {
      buttons.forEach((b, k) => b.setAttribute('aria-pressed', String(i === k)));
      render(i);
    };
    buttons.forEach((b, i) => (b.onclick = () => change(i)));
    change(initial);
    return change;
  }
  function message(who, body) {
    const [name, runtime] = crew[who] || [who, ''];
    return (
      '<div class="message">' +
      (runtime ? '<img alt="" src="assets/portraits/' + who + '.webp">' : '<i>' + who[0] + '</i>') +
      '<div><b>' +
      name +
      '</b><small>' +
      runtime +
      '</small><p>' +
      body +
      '</p></div></div>'
    );
  }
  // Use the same camera, captures and crop coordinates as the opening chapter.
  const examples = [
    [
      'newtask',
      'temporary',
      '在「新任务」附上发货规则，选本机 Agent 试写。临时会话需要配置 Claude 兼容接口。切走可以继续，结束后清空。',
    ],
    [
      'handoff',
      'pair',
      '在「我的任务」新建任务。林舟先改文案，鹿遥的第二步等待第一步的结果。勾选「独立复核」，让另一位成员检查。',
    ],
    [
      'automation',
      'automation',
      '在「自动化」选项目群和「提交验收时」。林舟提交后，由鹿遥复测，结果回到发货时效评审群。检查通过后还需手动启用。',
    ],
    [
      'materials',
      'materials',
      '点回复旁的上下文按钮。这次入群对话有 2 条消息、0 个外部链接、5 条成功的工具结果。即使列出了网址，也只能说明消息中出现过它。',
    ],
  ];
  const film = window.AteamFilm;
  const preview = $('#detailCapture canvas').getContext('2d');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  let selected, animation;
  select('#scenarios', (i) => {
    const [name, section, text] = examples[i];
    const shot = film.shots.find((s) => s.name === name);
    const capture = film.load(name);
    const link = $('#detailCapture');
    selected = i;
    cancelAnimationFrame(animation);
    $('#detailText').textContent = text;
    $('#detailGuide').href = 'guide.html#' + section;
    link.href = capture.src;
    link.setAttribute('aria-busy', 'true');
    preview.clearRect(0, 0, preview.canvas.width, preview.canvas.height);
    const ready = () => {
      if (i !== selected) return;
      link.removeAttribute('aria-busy');
      const start = performance.now();
      function draw(now) {
        const t = reduce.matches ? 1.2 : Math.min(1.2, Math.max(0, now - start) / 1000);
        film.frame(preview, shot.at + t, reduce.matches, false, capture);
        if (t < 1.2) animation = requestAnimationFrame(draw);
      }
      draw(start);
    };
    if (capture.naturalWidth) ready();
    else {
      capture.addEventListener('load', ready, { once: true });
      capture.addEventListener(
        'error',
        () => {
          if (i === selected) {
            link.removeAttribute('aria-busy');
            $('#detailText').textContent = '截图暂时无法加载。' + text;
          }
        },
        { once: true },
      );
    }
  });
  const talks = [
    [
      '林舟 · 私聊',
      message('你', '发货承诺从 48 小时改成 24 小时，验收时要查什么？') +
        message(
          'gpt',
          '先看各页面的承诺是否一致，再测满 24 小时前、恰好满 24 小时、超过 24 小时三种情况。',
        ),
      '转给另一位 Agent 前，先预览原文、要求和附件。输入 # 可以引用群聊，消息仍发在当前私聊里。',
      2,
    ],
    [
      '订单履约 / 发货时效评审',
      message('你', '<mark>@鹿遥</mark> 请给出一句可以直接展示给买家的文案。') +
        message('claude', '发货更快了！下单后 24 小时内发货……') +
        message('gpt', '下一步要确认，计时从下单还是付款成功开始？'),
      '决定分工后，在已有消息上选「从消息分工」。可以自己写任务，也可以先请 Lead 提议，再核对草稿并派发。',
      2,
    ],
    [
      'Lead · 林舟',
      message('你', '以付款成功为起点。鹿遥核对文案，青岚列出 3 个边界用例，林舟汇总。') +
        message('claude', '付款成功后 24 小时内发货。') +
        message('trae', '持续未发货时，23:59:59 未超时，24:00:00 起超时。'),
      '在群聊输入框点 Lead，只影响本条消息。信息不够时到原话题补充，分派后在右侧协作面板查看任务和回报。',
      3,
    ],
    [
      '按步骤协作 · 执行与复核',
      message('你', '只更新 README.md 和 delivery.md，保留币种文件。') +
        message('gpt', '已创建本地提交 <code>8deeaf0</code>，两个文件更新完毕。') +
        message('南星', '只读复核通过。currency.txt 的内容仍为 GBP。'),
      '在「我的任务 → 新建任务」选项目群，选择「按步骤协作」。让第二步等待第一步，再选另一位成员独立复核。',
      5,
    ],
  ];
  select(
    '.choices',
    (i) => {
      const [name, html, hint, jump] = talks[i];
      $('#talking').innerHTML =
        '<div class="talkbar">' + name + '<span>根据实录改写</span></div>' + html;
      $('#talkHint').textContent = hint;
      $('#talkLink').onclick = () => $('.chapters').children[jump].click();
    },
    2,
  );
  const nodes = [
    [
      '8deeaf0',
      '将配送承诺缩短至 24 小时',
      '关联任务 #1',
      '林舟执行 · 南星复核',
      '父提交 fe5c204　·　未合并',
      '<div class="code"><strong>README.md</strong><del>− Delivery SLA: 48 hours.</del><ins>+ Delivery SLA: 24 hours.</ins><strong>delivery.md</strong><ins>+ 24 小时内发货</ins></div>',
    ],
    [
      'fe5c204',
      'Merge billing',
      'main',
      '本次执行的基线',
      '父提交 9e1e994 和 1d7f4ec',
      '<p>复核报告用它做对照。两个父提交构成合并节点，它在工作开始前就已存在。</p>',
    ],
    [
      '1d7f4ec',
      'Unrelated billing',
      '历史提交',
      '与发货时效无关',
      '父提交 9e1e994',
      '<p>这笔历史改动属于账单分支。复核时，南星确认 currency.txt 与基线一致。</p>',
    ],
    [
      '9e1e994',
      'Document delivery window',
      '历史提交',
      '原始配送说明',
      '仓库初始提交',
      '<p>最初的 README.md 约定 48 小时内发货。本次修改发生在基线之后的隔离分支。</p>',
    ],
  ];
  const tree =
    '<div id="branches"><svg viewBox="0 0 58 288" aria-hidden="true"><path d="M15 36V252M15 108C15 136 43 127 43 168V199C43 228 15 222 15 252" fill="none" stroke="#aaa1ba" stroke-width="2"/>' +
    [36, 108, 180, 252]
      .map(
        (y, i) =>
          '<circle cx="' +
          (i === 2 ? 43 : 15) +
          '" cy="' +
          y +
          '" r="6" fill="' +
          (i ? '#756984' : '#7040bd') +
          '" stroke="white" stroke-width="2"/>',
      )
      .join('') +
    '</svg>' +
    nodes
      .map(
        ([hash, title, tag]) =>
          '<button><b>' + title + '</b><code>' + hash + '</code> ' + tag + '</button>',
      )
      .join('') +
    '</div><article id="commit"></article>';
  const pace =
    '<div class="timing"><b>16:27:29　创建林舟的执行任务</b><div><i style="width:35.5%"></i></div><b>16:29:33　创建南星的复核任务</b><div><i style="width:25.5%;margin-left:62%"></i></div><b>16:30:49　用户验收通过</b></div><article><small>本次用时 · 含排队和交接</small><h3>3 分 20 秒</h3><p>从创建到完成，执行用时 71 秒，复核用时 51 秒。两人均在创建后 15 秒认领。两项任务之间相隔 53 秒，最后 25 秒用于验收。</p><p>每个任务都记录创建、认领、回报和完成时间。这里展示一次实际样本。</p></article>';
  const artifacts =
    '<div class="reports"><button aria-pressed="true">v1　林舟 · 执行</button><button>v2　南星 · 复核</button></div><article id="version"></article>';
  const receipt =
    '<div class="return"><span>✓</span><h3>本次交付已验收通过。</h3><p>项目群原话题　·　16:30:49</p></div><article><small>订单履约　/　回执</small><h3>1 条变更，2 份报告</h3><p>回执关联本轮执行和复核报告。「待验收」从 1 项变成 0 项，项目里仍能查到两份报告和提交。</p><p>验收不会自动合并、推送或发布代码。</p></article>';
  select('#views', (i) => {
    $('#inspection').innerHTML = [tree, pace, artifacts, receipt][i];
    if (i === 0)
      select('#branches', (j) => {
        const row = nodes[j];
        $('#commit').innerHTML =
          '<small>' +
          row[0] +
          '　/　' +
          row[2] +
          '</small><h3>' +
          row[3] +
          '</h3><p>' +
          row[4] +
          '</p>' +
          row[5];
      });
    if (i === 2)
      select(
        '.reports',
        (j) => {
          $('#version').innerHTML = j
            ? '<small>复核报告 · 节选</small><h3>只读复核通过</h3><p>对比基线 fe5c204，仅有 1 次提交、2 个文件变更。currency.txt 在基线与该提交中的 Git 对象 ID 完全一致，内容仍为 GBP。</p><p>核对最新报告后，选择「验收本轮」或「退回修改」。</p>'
            : '<small>执行报告 · 节选</small><h3>配送承诺已改为 24 小时</h3><p>README.md 第 3 行将 48 hours 改为 24 hours。新增 delivery.md，全文为「24 小时内发货」。</p><p>提交 8deeaf0 对应任务 #1。旧版本供查阅，验收以本轮最新报告为准。</p>';
        },
        1,
      );
  });
  let step = 0;
  const flow = [
    ['active', '林舟正在查看网页', '筛选即将超时'],
    ['resume', '还剩 1 笔订单', '接管'],
    ['human', '你正在操作 · 林舟已暂停', '交还 Agent'],
    ['done', '林舟重新核对 · FL-417 剩余 1 小时', '再试一次'],
  ];
  function handoff() {
    const [id, status, action] = flow[step];
    $('#device img').src = 'assets/tour/' + id + '.webp';
    $('#device img').alt = status;
    $('#device').dataset.mode = id;
    $('#stepNo').textContent = '0' + (step + 1) + ' / 04';
    $('#handoffState').textContent = status;
    $('#hand').textContent = action;
  }
  $('#hand').onclick = () => {
    step = (step + 1) % flow.length;
    handoff();
  };
  handoff();
  let agent = 'claude';
  const changeScope = select('#scope', (i) => {
    const who = crew[agent][0];
    $('#example').innerHTML =
      '<div class="chatcase"><label>订单群 · 你</label>发货承诺调整到付款成功后 24 小时。</div><div class="chatcase"><label>客服群 · 你</label>给买家写一句发货说明。</div><div class="chatcase reply"><label>' +
      who +
      ' · 示例</label>' +
      (i ? '这次的时限和起算点分别是什么？' : '付款成功后 24 小时内发货。') +
      '</div><p>' +
      (i
        ? '每段对话使用自己的模型会话。适合不同项目复用同一位审核者，避免沿用另一群的业务假设。'
        : '同一位成员可以在不同对话里延续模型会话。适合长期跟进同一业务，回复给不同受众前要核对引用范围。') +
      '</p>';
  });
  function person(key) {
    agent = key;
    const [name, driver, mode] = crew[key];
    $('#face').src = 'assets/portraits/' + key + '.webp';
    $('#face').alt = name;
    $('#plate').textContent = name + '　/　' + driver;
    document
      .querySelectorAll('.picks button')
      .forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.person === key)));
    changeScope(mode);
  }
  document
    .querySelectorAll('[data-person]')
    .forEach((el) => (el.onclick = () => person(el.dataset.person)));
  person(agent);
  const routes = [
    [
      'feishu',
      '林舟 · Codex CLI · 跨对话共享',
      [
        '进入自己的共享型 Agent，点「设置 → 飞书 → 接入飞书」。',
        '核对成员，点「显示二维码」。用手机飞书扫码授权，等到「已接入飞书」。',
        '点「打开飞书私聊」，直接发文字。回复留在私聊。看到「授权飞书私聊」时，先用原账号补充授权。',
      ],
    ],
    [
      'teamlink',
      '青岚 · TRAE CLI · 各对话独立',
      [
        '在你和自建 Agent 都已加入的项目群里，点「群聊设置 → 接入飞书」。',
        '选择一位成员，显示二维码并扫码。连接后点「打开飞书群」。',
        '在专属飞书群 @ 机器人发文字。新话题进入对应 Ateam 项目群并关联任务，同一话题的追问沿用关联。',
      ],
    ],
  ];
  select('#routes', (i) => {
    const [id, note, lines] = routes[i];
    $('#routeImage').src = 'assets/tour/' + id + '.webp';
    $('#routeImage').alt = '接入飞书，' + note;
    $('#routeNote').textContent = note;
    $('#path').innerHTML = lines.map((s) => '<li>' + s + '</li>').join('');
  });
  const gallery = $('#gallery');
  gallery.ontoggle = async () => {
    if (!gallery.open || $('.portraits').children.length || gallery.dataset.loading) return;
    gallery.dataset.loading = 'true';
    try {
      const rows = await (await fetch('./assets/portraits/catalog.json')).json();
      for (const { id, name, credit } of rows) {
        if (!/^[a-z0-9-]+$/.test(id)) continue;
        const item = document.createElement('figure'),
          portrait = new Image(),
          label = document.createElement('figcaption');
        portrait.loading = 'lazy';
        portrait.src = 'assets/portraits/' + id + '.webp';
        portrait.alt = '';
        label.textContent = name;
        const button = document.createElement('button');
        button.setAttribute('aria-label', '查看 ' + name + ' 的署名和许可');
        button.setAttribute('aria-controls', 'artist');
        button.append(portrait);
        item.append(button, label);
        button.onclick = () => {
          const info = $('#artist');
          info.textContent = [name, credit?.artist, credit?.license].filter(Boolean).join('　·　');
          if (credit?.source?.startsWith('https://')) {
            const source = document.createElement('a');
            source.textContent = '原作 ↗';
            source.href = credit.source;
            info.append('　', source);
          }
          info.scrollIntoView({ block: 'nearest' });
        };
        $('.portraits').append(item);
      }
    } catch {
      $('#artist').textContent = '请通过下方的素材来源查看完整目录。';
    } finally {
      delete gallery.dataset.loading;
    }
  };
})();
