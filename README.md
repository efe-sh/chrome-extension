<p align="center">
  <a href="https://efe.sh"><img src="docs/efe-logo.png" width="120" alt="Efe"></a>
</p>

<p align="center">
  <a href="https://efe.sh">efe.sh</a> · <a href="#install">install</a> · <a href="#connect">connect</a> · <a href="#how-it-works">how it works</a>
</p>

# Efe Chrome Local

The Chrome extension of [Efe](https://efe.sh), a local workspace that runs coding agents on your computer.

## How it works

![Efe is here: an Efe agent searches the Mihu developer docs, reads them and clicks through](docs/efe-is-here.gif)

Ask an Efe agent to look something up, and it works in a real Chrome tab while you watch. **Efe is here**: while the agent works, the page shows a red frame and an "Efe is here" badge, and Efe's cursor glides to each thing it clicks or types into, with a label saying what it does. Above, the agent searches Mihu's developer docs for a voice integration, reads the page and clicks through to the quickstart and authentication guides.

With this extension, Efe's agents browse in **your own Chrome**, with the sessions you are already signed in to: an admin dashboard, a staging site, a page behind your company login. Without it, Efe uses a separate Chrome in the background with its own empty profile, so the agent can't get past a sign-in page.

This repository is the open-source build of **Efe Chrome Local**, the same code as the [Chrome Web Store listing](https://chromewebstore.google.com/detail/efe-chrome-local/pebjkeaojdlelnlhfkolglndkaackbah). Install it from whichever you trust; both connect to Efe the same way. Install only one copy: two copies with the same connection code take the connection from each other.

The whole extension is the few files in this repository (about 340 lines of JavaScript). You can read all of it.

## Install

**From the Chrome Web Store:** the easiest way, and it updates itself: [Efe Chrome Local on the Chrome Web Store](https://chromewebstore.google.com/detail/efe-chrome-local/pebjkeaojdlelnlhfkolglndkaackbah) → **Add to Chrome**.

**From this repository:**

1. Download this repository (Code → Download ZIP, or a release) and unzip it.
2. Open `chrome://extensions` in Chrome.
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and pick the unzipped folder (the one with `manifest.json`).
5. Pin the extension: the puzzle icon in Chrome's toolbar → the pin next to Efe Chrome Local.

The Efe desktop app also carries this extension: Settings → search for "Chrome extension" → **Prepare the extension** writes the same files to `~/.efe/chrome-extension/` for Load unpacked.

An extension loaded this way doesn't update itself: download the new version and click ↻ on its card in `chrome://extensions`.

## Connect

With Efe 0.1.3 or newer, there is nothing to do: the extension (0.1.7 on) finds Efe on this computer by itself through Chrome's [native messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging), and the dot turns green within a few seconds. Efe registers itself with Chrome when it starts (as the host `sh.efe.chrome`), and only this extension may ask it: the Web Store copy, or a copy Efe wrote to `~/.efe/chrome-extension/` (Settings → Chrome extension). A copy loaded from anywhere else connects with the code:

1. Open Efe → Settings → search for "Chrome extension". It shows a **connection code** like `52314:aOix…`.
2. Click the extension's icon in Chrome's toolbar, paste the code and click **connect**.
3. The dot turns green and shows `daemon :<port>`.

The code is the port and access token of the Efe app on this computer. It changes when Efe restarts; paste the new one then.

## Your agents

With Efe 0.1.3 or newer, the extension's window (0.1.9 on) also lists Efe's projects and their agents: the ones waiting for your approval or answer first, then the ones working (with what they are doing), then the most recent (with their last request). Click one and the Efe app comes to the front with that agent open. Approvals are answered in Efe, never from the extension.

## Under the hood

```
 Efe agent ──tool call──▶ Efe app (127.0.0.1) ──WebSocket──▶ extension ──chrome.debugger──▶ its own tab
            ◀─ page text, ◀───────────────────── results, ◀─────────────── events ◀────────┘
               screenshot                       events
```

1. The agent calls one of Efe's browser tools: open a page, go back, read it, click, drag, type, scroll, run a script on the page, take a screenshot, or save a file from the page into the agent's project folder.
2. The Efe app turns that into [Chrome DevTools Protocol](https://chromedevtools.github.io/devtools-protocol/) commands and sends them to the extension over a WebSocket on `127.0.0.1`.
3. The extension opens **one tab in a separate, unfocused window** the first time it is needed, attaches `chrome.debugger` to that tab and runs the commands there. Your own windows and tabs are left alone, unless you hand one over (below).
4. Results and page events go back the same way. Efe shows the tab as a live view in its side panel; clicking the view brings the tab to the front.

### Efe is here

While the agent works in your Chrome, the page shows it, so you always know which tab is Efe's and what it is doing:

- a thin red frame around the page and an **"Efe is here"** badge at the top;
- Efe's cursor, a red arrow, gliding to each thing it clicks or each field it types into, pressing there, with a label (Clicking, Typing, Scrolling down).

None of it takes your clicks, and the agent doesn't read it as part of the page. It goes away a few seconds after the agent's last step. (Efe's own background Chrome shows none of this: nobody watches it, and its screenshots stay clean.)

The agent's tab also sits in a red **tab group** whose name says how it is going:

| Group | Meaning |
|---|---|
| **Efe ⏳** | The agent is working in this tab |
| **Efe ✓** | The agent finished its turn |
| **Efe ✕** | The agent's turn failed |

When a turn ends, the tab stays open where the agent left it and the extension lets go of it (Chrome's yellow debugger bar goes away). The agent's next step picks the same tab up again. A tab you handed over that is already in a group of your own stays in your group, and when you take it back it leaves Efe's group.

### Let Efe use this tab

To have the agent work in a tab you already have open (a page you are on, with what it shows right now), open that tab, click the extension's icon and press **Let Efe use this tab**. The agent's next step happens there. Press **Stop using this tab** to take it back. Efe never closes a tab you handed over; when it is done, it only lets go of it.

Chrome shows a yellow bar on that tab saying a debugger is attached: that is this extension. Closing the bar or the tab ends the session; the agent's next step opens a new tab.

The extension reconnects by itself when Efe restarts or Chrome suspends it (a 30-second alarm, backing off up to 15 seconds between tries).

### Protocol

JSON text frames on `ws://127.0.0.1:<port>/ext?v=2&n=<nonce>`.

**First, each side proves it knows the token, without sending it.** The token is the second half of the connection code; it never leaves the computer and never travels over the connection.

1. The extension connects with a fresh random nonce `n` (32 bytes, hex).
2. Efe answers `{"auth":"server","nonce":m,"proof":HMAC(token, "efe-ext-server:" + n)}`.
3. The extension checks the proof. If it is wrong, the extension closes the connection and obeys nothing: whatever answered on that port is not your Efe (for example, another program took the port while Efe was closed).
4. The extension answers `{"auth":"client","proof":HMAC(token, "efe-ext-client:" + m)}`, and Efe checks it the same way.

HMAC is HMAC-SHA256, written in hex, compared in constant time. Only then do commands flow:

From Efe to the extension:

| Message | What it does |
|---|---|
| `{"id":n,"cmd":"ensure_tab","create":true}` | Returns the extension's tab, opening it (in its own window) if needed: `{"tabId":t}` |
| `{"id":n,"cmd":"cdp","tabId":t,"method":"…","params":{…}}` | Runs a DevTools Protocol command in the tab |
| `{"id":n,"cmd":"capture","tabId":t}` | JPEG of the tab's visible area (fallback screenshot, through the debugger) |
| `{"id":n,"cmd":"focus","tabId":t}` | Brings the tab's window to the front |
| `{"id":n,"cmd":"status","tabId":t,"state":"working"\|"done"\|"failed","release":bool}` | Names the tab's group Efe ⏳ / Efe ✓ / Efe ✕; with `release` the debugger lets go and the tab stays (sent only to an extension whose hello lists `status`) |
| `{"id":n,"cmd":"close_tab","tabId":t}` | Detaches and closes the tab (a tab you handed over is only let go, never closed) |
| `{"cmd":"ping"}` | Keeps the service worker awake |

From the extension to Efe:

| Message | Meaning |
|---|---|
| `{"id":n,"ok":{…}}` / `{"id":n,"err":"…"}` | The answer to command `n` |
| `{"event":"cdp","tabId":t,"method":"…","params":{…}}` | A DevTools Protocol event from the tab |
| `{"event":"detached","tabId":t}` | The debugger was detached, the tab closed, or you handed over another tab or took yours back: Efe asks for the tab again (`ensure_tab`) at its next step |
| `{"event":"hello","info":"…","can":["replaced","status"]}` | Sent on connect: the extension and Chrome versions, and the commands it knows |

## Privacy and security

- It connects **only to `127.0.0.1`**, to the Efe app on the same computer. There is no Efe server in between, and the extension sends nothing anywhere else.
- Before it obeys anything, Efe has to prove it knows the extension's key (the connection code's token), and the extension proves it in turn. The key itself is never sent. A program that takes Efe's port while Efe is closed is refused. The key is the extension's own: it can't be used to control Efe.
- It carries out commands only in the one tab it opened itself, in its own window, or in the one tab you handed over with **Let Efe use this tab**. A command for any other tab is refused.
- The list of agents holds names, states and a short line of text (what an agent does, its last request): no file contents, no secrets. It comes from Efe on this computer and stays in the extension's window.
- No analytics, no advertising, no remote code.
- What the agent reads from a page (its text, a screenshot) goes to the Efe app, which gives it to the agent you chose there. That agent sends it to its own model provider, like the rest of what you ask it to work on.

Efe's privacy policy: <https://efe.sh/en/privacy>.

### Permissions

When you install it, Chrome warns that the extension can **"Access the page debugger backend"**. That is what the `debugger` permission allows in principle, and it is why the extension is small and public: you can check what it really does.

What it does with it:

- It opens **one tab of its own**, in a separate window, and drives only that tab, or the one tab you hand over. It refuses commands for any other tab, so it can't reach the tabs you work in.
- In that tab, the agent can do what you could do there yourself, with your sign-ins: open pages, read them, click, type, run a script. Through the debugger it can also see that tab's data, such as the cookies of the site open in it.
- It does **not** read your history, bookmarks, saved passwords, downloads, other extensions or your other tabs' addresses, and it has no permission to.
- It does nothing until Efe on this computer has proven it knows the key, and only when Efe asks.

| Permission | Why |
|---|---|
| `debugger` | To drive the agent's tab through the DevTools Protocol: navigate, read, click, type, scroll, run a script, screenshot, and show that Efe is there. It is attached only to the agent's tab. |
| `tabGroups` | To put the agent's tab in a red group named with its state (Efe ⏳ / Efe ✓ / Efe ✕). Only that group is named; your other groups are never read or changed. |
| `storage` | To keep the connection code, the connection status shown in the popup, and which tab you handed over. |
| `nativeMessaging` | To ask Efe on this computer for its port and the extension's key, so no code has to be pasted. Chrome starts only the `efe` program Efe registered, and only for this extension. |
| `alarms` | To wake up every 30 seconds and reconnect to Efe after Chrome suspends the extension or Efe restarts. |

Since 0.1.4 it asks for no `tabs` permission and no host permissions (`<all_urls>`): opening, finding, focusing and closing its own tab needs neither, and the debugger works on any site without them.

## Files

| File | What it is |
|---|---|
| `manifest.json` | Manifest V3 |
| `background.js` | The service worker: the WebSocket to Efe, the tab, `chrome.debugger` |
| `popup.html`, `popup.js` | The toolbar popup: connection code, status, Let Efe use this tab |
| `icons/` | Icons |
| `docs/` | The logo and the demo GIF in this README |

## License

[MIT](LICENSE)
