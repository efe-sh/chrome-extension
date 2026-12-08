// efe Chrome extension — background service worker (MV3).
//
// Connects to the daemon via ws://127.0.0.1:<port>/ext; forwards the
// daemon's CDP commands to the efe tab via chrome.debugger and sends
// events back. The tab opens in its own (unfocused) window: the user's tabs
// are left alone and screenshots can be taken. Connection info (port, token)
// lives in chrome.storage.local; it is entered in the popup as a "connection code".
//
// Before obeying anything, the daemon must prove it knows the token (HMAC of
// this connection's nonce), and the extension proves it in turn; the token is
// never sent. A program listening on the port while Efe is closed is refused.
// Commands are carried out only in the extension's own tab.
//
// Protocol: README.md (github.com/efe-sh/chrome-extension); in Efe, the header
// of crates/daemon/src/ext.rs.

let ws = null;
let tabId = null;      // the efe tab
let windowId = null;   // its window
let attached = false;  // is chrome.debugger attached
let backoff = 1000;
let refused = false;   // the last connection failed the check
let status = { connected: false, detail: 'not connected' };

function setStatus(connected, detail) {
  status = { connected, detail };
  chrome.storage.local.set({ status });
}

async function config() {
  const { port, token } = await chrome.storage.local.get(['port', 'token']);
  return port && token ? { port, token } : null;
}

const enc = new TextEncoder();

function toHex(bytes) {
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function randomHex(n) {
  const a = new Uint8Array(n);
  crypto.getRandomValues(a);
  return toHex(a);
}

// HMAC-SHA256 of "efe-ext-<role>:<nonce>" under the token, in hex.
async function proof(token, role, nonce) {
  const key = await crypto.subtle.importKey('raw', enc.encode(token), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return toHex(await crypto.subtle.sign('HMAC', key, enc.encode(`efe-ext-${role}:${nonce}`)));
}

// Constant time: the time taken doesn't tell how much of a guess was right.
function sameText(a, b) {
  if (typeof a !== 'string' || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

async function connect() {
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
  const cfg = await config();
  if (!cfg) { setStatus(false, 'no connection code entered'); return; }
  const mine = randomHex(32);
  let trusted = false;
  let sock;
  try {
    sock = ws = new WebSocket(`ws://127.0.0.1:${cfg.port}/ext?v=2&n=${mine}`);
  } catch (e) {
    setStatus(false, String(e)); scheduleReconnect(); return;
  }
  sock.onopen = () => { setStatus(false, 'checking that this is Efe…'); };
  // Messages are handled one after another, so the check finishes before any command.
  let queue = Promise.resolve();
  sock.onmessage = (ev) => {
    queue = queue.then(async () => {
      const msg = JSON.parse(ev.data);
      if (trusted) return handle(msg);
      if (msg.auth === 'server' && sameText(msg.proof, await proof(cfg.token, 'server', mine))) {
        trusted = true;
        backoff = 1000;
        sock.send(JSON.stringify({ auth: 'client', proof: await proof(cfg.token, 'client', String(msg.nonce)) }));
        setStatus(true, `daemon :${cfg.port}`);
        send({ event: 'hello', info: `efe extension ${chrome.runtime.getManifest().version} · ${navigator.userAgent.match(/(Chrome|Edg)\/[\d.]+/)?.[0] || 'Chrome'}` });
      } else {
        refused = true;
        sock.close();
      }
    }).catch(() => {});
  };
  sock.onclose = () => {
    setStatus(false, refused
      ? 'refused: this is not your Efe (the code is stale, or another program uses that port)'
      : 'daemon is down or the code is stale');
    refused = false;
    if (ws === sock) ws = null;
    scheduleReconnect();
  };
  sock.onerror = () => { /* onclose follows */ };
}

function scheduleReconnect() {
  setTimeout(connect, backoff);
  backoff = Math.min(backoff * 2, 15000);
}

function send(obj) {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
}

async function handle(msg) {
  if (msg.cmd === 'ping') return; // stay awake
  const id = msg.id;
  try {
    const ok = await run(msg);
    send({ id, ok: ok === undefined ? {} : ok });
  } catch (e) {
    send({ id, err: (e && e.message) || String(e) });
  }
}

async function run(msg) {
  switch (msg.cmd) {
    case 'ensure_tab': return ensureTab(msg.create !== false);
    case 'cdp': {
      const id = own(msg.tabId);
      await ensureAttached(id);
      return chrome.debugger.sendCommand({ tabId: id }, msg.method, msg.params || {});
    }
    case 'capture': {
      // The visible tab in the background window; fallback when the debugger can't capture.
      const tab = await chrome.tabs.get(own(msg.tabId));
      const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'jpeg', quality: 55 });
      return { jpeg: dataUrl.split(',')[1] || '' };
    }
    case 'focus': {
      const id = own(msg.tabId);
      const tab = await chrome.tabs.get(id);
      await chrome.windows.update(tab.windowId, { focused: true });
      await chrome.tabs.update(id, { active: true });
      return {};
    }
    case 'close_tab': {
      if (tabId == null || msg.tabId !== tabId) return {}; // already gone, or not ours
      await detach(msg.tabId);
      try { await chrome.tabs.remove(msg.tabId); } catch (_) {}
      if (msg.tabId === tabId) { tabId = null; windowId = null; }
      return {};
    }
    default: throw new Error('unknown command: ' + msg.cmd);
  }
}

// Commands are carried out only in the tab this extension opened itself.
function own(id) {
  if (tabId == null || id !== tabId) throw new Error('not the efe tab');
  return id;
}

async function tabExists(id) {
  try { await chrome.tabs.get(id); return true; } catch (_) { return false; }
}

async function ensureTab(create) {
  if (tabId != null && await tabExists(tabId)) {
    await ensureAttached(tabId);
    return { tabId };
  }
  tabId = null; attached = false;
  if (!create) throw new Error('efe tab is closed; reopen it with browser_navigate');
  // Its own unfocused window: the window the user is working in is not disturbed.
  const win = await chrome.windows.create({ url: 'about:blank', focused: false, width: 1280, height: 900, type: 'normal' });
  windowId = win.id;
  tabId = win.tabs && win.tabs[0] ? win.tabs[0].id : (await chrome.tabs.query({ windowId }))[0].id;
  await ensureAttached(tabId);
  return { tabId };
}

async function ensureAttached(id) {
  if (attached && id === tabId) return;
  try {
    await chrome.debugger.attach({ tabId: id }, '1.3');
  } catch (e) {
    // "Another debugger is already attached" → that's us already
    if (!/already attached/i.test(String(e && e.message))) throw e;
  }
  attached = true;
}

async function detach(id) {
  try { await chrome.debugger.detach({ tabId: id }); } catch (_) {}
  if (id === tabId) attached = false;
}

chrome.debugger.onEvent.addListener((source, method, params) => {
  if (source.tabId == null || source.tabId !== tabId) return;
  send({ event: 'cdp', tabId: source.tabId, method, params: params || {} });
});

chrome.debugger.onDetach.addListener((source) => {
  if (source.tabId === tabId) attached = false;
  send({ event: 'detached', tabId: source.tabId });
});

chrome.tabs.onRemoved.addListener((id) => {
  if (id === tabId) { tabId = null; attached = false; send({ event: 'detached', tabId: id }); }
});

// Reconnect when the popup says "connect" or the code changes.
chrome.runtime.onMessage.addListener((m, _s, reply) => {
  if (m && m.type === 'reconnect') {
    if (ws) { try { ws.close(); } catch (_) {} ws = null; }
    backoff = 1000;
    connect().then(() => reply(status));
    return true;
  }
  if (m && m.type === 'status') { reply(status); return true; }
  return false;
});

// Refresh the connection when the service worker sleeps and wakes up.
chrome.alarms.create('efe-keepalive', { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener(() => { connect(); });
chrome.runtime.onStartup.addListener(() => { connect(); });
chrome.runtime.onInstalled.addListener(() => { connect(); });
connect();
