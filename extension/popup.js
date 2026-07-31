// Popup: read tab state, trigger downloads, edit + persist settings.

let tabId = null;

async function activeTab() {
  const [t] = await chrome.tabs.query({ active: true, currentWindow: true });
  return t;
}

async function refresh() {
  const t = await activeTab();
  tabId = t?.id ?? null;
  try {
    const s = await chrome.runtime.sendMessage({ type: "GET_STATE", tabId });
    render(s);
  } catch (e) {
    document.querySelector("#state").textContent = "Open the popup on an X tab.";
  }
}

function el(id) {
  return document.querySelector(id);
}

function render(s) {
  s = s || {};
  const state = el("#state");
  const dl = el("#download");
  const reveal = el("#reveal");
  const prog = el("#progress");
  const bar = el("#bar");
  const det = el("#detail");
  const actions = el("#actions");

  actions.hidden = false;

  if (s.status === "starting") {
    prog.hidden = true;
    state.textContent = "Starting…";
    dl.disabled = true;
    reveal.hidden = true;
    det.textContent = "";
  } else if (s.status === "downloading") {
    prog.hidden = false;
    bar.style.width = (s.percent || 0) + "%";
    state.textContent = `Downloading ${Math.round(s.percent || 0)}%`;
    det.textContent = [s.speed, s.eta ? "ETA " + s.eta : "", s.error]
      .filter(Boolean).join(" · ");
    dl.disabled = true;
    reveal.hidden = true;
  } else if (s.status === "done") {
    prog.hidden = true;
    state.textContent = "✓ Saved";
    det.textContent = s.filepath || "";
    dl.disabled = !s.hasVideo;
    reveal.hidden = !s.downloadId && !s.filepath;
  } else if (s.status === "error") {
    prog.hidden = true;
    state.textContent = "✗ Error";
    det.textContent = s.error || "";
    dl.disabled = !s.hasVideo;
    reveal.hidden = true;
  } else {
    prog.hidden = true;
    state.textContent = s.hasVideo ? "Video ready" : "No video on this page";
    det.textContent = "";
    dl.disabled = !s.hasVideo;
    reveal.hidden = true;
  }
}

el("#download").addEventListener("click", async () => {
  try {
    const s = await chrome.runtime.sendMessage({ type: "GET_STATE", tabId }).catch(() => {});
    if (s?.tweetUrl) chrome.runtime.sendMessage({ type: "DOWNLOAD_START", tweetUrl: s.tweetUrl }).catch(() => {});
  } catch {}
});

el("#reveal").addEventListener("click", async () => {
  try {
    const s = await chrome.runtime.sendMessage({ type: "GET_STATE", tabId }).catch(() => {});
    if (s?.downloadId != null) {
      const r = await chrome.runtime.sendMessage({ type: "REVEAL", downloadId: s.downloadId }).catch(() => {});
      if (!r?.ok) {
        const det = el("#detail");
        det.textContent = "Could not reveal: " + (r?.error || "unknown");
      }
    }
  } catch {}
});

try {
  chrome.runtime.onMessage.addListener((m) => {
    if (m?.type === "STATE" && (m.tabId == null || m.tabId === tabId)) render(m.state);
  });
} catch {}

// Poll as a fallback for STATE pushes; pause while the popup is hidden to
// avoid unnecessary work, and resume (forcing a refresh) when shown again.
let pollTimer = null;
function startPolling() {
  if (!pollTimer) pollTimer = setInterval(refresh, 5000);
}
function stopPolling() {
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") { refresh(); startPolling(); }
  else { stopPolling(); }
});

async function loadSettings() {
  try {
    const s = (await chrome.runtime.sendMessage({ type: "GET_SETTINGS" }).catch(() => {})) || {};
    el("#outdir").value = s.outdir || "";
    el("#template").value = s.template || "";
    el("#session").checked = !!s.useBrowserSession;
    el("#infojson").checked = !!s.writeInfoJson;
  } catch {}
}

el("#save").addEventListener("click", async () => {
  const settings = {
    outdir: el("#outdir").value.trim(),
    template: el("#template").value.trim(),
    useBrowserSession: el("#session").checked,
    writeInfoJson: el("#infojson").checked,
  };
  try {
    await chrome.runtime.sendMessage({ type: "SAVE_SETTINGS", settings }).catch(() => {});
  } catch {}
  const b = el("#save");
  b.textContent = "Saved ✓";
  setTimeout(() => (b.textContent = "Save settings"), 1200);
});

loadSettings();
refresh();
startPolling();
