const HOST = 'internal.maestro.browser';
const tabCommands = new Set([
  'Page.captureScreenshot',
  'Runtime.evaluate',
  'Input.dispatchKeyEvent',
  'Input.dispatchMouseEvent',
  'Input.insertText',
]);
let port;
let pending = Promise.resolve();
let detaching = Promise.resolve();
let active;
let revision = 0;

function showStatus(connected, error = '') {
  void chrome.action.setBadgeText({ text: connected ? 'ON' : error ? '!' : '' });
  void chrome.action.setTitle({
    title: connected ? 'Disconnect Ateam from Chrome' : error || 'Connect Ateam to Chrome',
  });
}

function detach(targetId) {
  const previous = active;
  if (targetId && previous?.targetId !== targetId) return detaching;
  active = undefined;
  if (previous?.attaching) {
    detaching = previous.attaching
      .then(() => chrome.debugger.detach({ tabId: previous.tabId }))
      .catch(() => {});
  }
  return detaching;
}

async function targets() {
  return (await chrome.debugger.getTargets())
    .filter(({ tabId, type }) => tabId !== undefined && type === 'page')
    .map(({ id, tabId, type, title, url, attached }) => ({
      targetId: id,
      tabId,
      type,
      title: title || '',
      url: url || '',
      attached,
      canAccessOpener: false,
    }));
}

async function targetInfo(targetId) {
  const target = (await targets()).find((entry) => entry.targetId === targetId);
  if (!target) throw new Error('The selected Chrome tab is gone. Select or open another tab.');
  return target;
}

function pageUrl(input) {
  const url = new URL(input);
  if (url.protocol === 'http:' || url.protocol === 'https:' || url.href === 'about:blank') {
    return url.href;
  }
  throw new Error('Ateam can navigate to HTTP or HTTPS pages.');
}

async function createTab(url, connection, current) {
  const destination = pageUrl(url);
  const tab = await chrome.tabs.create({ url: destination, active: false });
  try {
    const target = await waitForTab(tab.id, destination);
    if (port !== connection || current !== revision)
      throw new Error('Ateam operation was canceled.');
    return { targetId: target.targetId };
  } catch (error) {
    await chrome.tabs.remove(tab.id).catch(() => {});
    throw error;
  }
}

async function waitForTab(tabId, destination, previousUrl) {
  const deadline = Date.now() + 15_000;
  do {
    const target = (await targets()).find((entry) => entry.tabId === tabId);
    const tab = await chrome.tabs.get(tabId);
    if (
      target?.url &&
      tab.status === 'complete' &&
      (target.url === destination || (target.url !== 'about:blank' && target.url !== previousUrl))
    ) {
      return target;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  } while (Date.now() < deadline);
  throw new Error('Chrome did not commit the tab navigation. Check the page and retry.');
}

async function handle({ method, params = {}, sessionId }, connection) {
  switch (method) {
    case 'Browser.getVersion':
      return { protocolVersion: '1.3', userAgent: navigator.userAgent };
    case 'Target.getTargets':
      return { targetInfos: await targets() };
    case 'Target.getTargetInfo':
      return { targetInfo: await targetInfo(params.targetId) };
    case 'Target.createTarget':
      return createTab(params.url || 'about:blank', connection, revision);
    case 'Target.attachToTarget': {
      const current = revision;
      const { tabId, targetId } = await targetInfo(params.targetId);
      if (port !== connection || current !== revision) {
        throw new Error('Ateam disconnected from Chrome.');
      }
      if (active?.targetId !== targetId) {
        await detach();
        if (port !== connection || current !== revision) {
          throw new Error('Ateam disconnected from Chrome.');
        }
        active = { tabId, targetId, sessionId: crypto.randomUUID() };
      }
      return { sessionId: active.sessionId };
    }
    case 'Target.detachFromTarget':
      if (
        active &&
        (active.targetId === params.targetId || active.sessionId === params.sessionId)
      ) {
        await detach();
      }
      return {};
    case 'Target.closeTarget': {
      const current = revision;
      const { tabId } = await targetInfo(params.targetId);
      if (port !== connection || current !== revision)
        throw new Error('Ateam operation was canceled.');
      if (active?.tabId === tabId) await detach();
      if (port !== connection || current !== revision)
        throw new Error('Ateam operation was canceled.');
      await chrome.tabs.remove(tabId);
      return { success: true };
    }
  }

  const tab = active;
  if (!tab || tab.sessionId !== sessionId)
    throw new Error('The selected tab is no longer attached.');
  // The harness removes its title marker on tab switch. Ateam disables that marker.
  if (
    method === 'Runtime.evaluate' &&
    params.expression ===
      "if(document.title.startsWith('🐴 '))document.title=document.title.slice(3)"
  ) {
    return { result: { type: 'undefined' } };
  }
  if (method === 'Page.navigate') {
    const destination = pageUrl(params.url);
    const previous = await targetInfo(tab.targetId);
    if (active !== tab || port !== connection) throw new Error('Ateam disconnected from Chrome.');
    if (!tab.attached || previous.url === 'about:blank') {
      await chrome.tabs.update(tab.tabId, { url: destination });
      await waitForTab(tab.tabId, destination, previous.url);
      return {};
    }
    const result = await chrome.debugger.sendCommand({ tabId: tab.tabId }, method, {
      url: destination,
    });
    if (result.errorText) throw new Error(result.errorText);
    return result;
  }
  if (/^(Page|DOM|Runtime|Network)\.(enable|disable)$/.test(method)) {
    // Browser Harness enables these on attach. The exposed tools only need
    // Page events for native dialogs, and otherwise use command responses.
    return {};
  }
  if (!tabCommands.has(method)) throw new Error('Unsupported Chrome debugger command.');
  const debuggee = { tabId: tab.tabId };
  if (!tab.attached) {
    await detaching;
    if (active !== tab || port !== connection) throw new Error('Ateam disconnected from Chrome.');
    tab.attaching = chrome.debugger.attach(debuggee, '1.3');
    try {
      await tab.attaching;
    } catch (error) {
      tab.attaching = undefined;
      throw error;
    }
    if (active !== tab || port !== connection) throw new Error('Ateam disconnected from Chrome.');
    tab.attached = true;
    await chrome.debugger.sendCommand(debuggee, 'Page.enable');
  }
  if (active !== tab || port !== connection) throw new Error('Ateam disconnected from Chrome.');
  return (await chrome.debugger.sendCommand(debuggee, method, params)) ?? {};
}

function disconnect(connection, error = '') {
  if (port !== connection) return;
  port = undefined;
  connection.disconnect();
  revision++;
  pending = detach();
  showStatus(false, error);
}

chrome.action.onClicked.addListener(() => {
  if (port) {
    disconnect(port);
    return;
  }
  const connection = chrome.runtime.connectNative(HOST);
  port = connection;
  connection.onDisconnect.addListener(() => {
    disconnect(connection, chrome.runtime.lastError?.message || '');
  });
  connection.onMessage.addListener((message) => {
    if (port !== connection) return;
    if (message.ready) {
      showStatus(true);
      return;
    }
    if (typeof message.error === 'string' && message.id === undefined) {
      disconnect(connection, message.error);
      return;
    }
    if (message.reset) {
      revision++;
      pending = detach();
      return;
    }
    if (message.method === 'maestro.release') {
      if (!active || active.targetId === message.params.targetId) {
        revision++;
        pending = detach(message.params.targetId);
      }
      detaching
        .then(() => {
          if (port === connection) connection.postMessage({ id: message.id, result: {} });
        })
        .catch(() => disconnect(connection));
      return;
    }
    const current = revision;
    pending = pending
      .then(async () => {
        if (port !== connection) return;
        let response;
        try {
          if (current !== revision) throw new Error('Ateam operation was canceled.');
          response = { result: await handle(message, connection) };
        } catch (error) {
          response = { error: { code: -32000, message: error.message } };
        }
        if (port === connection) connection.postMessage({ id: message.id, ...response });
      })
      .catch(() => disconnect(connection));
  });
});

chrome.debugger.onEvent.addListener(({ tabId }, method, params) => {
  if (
    active?.tabId === tabId &&
    port &&
    (method === 'Page.javascriptDialogOpening' || method === 'Page.javascriptDialogClosed')
  ) {
    port.postMessage({ sessionId: active.sessionId, method, params });
  }
});

chrome.debugger.onDetach.addListener(({ tabId }, reason) => {
  if (active?.tabId !== tabId) return;
  active = undefined;
  if (reason === 'canceled_by_user' && port) disconnect(port);
});
