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
