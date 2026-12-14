'use strict';

document.documentElement.classList.add('js');

function setupFeishuQrDemo() {
  const card = document.getElementById('feishu-qr');
  if (!card) return;

  const showButton = document.getElementById('qr-show');
  const confirmButton = document.getElementById('qr-confirm');
  const resetButton = document.getElementById('qr-reset');
  const title = document.getElementById('qr-title');
  const description = document.getElementById('qr-description');
  const copy = card.querySelector('.qr-copy');
  copy?.setAttribute('aria-live', 'polite');

  let connectTimer = null;

  const states = {
    idle: {
      title: '先打开二维码',
      description: '点击按钮查看扫描状态。正式接入时，Ateam 会生成一次性授权二维码。',
      showHidden: false,
      confirmHidden: true,
      resetHidden: true,
      confirmDisabled: false,
      confirmText: '我已扫码授权',
    },
    qr: {
      title: '用飞书扫码',
      description: '在手机飞书中扫码并确认授权。演示二维码只打开飞书官网，不会创建应用。',
      showHidden: true,
      confirmHidden: false,
      resetHidden: false,
      confirmDisabled: false,
      confirmText: '我已扫码授权',
    },
    connecting: {
      title: '正在确认授权',
      description: 'Ateam 正在读取官方注册结果，并预填 Agent 名称、头像和权限。',
      showHidden: true,
      confirmHidden: false,
      resetHidden: true,
      confirmDisabled: true,
      confirmText: '验证中…',
    },
    connected: {
      title: '机器人已接入',
      description: '在飞书群里 @ Agent，消息会进入 Ateam 原话题，回复也会留在同一话题。',
      showHidden: true,
      confirmHidden: true,
      resetHidden: false,
      confirmDisabled: false,
      confirmText: '我已扫码授权',
    },
  };

  function setState(name) {
    const state = states[name];
    if (!state) return;
    card.dataset.state = name;
    title.textContent = state.title;
    description.textContent = state.description;
    showButton.hidden = state.showHidden;
    confirmButton.hidden = state.confirmHidden;
    resetButton.hidden = state.resetHidden;
    confirmButton.disabled = state.confirmDisabled;
    confirmButton.textContent = state.confirmText;
  }

  showButton.addEventListener('click', () => setState('qr'));
  confirmButton.addEventListener('click', () => {
    setState('connecting');
    connectTimer = setTimeout(() => setState('connected'), 1200);
  });
  resetButton.addEventListener('click', () => {
    clearTimeout(connectTimer);
    setState('idle');
  });

  setState('idle');
}

function setupBrowserShotTabs() {
  const tabs = [...document.querySelectorAll('[data-shot-tab]')];
  const panels = [...document.querySelectorAll('.browser-shot')];
  if (!tabs.length || !panels.length) return;

  function select(tabName) {
    for (const tab of tabs) {
      const selected = tab.dataset.shotTab === tabName;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
    }
    for (const panel of panels) {
      const active = panel.id === `shot-panel-${tabName}`;
      panel.hidden = !active;
      panel.classList.toggle('is-active', active);
    }
  }

  for (const tab of tabs) {
    tab.addEventListener('click', () => select(tab.dataset.shotTab));
    tab.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
      event.preventDefault();
      const index = tabs.indexOf(tab);
      const direction = event.key === 'ArrowRight' ? 1 : -1;
      const next = tabs[(index + direction + tabs.length) % tabs.length];
      next.focus();
      select(next.dataset.shotTab);
    });
  }

  select('task');
}

async function copyText(text) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.append(textarea);
  textarea.select();
  document.execCommand('copy');
  textarea.remove();
}

function setupCopyCommands() {
  for (const button of document.querySelectorAll('[data-copy-target]')) {
    button.addEventListener('click', async () => {
      const target = document.getElementById(button.dataset.copyTarget);
      const text = target?.textContent?.trim();
      if (!text) return;
      try {
        await copyText(text);
      } catch {
        return;
      }
      const original = button.textContent;
      button.textContent = '已复制';
      button.classList.add('is-copied');
      setTimeout(() => {
        button.textContent = original;
        button.classList.remove('is-copied');
      }, 1600);
    });
  }
}

function setupThreadPlayback() {
  const thread = document.querySelector('.feishu-thread');
  if (!thread || !('IntersectionObserver' in window)) return;
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;

  const observer = new IntersectionObserver(
    ([entry]) => {
      if (!entry.isIntersecting) return;
      thread.classList.add('is-playing');
      observer.disconnect();
    },
    { threshold: 0.35 },
  );
  observer.observe(thread);
}

setupFeishuQrDemo();
setupBrowserShotTabs();
setupCopyCommands();
setupThreadPlayback();
