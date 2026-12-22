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
// Commands are carried out only in the extension's own tab, or in the one tab the user
// handed over from the popup ("Let Efe use this tab"); that tab is never closed by Efe.
//
// If another Efe extension in this Chrome (the store's Efe and Efe Chrome Local
// hold the same code) connects, Efe tells this one it was replaced; it then
// stands by instead of reconnecting, until "connect" in its popup is pressed.
//
// Protocol: README.md (github.com/efe-sh/chrome-extension); in Efe, the header
// of crates/daemon/src/ext.rs.

let ws = null;
let tabId = null;      // the efe tab
let windowId = null;   // its window
let attached = false;  // is chrome.debugger attached
let adopted = false;   // the efe tab is one of the user's, handed over from the popup
let groupId = null;    // the "Efe" tab group the efe tab is in (its status in the title)
let backoff = 1000;
let refused = false;   // the last connection failed the check
const STANDBY = 'another Efe extension in this Chrome is connected; press connect to use this one';
let status = { connected: false, detail: 'not connected' };

function setStatus(connected, detail, auto = false) {
  status = { connected, detail, auto };
  chrome.storage.local.set({ status });
}

// Efe 0.1.3 on registers itself with Chrome as a native messaging host: it tells this
// extension its port and token, so no code has to be pasted. A code entered in the
// popup is used when Efe can't be asked (an older Efe, or Efe on another computer).
const NATIVE_HOST = 'sh.efe.chrome';

function askEfe() {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendNativeMessage(NATIVE_HOST, { type: 'connect' }, (r) => {
        if (chrome.runtime.lastError || !r || !r.port || !r.token) resolve(null);
        else resolve({ port: r.port, token: r.token, auto: true });
      });
    } catch (e) {
      resolve(null);
    }
  });
}

async function config() {
  const asked = await askEfe();
  if (asked) return asked;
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
  // Replaced by another extension: stay off until the user presses connect here.
  if ((await chrome.storage.local.get('standby')).standby) { setStatus(false, STANDBY); return; }
  const cfg = await config();
  if (!cfg) { setStatus(false, 'Efe was not found: start Efe, or paste its connection code'); scheduleReconnect(); return; }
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
      if (trusted) {
        if (msg.cmd !== 'replaced') return handle(msg);
        if (ws !== sock) return; // an old connection of ours, already left
        await chrome.storage.local.set({ standby: true });
        sock.close();
        return;
      }
      if (msg.auth === 'server' && sameText(msg.proof, await proof(cfg.token, 'server', mine))) {
        trusted = true;
        backoff = 1000;
        sock.send(JSON.stringify({ auth: 'client', proof: await proof(cfg.token, 'client', String(msg.nonce)) }));
        setStatus(true, cfg.auto ? `connected to Efe by itself (:${cfg.port})` : `daemon :${cfg.port}`, !!cfg.auto);
        send({ event: 'hello', can: ['replaced', 'status'], info: `efe extension ${chrome.runtime.getManifest().version} · ${navigator.userAgent.match(/(Chrome|Edg)\/[\d.]+/)?.[0] || 'Chrome'}` });
      } else {
        refused = true;
        sock.close();
      }
    }).catch(() => {});
  };
  sock.onclose = async () => {
    if (ws !== sock) return; // a newer connection of ours took its place
    ws = null;
    if ((await chrome.storage.local.get('standby')).standby) { setStatus(false, STANDBY); return; }
    setStatus(false, refused
      ? 'refused: this is not your Efe (the code is stale, or another program uses that port)'
      : 'daemon is down or the code is stale');
    refused = false;
    scheduleReconnect();
  };
  sock.onerror = () => { /* onclose follows */ };
}

function scheduleReconnect() {
  setTimeout(connect, backoff);
  backoff = Math.min(backoff * 2, 15000);
}

// The popup's list of agents (Efe 0.1.3 on): asked from Efe, answered by its `overview`.
// An older Efe doesn't answer; the popup then shows no list.
const overviewWait = new Map();
let overviewReq = 0;

function overview() {
  return new Promise((resolve) => {
    if (!ws || ws.readyState !== WebSocket.OPEN || !status.connected) { resolve(null); return; }
    const req = ++overviewReq;
    overviewWait.set(req, resolve);
    send({ event: 'overview', req });
    setTimeout(() => { if (overviewWait.delete(req)) resolve(null); }, 3000);
  });
}

function send(obj) {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
}

async function handle(msg) {
  if (msg.cmd === 'ping') return; // stay awake
  if (msg.cmd === 'overview') { const w = overviewWait.get(msg.req); if (w) { overviewWait.delete(msg.req); w(msg); } return; }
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
      // Fallback when the debugger can't capture (a tab not shown in its window): show it
      // in the extension's own window (the user's windows and focus are left alone) and
      // capture again through the debugger. No host permission needed for this
      // (captureVisibleTab would need <all_urls>, which the store asked us to drop).
      const id = own(msg.tabId);
      await chrome.tabs.update(id, { active: true });
      await ensureAttached(id);
      const shot = await chrome.debugger.sendCommand({ tabId: id }, 'Page.captureScreenshot', { format: 'jpeg', quality: 55 });
      return { jpeg: shot.data || '' };
    }
    case 'focus': {
      const id = own(msg.tabId);
      const tab = await chrome.tabs.get(id);
      await chrome.windows.update(tab.windowId, { focused: true });
      await chrome.tabs.update(id, { active: true });
      return {};
    }
    case 'status': {
      // Efe's tab group shows what the agent is doing: Efe ⏳ / Efe ✓ / Efe ✕. At the end
      // of a turn Efe lets go of the debugger (the yellow bar goes) and the tab stays,
      // so you can see where the agent ended; its next step picks the tab up again.
      const id = own(msg.tabId);
      await showStatus(id, msg.state);
      if (msg.release) await detach(id);
      return {};
    }
    case 'close_tab': {
      if (tabId == null || msg.tabId !== tabId) return {}; // already gone, or not ours
      await detach(msg.tabId);
      // The user's own tab stays open: Efe only lets go of it.
      if (adopted) { await ungroup(msg.tabId); await release(); return {}; }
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

const STATUS = { working: 'Efe ⏳', done: 'Efe ✓', failed: 'Efe ✕' };

// Puts the efe tab in a red "Efe" tab group titled with its status. A tab of yours that
// is already in a group of your own stays there (the group isn't renamed).
async function showStatus(id, state) {
  const title = STATUS[state];
  if (!title) return;
  try {
    const tab = await chrome.tabs.get(id);
    let g = tab.groupId;
    if (g == null || g === -1) {
      g = await chrome.tabs.group({ tabIds: id, createProperties: { windowId: tab.windowId } });
    } else if (g !== groupId) {
      return;
    }
    groupId = g;
    await chrome.tabGroups.update(g, { title, color: 'red' });
  } catch (_) { /* a group can't be made (e.g. a popup window): no status, nothing else changes */ }
}

// Takes your tab out of Efe's group when Efe lets go of it.
async function ungroup(id) {
  try {
    const tab = await chrome.tabs.get(id);
    if (groupId != null && tab.groupId === groupId) await chrome.tabs.ungroup(id);
  } catch (_) {}
  groupId = null;
}

async function tabExists(id) {
  try { await chrome.tabs.get(id); return true; } catch (_) { return false; }
}

async function ensureTab(create) {
  if (tabId != null && await tabExists(tabId)) {
    await ensureAttached(tabId);
    return { tabId };
  }
  tabId = null; attached = false; adopted = false;
  chrome.storage.local.remove('adopted');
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

// `reason` says who ended it: "canceled_by_user" is Cancel on Chrome's "started debugging" bar
// (Efe then stops watching instead of attaching again), "target_closed" the tab going away.
chrome.debugger.onDetach.addListener((source, reason) => {
  if (source.tabId === tabId) attached = false;
  send({ event: 'detached', tabId: source.tabId, reason: String(reason || '') });
});

chrome.tabs.onRemoved.addListener((id) => {
  if (id === tabId) {
    tabId = null; attached = false; adopted = false;
    chrome.storage.local.remove('adopted');
    send({ event: 'detached', tabId: id });
  }
});

// "Let Efe use this tab" (the popup, a click of the user's): the agent works in that tab,
// with what it shows, instead of its own window. The tab Efe had is let go (closed if it
// was Efe's own window's); Efe picks the new one up at its next step.
async function adopt(id) {
  const old = tabId;
  const oldWasOurs = old != null && !adopted;
  if (old != null && old !== id) {
    await detach(old);
    if (oldWasOurs) { try { await chrome.tabs.remove(old); } catch (_) {} }
  }
  const tab = await chrome.tabs.get(id);
  tabId = id; windowId = tab.windowId; adopted = true; attached = false;
  await ensureAttached(id);
  await chrome.storage.local.set({ adopted: id });
  if (old != null && old !== id) send({ event: 'detached', tabId: old });
}

// "Stop using this tab": the debugger lets go; the tab stays as it is (out of Efe's group).
async function release() {
  const old = tabId;
  if (old != null) { await detach(old); await ungroup(old); }
  tabId = null; windowId = null; attached = false; adopted = false;
  await chrome.storage.local.remove('adopted');
  if (old != null) send({ event: 'detached', tabId: old });
}

// Reconnect when the popup says "connect" or the code changes.
chrome.runtime.onMessage.addListener((m, _s, reply) => {
  if (m && m.type === 'reconnect') {
    if (ws) { try { ws.close(); } catch (_) {} ws = null; }
    backoff = 1000;
    // Pressing connect here takes the connection back from another extension.
    chrome.storage.local.remove('standby').then(connect).then(() => reply(status));
    return true;
  }
  if (m && m.type === 'status') { reply(status); return true; }
  if (m && m.type === 'adopt' && Number.isInteger(m.tabId)) {
    adopt(m.tabId).then(() => reply({ ok: true }), (e) => reply({ err: String((e && e.message) || e) }));
    return true;
  }
  if (m && m.type === 'release') { release().then(() => reply({ ok: true })); return true; }
  if (m && m.type === 'overview') { overview().then(reply); return true; }
  // A click in the popup's list: Efe's desktop app shows that agent.
  if (m && m.type === 'open' && typeof m.project === 'string') {
    send({ event: 'open', project: m.project, agent: typeof m.agent === 'string' ? m.agent : '' });
    reply({ ok: true });
    return true;
  }
  return false;
});

// Refresh the connection when the service worker sleeps and wakes up.
chrome.alarms.create('efe-keepalive', { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener(() => { connect(); });
chrome.runtime.onStartup.addListener(() => { connect(); });
chrome.runtime.onInstalled.addListener(() => { connect(); });
connect();
