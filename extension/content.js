// Content script: detect video tweets, inject a download button into each
// tweet's action bar (not a floating button — that collided with X's own
// Premium-gated download icon), and mirror background state into a small
// progress toast.

(() => {
  let lastUrl = location.href;
  let lastHasVideo = null;
  let toast;
  let toastTimer = null;  // auto-hide timer for done/error states
  let isOrphaned = false;
  let scanInterval = null;
  let obs = null;

  function clearToastTimer() {
    if (toastTimer) { clearTimeout(toastTimer); toastTimer = null; }
  }

  function scheduleToastHide(delay) {
    clearToastTimer();
    toastTimer = setTimeout(() => {
      if (toast) toast.hidden = true;
      toastTimer = null;
    }, delay);
  }

  function isContextValid() {
    return typeof chrome !== "undefined" && !!chrome.runtime?.id;
  }

  function cleanupOrphanScript() {
    if (isOrphaned) return;
    isOrphaned = true;
    clearToastTimer();
    if (scanInterval) { clearInterval(scanInterval); scanInterval = null; }
    if (obs) { obs.disconnect(); obs = null; }
    window.removeEventListener("popstate", scheduleScan);
    window.removeEventListener("dxv:urlchange", scheduleScan);
  }

  function safeSendMessage(msg) {
    if (isOrphaned || !isContextValid()) {
      cleanupOrphanScript();
      return Promise.resolve(null);
    }
    try {
      const p = chrome.runtime.sendMessage(msg);
      if (p && typeof p.catch === "function") {
        return p.catch((err) => {
          if (err?.message?.includes("Extension context invalidated")) {
            cleanupOrphanScript();
          }
        });
      }
      return Promise.resolve(null);
    } catch (e) {
      if (e?.message?.includes("Extension context invalidated")) {
        cleanupOrphanScript();
      }
      return Promise.resolve(null);
    }
  }

  // ---- Toast (single floating card for progress / done / error) ----
  function ensureToast() {
    if (toast) return;
    toast = document.createElement("div");
    toast.id = "dxv-toast";
    toast.hidden = true;
    document.documentElement.appendChild(toast);
  }

  function setToast(html) {
    ensureToast();
    toast.hidden = false;
    toast.innerHTML =
      '<div class="dxv-toast-row">' +
        '<span class="dxv-toast-msg">' + html + '</span>' +
        '<button class="dxv-close" title="Dismiss" aria-label="Dismiss">×</button>' +
      '</div>';
  }

  function hideToast() {
    clearToastTimer();
    if (toast) toast.hidden = true;
  }

  function shortPath(p) {
    if (!p) return "";
    const i = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
    return i >= 0 ? p.slice(i + 1) : p;
  }

  // ---- Tweet action-bar button injection ----
  // X's tweet DOM: <article data-testid="tweet"> ... <div role="group">
  // (the reply/retweet/like/share action bar). We append a small download
  // button to that group so it sits naturally in the tweet's UI and never
  // collides with X's own Premium-gated download icon (which lives inside
  // the video player, not in the action bar).
  function findActionBar(article) {
    // Prefer the last [role="group"] inside the tweet — that's the action
    // bar in current X markup. Fall back to a few alternatives.
    const groups = article.querySelectorAll('[role="group"]');
    if (groups.length) return groups[groups.length - 1];
    return article.querySelector('[data-testid="tweetButtonGroup"]')
        || article.querySelector('div.css-175oi2r > div[role="group"]');
  }

  function findTweetUrl(article) {
    // The permalink is an <a href*="/status/"> wrapping the <time> element.
    const link = article.querySelector('a[href*="/status/"]');
    if (!link) return null;
    try {
      const u = new URL(link.href, location.origin);
      return u.origin + u.pathname; // strip query, keep full path
    } catch {
      return link.href;
    }
  }

  function resetButton(btn) {
    btn.textContent = "⬇";
    btn.classList.remove("dxv-busy", "dxv-done", "dxv-error");
    btn.dataset.busy = "0";
  }

  function clearBtnTimers(btn) {
    for (const k of ["pendingTimer", "resetTimer"]) {
      if (btn.dataset[k]) {
        clearTimeout(Number(btn.dataset[k]));
        delete btn.dataset[k];
      }
    }
  }

  function makeButton(tweetUrl) {
    const wrap = document.createElement("div");
    wrap.className = "dxv-tweet-btn-wrap";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "dxv-tweet-btn";
    btn.title = "Download this video";
    btn.dataset.url = tweetUrl;
    btn.textContent = "⬇";
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (btn.dataset.busy === "1") return;
      btn.dataset.busy = "1";
      btn.classList.add("dxv-busy");
      btn.textContent = "⏳";
      safeSendMessage({ type: "DOWNLOAD_START", tweetUrl });
      // Fallback: if no STATE arrives for this tweet (e.g. another download
      // already owns this tab and the request is dropped), reset the button
      // so it doesn't stay stuck at ⏳. Cleared by renderState when real
      // state for this tweet arrives.
      btn.dataset.pendingTimer = String(setTimeout(() => {
        delete btn.dataset.pendingTimer;
        if (btn.dataset.busy === "1" &&
            !btn.classList.contains("dxv-done") &&
            !btn.classList.contains("dxv-error")) {
          resetButton(btn);
        }
      }, 2500));
    });
    wrap.appendChild(btn);
    return wrap;
  }

  function injectTweetButtons() {
    // Broad `article` is robust to X markup changes; findTweetUrl + the
    // video check below filter out non-tweet / non-video articles.
    const articles = document.querySelectorAll('article');
    articles.forEach((article) => {
      // "1" = fully processed (button injected). Articles without a video
      // yet get "novideo" so a later scan can pick them up once the video
      // element appears (lazy timelines / guest walls), without the button
      // ever being injected twice.
      if (article.dataset.dxv === "1") return;
      // Only inject on tweets with a /status/<id> permalink AND a video.
      const url = findTweetUrl(article);
      if (!url) return;
      const hasVideo = !!article.querySelector("video");
      if (!hasVideo) {
        // Not a video tweet (yet) — mark processed so we don't keep re-scanning.
        article.dataset.dxv = "novideo";
        return;
      }
      const bar = findActionBar(article);
      if (!bar) return;
      bar.appendChild(makeButton(url));
      article.dataset.dxv = "1";
    });
  }

  // ---- State rendering: update each tweet button + the toast ----
  function renderState(s) {
    s = s || {};
    // Update the per-tweet button matching this state's tweetUrl.
    if (s.tweetUrl) {
      const escapedUrl = (typeof CSS !== "undefined" && CSS.escape) ? CSS.escape(s.tweetUrl) : s.tweetUrl.replace(/(["\\])/g, '\\$1');
      const btn = document.querySelector(`.dxv-tweet-btn[data-url="${escapedUrl}"]`);
      if (btn) {
        // Clear any pending self-reset (from the click handler) and any prior
        // done/error auto-reset before applying the new state, so a stale
        // timer can't flip the button back to ⬇ mid-download.
        clearBtnTimers(btn);
        if (s.status === "starting") {
          btn.textContent = "⏳"; btn.classList.add("dxv-busy");
          btn.dataset.busy = "1";
        } else if (s.status === "downloading") {
          const pct = Math.round(s.percent || 0);
          btn.textContent = pct ? `${pct}` : "⏳";
          btn.classList.add("dxv-busy");
          btn.dataset.busy = "1";
        } else if (s.status === "done") {
          btn.textContent = "✓"; btn.classList.remove("dxv-busy");
          btn.classList.add("dxv-done"); btn.dataset.busy = "0";
          btn.dataset.resetTimer = String(setTimeout(() => {
            delete btn.dataset.resetTimer;
            btn.classList.remove("dxv-done");
            btn.textContent = "⬇";
          }, 8000));
        } else if (s.status === "error") {
          btn.textContent = "!"; btn.classList.remove("dxv-busy");
          btn.classList.add("dxv-error"); btn.dataset.busy = "0";
          btn.dataset.resetTimer = String(setTimeout(() => {
            delete btn.dataset.resetTimer;
            btn.classList.remove("dxv-error");
            btn.textContent = "⬇";
          }, 8000));
        } else if (["ready", "idle"].includes(s.status)) {
          resetButton(btn);
        }
      }
    }
    // Update the toast. Auto-hide policy:
    //   starting/downloading: never auto-hide (in-flight)
    //   done: hide after 8s (gives time to click "Show in Finder")
    //   error: hide after 5s
    //   ready/idle: hide immediately
    if (s.status === "starting") {
      clearToastTimer();
      setToast("Starting…");
    } else if (s.status === "downloading") {
      clearToastTimer();
      const retry = s.error ? ` <small>(${s.error})</small>` : "";
      setToast(
        `Downloading… ${Math.round(s.percent || 0)}% ` +
          `${s.speed || ""} ${s.eta ? "ETA " + s.eta : ""}`.trim() + retry
      );
    } else if (s.status === "done") {
      setToast(
        `✓ Saved: ${shortPath(s.filepath)} ` +
          `<button class="dxv-reveal" data-id="${encodeURIComponent(s.downloadId || "")}">Show in Finder</button>`
      );
      scheduleToastHide(8000);
    } else if (s.status === "error") {
      setToast(`✗ ${s.error || "Download failed"}`);
      scheduleToastHide(5000);
    } else if (["ready", "idle"].includes(s.status)) {
      hideToast();
    }
  }

  // Handle clicks inside the toast (event delegation):
  //   - dxv-reveal: "Show in Finder" button -> fire REVEAL, then hide toast
  //   - dxv-close:  dismiss button           -> just hide the toast
  document.addEventListener("click", (e) => {
    const t = e.target;
    if (!t || !t.classList) return;
    if (t.classList.contains("dxv-reveal")) {
      const id = decodeURIComponent(t.dataset.id || "");
      if (id !== "") {
        safeSendMessage({ type: "REVEAL", downloadId: Number(id) });
        hideToast();  // user got their action, dismiss the toast
      }
    } else if (t.classList.contains("dxv-close")) {
      hideToast();
    }
  });

  if (isContextValid()) {
    try {
      chrome.runtime.onMessage.addListener((msg) => {
        if (msg?.type !== "STATE") return;
        renderState(msg.state);
      });
    } catch {}
  }

  // ---- Report video status to background (for popup + badge) ----
  function reportVideoStatus() {
    const has = !!document.querySelector("video") && /\/status\/\d+/.test(location.href);
    if (has !== lastHasVideo || location.href !== lastUrl) {
      lastHasVideo = has;
      lastUrl = location.href;
      safeSendMessage({ type: "VIDEO_STATUS", hasVideo: has, tweetUrl: location.href });
    }
  }

  // ---- Throttled scan: inject buttons + report status ----
  let pending = false;
  let lastScan = 0;
  const SCAN_MIN_INTERVAL = 300; // ms

  function scheduleScan() {
    if (isOrphaned || pending) return;
    pending = true;
    const wait = Math.max(0, SCAN_MIN_INTERVAL - (performance.now() - lastScan));
    setTimeout(() => {
      pending = false;
      lastScan = performance.now();
      scan();
    }, wait);
  }

  function scan() {
    if (isOrphaned || !isContextValid()) {
      cleanupOrphanScript();
      return;
    }
    injectTweetButtons();
    reportVideoStatus();
  }

  // SPA navigation + dynamic video injection detection.
  ["pushState", "replaceState"].forEach((m) => {
    const orig = history[m];
    history[m] = function () {
      const r = orig.apply(this, arguments);
      window.dispatchEvent(new Event("dxv:urlchange"));
      return r;
    };
  });
  window.addEventListener("popstate", scheduleScan);
  window.addEventListener("dxv:urlchange", scheduleScan);
  obs = new MutationObserver(scheduleScan);
  obs.observe(document.documentElement, { childList: true, subtree: true });
  scanInterval = setInterval(scan, 2500);
  scan();
})();
