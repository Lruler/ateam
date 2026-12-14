'use strict';

document.documentElement.classList.add('js');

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

setupBrowserShotTabs();
