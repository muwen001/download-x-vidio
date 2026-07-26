// Content script: detect video tweets, inject a download button into each
// tweet's action bar (not a floating button — that collided with X's own
// Premium-gated download icon), and mirror background state into a small
// progress toast.

(() => {
  let lastUrl = location.href;
  let lastHasVideo = null;
  let toast;
  let toastTimer = null;  // auto-hide timer for done/error states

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
      chrome.runtime
        .sendMessage({ type: "DOWNLOAD_START", tweetUrl })
        .catch(() => {});
    });
    wrap.appendChild(btn);
    return wrap;
  }

  function injectTweetButtons() {
    const articles = document.querySelectorAll('article[data-testid="tweet"], article');
    articles.forEach((article) => {
      if (article.dataset.dxv) return;
      // Only inject on tweets with a /status/<id> permalink AND a video.
      const url = findTweetUrl(article);
      if (!url) return;
      const hasVideo = !!article.querySelector("video");
      if (!hasVideo) {
        // Not a video tweet — mark processed so we don't keep re-scanning.
        article.dataset.dxv = "1";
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
      const btn = document.querySelector(`.dxv-tweet-btn[data-url="${CSS.escape(s.tweetUrl)}"]`);
      if (btn) {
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
          setTimeout(() => {
            btn.classList.remove("dxv-done");
            btn.textContent = "⬇";
          }, 8000);
        } else if (s.status === "error") {
          btn.textContent = "!"; btn.classList.remove("dxv-busy");
          btn.classList.add("dxv-error"); btn.dataset.busy = "0";
          setTimeout(() => {
            btn.classList.remove("dxv-error");
            btn.textContent = "⬇";
          }, 8000);
        } else if (["ready", "idle"].includes(s.status)) {
          btn.textContent = "⬇"; btn.classList.remove("dxv-busy", "dxv-done", "dxv-error");
          btn.dataset.busy = "0";
        }
      }
    }
    // Update the toast. Auto-hide policy:
    //   starting/downloading: never auto-hide (progress must stay visible)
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
          `<button class="dxv-reveal" data-path="${encodeURIComponent(s.filepath || "")}">Show in Finder</button>`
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
      const path = decodeURIComponent(t.dataset.path || "");
      if (path) {
        chrome.runtime.sendMessage({ type: "REVEAL", filepath: path }).catch(() => {});
        hideToast();  // user got their action, dismiss the toast
      }
    } else if (t.classList.contains("dxv-close")) {
      hideToast();
    }
  });

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type !== "STATE") return;
    renderState(msg.state);
  });

  // ---- Report video status to background (for popup + badge) ----
  function reportVideoStatus() {
    const has = !!document.querySelector("video") && /\/status\/\d+/.test(location.href);
    if (has !== lastHasVideo || location.href !== lastUrl) {
      lastHasVideo = has;
      lastUrl = location.href;
      chrome.runtime
        .sendMessage({ type: "VIDEO_STATUS", hasVideo: has, tweetUrl: location.href })
        .catch(() => {});
    }
  }

  // ---- Throttled scan: inject buttons + report status ----
  let pending = false;
  let lastScan = 0;
  const SCAN_MIN_INTERVAL = 300; // ms

  function scheduleScan() {
    if (pending) return;
    pending = true;
    const wait = Math.max(0, SCAN_MIN_INTERVAL - (performance.now() - lastScan));
    setTimeout(() => {
      pending = false;
      lastScan = performance.now();
      scan();
    }, wait);
  }

  function scan() {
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
  const obs = new MutationObserver(scheduleScan);
  obs.observe(document.documentElement, { childList: true, subtree: true });
  setInterval(scan, 2500);
  scan();
})();
