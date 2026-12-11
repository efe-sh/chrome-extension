// Popup: connection code "port:token" (copied from efe settings).
const codeEl = document.getElementById('code');
const dot = document.getElementById('dot');
const detail = document.getElementById('detail');

const manual = document.getElementById('manual');
const useCode = document.getElementById('usecode');
let wantCode = false;

function show(status) {
  dot.classList.toggle('on', !!(status && status.connected));
  detail.textContent = status ? status.detail : '';
  // Connected by itself: the code isn't needed, so it is folded behind a link.
  const auto = !!(status && status.connected && status.auto);
  manual.hidden = auto && !wantCode;
  useCode.hidden = !auto || wantCode;
}

useCode.addEventListener('click', () => {
  wantCode = true; manual.hidden = false; useCode.hidden = true; codeEl.focus();
});

chrome.storage.local.get(['port', 'token', 'status']).then(({ port, token, status }) => {
  if (port && token) codeEl.value = `${port}:${token}`;
  show(status);
});

document.getElementById('save').addEventListener('click', async () => {
  const raw = codeEl.value.trim();
  const m = raw.match(/^(\d{2,5}):([A-Za-z0-9_-]{8,})$/);
  if (!m) { detail.textContent = 'the code must look like "port:token"'; return; }
  await chrome.storage.local.set({ port: Number(m[1]), token: m[2] });
  detail.textContent = 'connecting…';
  chrome.runtime.sendMessage({ type: 'reconnect' }, (s) => {
    setTimeout(() => chrome.runtime.sendMessage({ type: 'status' }, show), 800);
    if (s) show(s);
  });
});

// "Let Efe use this tab" / "Stop using this tab": the agent works in the tab open here.
const adoptBtn = document.getElementById('adopt');
const tabNote = document.getElementById('tabnote');

async function showTab() {
  const [here] = await chrome.tabs.query({ active: true, currentWindow: true });
  const { adopted } = await chrome.storage.local.get('adopted');
  const mine = here && adopted === here.id;
  adoptBtn.textContent = mine ? 'Stop using this tab' : 'Let Efe use this tab';
  tabNote.textContent = mine
    ? 'Efe works in this tab (with your session on this site).'
    : adopted ? 'Efe works in another of your tabs.' : '';
  return { here, mine };
}

adoptBtn.addEventListener('click', async () => {
  const { here, mine } = await showTab();
  if (!here) return;
  const reply = await chrome.runtime.sendMessage(mine ? { type: 'release' } : { type: 'adopt', tabId: here.id });
  if (reply && reply.err) tabNote.textContent = reply.err;
  showTab();
});

showTab();

// Efe's projects and agents: working and waiting ones first, each with what it does or
// its last request. A click shows that agent in Efe's desktop app (approvals are
// answered there, never here).
const agentsEl = document.getElementById('agents');

function ago(when) {
  const t = Date.parse(when);
  if (!t) return '';
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  return `${Math.round(h / 24)} d ago`;
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function agentRow(p, a) {
  const b = el('button', 'ag');
  b.type = 'button';
  const top = el('div', 'top');
  top.append(el('span', null, a.name));
  const st = a.waiting === 'approval' ? ['wait', 'needs your approval']
    : a.waiting === 'question' ? ['wait', 'asks you something']
    : a.busy ? ['busy', 'working'] : ['', a.when ? ago(a.when) : 'idle'];
  top.append(el('span', `st ${st[0]}`, st[1]));
  b.append(top);
  const sub = a.busy && a.now ? a.now : a.last;
  if (sub) b.append(el('div', 'sub', sub));
  b.title = 'Show in Efe';
  b.addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'open', project: p.id, agent: a.name }, () => window.close());
  });
  return b;
}

async function showAgents() {
  // The connection's state too: it may have come up after the popup opened.
  chrome.runtime.sendMessage({ type: 'status' }, (st) => { if (st) show(st) })
  const r = await chrome.runtime.sendMessage({ type: 'overview' }).catch(() => null);
  const projects = (r && r.projects) || [];
  agentsEl.replaceChildren();
  for (const p of projects) {
    if (!p.agents || !p.agents.length) continue;
    agentsEl.append(el('div', 'proj', p.name));
    for (const a of p.agents) agentsEl.append(agentRow(p, a));
  }
  agentsEl.hidden = !agentsEl.childElementCount;
}

showAgents();
setInterval(showAgents, 3000);
