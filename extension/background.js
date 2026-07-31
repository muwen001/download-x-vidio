// Service worker (MV3): pure-frontend X video downloader.
import {
  sanitize, pickBestMp4, findBestVideoUrl,
  buildFilename, buildDownloadPath,
} from "./core.js";

//
// v1.0.0 removed the native-messaging host + yt-dlp entirely. Downloads now
// happen fully inside the browser:
//   1. Auth:  chrome.cookies session (ct0 + cookie header) + X public Bearer
//             token (extracted from the page's main.js bundle when possible,
//             with a known public app token as fallback).
//   2. Lookup: X v1.1 REST API statuses/show.json (primary) -> GraphQL
//              TweetResultByRestId (fallback, several known query IDs).
//   3. Download: chrome.downloads.download() on the best MP4 variant's CDN
//              URL; progress from chrome.downloads.onChanged.
//
// No native host, no install step, no manifest, no restart required, and
// moving the project folder can never break the host link again.

const DEFAULTS = {
  outdir: "~/Downloads/x-videos",
  template: "%(uploader)s_%(id)s", // no extension; .mp4 is appended
  useBrowserSession: true,         // use x.com session cookies for API calls
  writeInfoJson: true,             // save tweet JSON sidecar
};

// Public X app token (guest/app-level). Used as fallback when the page
// bundle extraction fails; sufficient for public tweets.
const PUBLIC_BEARER =
  "AAAAAAAAAAAAAAAAAAAAANRILgAAAAAAnNwIzUejRCOuH5E6I8xnZz4puTs%3D1Zv7ttfk8LF81IUq16cHjhLTvJu4FA33AGWWjCpTnA";

// Known query IDs for GraphQL TweetResultByRestId (rotates; try in order).
const GRAPHQL_QUERY_IDS = [
  "Xl6aG9OyOoSCMOKCDSAOhA",
  "0hWvDhmW8YQ-S_ib3azIrw",
  "V3vfsYzNfqlCTAyjp1BLUA",
  "DJS3BdhUhcaEpZ7B7irJDg",
];

const RETRYABLE_STATUS = new Set([429, 503]);

function dxvLog(...args) {
  try { console.log("[dxv]", ...args); } catch {}
}

// Per-tab download state (source of truth for content + popup).
const BUSY = new Set(["starting", "downloading"]);

// downloadId -> { tabId, requestId } so downloads.onChanged can route events.
const activeDownloads = new Map();

chrome.runtime.onInstalled.addListener(async () => {
  const { settings } = await chrome.storage.local.get("settings");
  if (!settings) await chrome.storage.local.set({ settings: DEFAULTS });
});

async function getTabState(tabId) {
  const key = "tab:" + tabId;
  const r = await chrome.storage.session.get(key);
  return (
    r[key] || {
      requestId: null,
      status: "idle",
      hasVideo: false,
      tweetUrl: "",
      percent: 0,
      speed: "",
      eta: "",
      filepath: "",
      downloadId: null,
      error: "",
    }
  );
}

async function setTabState(tabId, patch) {
  const key = "tab:" + tabId;
  const cur = await getTabState(tabId);
  const state = Object.assign(cur, patch);
  await chrome.storage.session.set({ [key]: state });
  try {
    chrome.tabs.sendMessage(tabId, { type: "STATE", tabId, state }).catch(() => {});
  } catch {}
  try {
    chrome.runtime.sendMessage({ type: "STATE", tabId, state }).catch(() => {});
  } catch {}
  return state;
}

function badgeFor(state) {
  if (!state.hasVideo && state.status === "idle") return "";
  if (state.status === "done") return "✓";
  if (state.status === "error") return "!";
  if (state.status === "starting") return "…";
  if (state.status === "downloading" && state.percent > 0)
    return String(Math.round(state.percent));
  return state.hasVideo ? "↓" : "";
}

async function activeTabId() {
  const [t] = await chrome.tabs.query({ active: true, currentWindow: true });
  return t?.id ?? 0;
}

// ---------------------------------------------------------------------------
// Auth: Bearer token + ct0 CSRF + session cookie header (via chrome.cookies).
// ---------------------------------------------------------------------------

let bearerToken = null;
let bearerFetchedAt = 0;

function getCookie(name) {
  return new Promise((resolve) => {
    chrome.cookies.get({ url: "https://x.com", name }, (c) => {
      if (c) return resolve(c.value);
      chrome.cookies.get({ url: "https://twitter.com", name }, (c2) => {
        resolve(c2?.value || null);
      });
    });
  });
}

function getAllCookies() {
  return new Promise((resolve) => {
    chrome.cookies.getAll({ url: "https://x.com" }, (cookies) => {
      const str = (cookies || []).map((c) => `${c.name}=${c.value}`).join("; ");
      resolve(str);
    });
  });
}

// Extract the real Bearer token from the page's main bundle. Refreshed at
// most once per hour; falls back to the public token if extraction fails.
async function extractBearerToken(tabId) {
  if (bearerToken && Date.now() - bearerFetchedAt < 60 * 60 * 1000) {
    return bearerToken;
  }
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: () =>
        Array.from(document.querySelectorAll("script[src]"))
          .map((s) => s.src)
          .filter((u) => u.includes(".js")),
    });
    const scriptUrls = results?.[0]?.result || [];
    const mainUrl = scriptUrls.find((u) => /main\.[a-f0-9]+/.test(u));
    if (mainUrl) {
      const resp = await fetch(mainUrl);
      const text = await resp.text();
      const m =
        text.match(/"Bearer (AAAAAAA[a-zA-Z0-9%_-]+)"/) ||
        text.match(/Bearer (AAAAAAA[a-zA-Z0-9%_-]+)/);
      if (m) bearerToken = m[1];
    }
  } catch (e) {
    dxvLog("bearer extraction failed:", e?.message || e);
  }
  if (!bearerToken) bearerToken = PUBLIC_BEARER;
  bearerFetchedAt = Date.now();
  return bearerToken;
}

async function refreshAuth(tabId) {
  const [bearer, ct0, cookieStr] = await Promise.all([
    extractBearerToken(tabId),
    getCookie("ct0"),
    getAllCookies(),
  ]);
  return {
    bearer,
    ct0,
    cookieStr,
    headers: {
      authorization: "Bearer " + bearer,
      "x-csrf-token": ct0 || "",
      "x-twitter-auth-type": "OAuth2Session",
      "x-twitter-active-user": "yes",
      "x-twitter-client-language": "en",
      cookie: cookieStr,
    },
  };
}

// ---------------------------------------------------------------------------
// Video URL lookup: v1.1 REST API primary, GraphQL fallback.
// ---------------------------------------------------------------------------

async function fetchWithRetry(url, headers) {
  let lastResp;
  for (let attempt = 0; attempt < 3; attempt++) {
    lastResp = await fetch(url, { headers });
    if (RETRYABLE_STATUS.has(lastResp.status)) {
      const wait = (attempt + 1) * 2000;
      dxvLog(`rate limited ${lastResp.status}, retry in ${wait / 1000}s`);
      await new Promise((r) => setTimeout(r, wait));
      continue;
    }
    break;
  }
  return lastResp;
}

async function getVideoUrlV1(tweetId, auth) {
  const url =
    `https://x.com/i/api/1.1/statuses/show.json?id=${tweetId}` +
    `&tweet_mode=extended&include_entities=true`;
  const resp = await fetchWithRetry(url, auth.headers);
  if (resp.status === 403) {
    return { ok: false, error: "Tweet is protected, deleted, or not accessible (403)" };
  }
  if (!resp.ok) {
    return { ok: false, error: `X API error ${resp.status}` };
  }
  const json = await resp.json();
  const media = json.extended_entities?.media || json.entities?.media || [];
  for (const m of media) {
    if (m.type === "video" || m.type === "animated_gif") {
      const videoUrl = pickBestMp4(m.video_info?.variants);
      if (videoUrl) {
        return { ok: true, videoUrl, tweet: json };
      }
    }
  }
  // No MP4 variant: check whether the tweet has media at all for a clearer
  // error, and fall through to GraphQL which may expose more variants.
  return { ok: false, error: "No MP4 variant in v1.1 response", tweet: json };
}

// Logged-out fallback: X's public syndication API works for public tweets
// without any cookies/Bearer (used by embedded-tweet widgets).
async function getVideoUrlSyndication(tweetId) {
  const url = `https://cdn.syndication.twimg.com/tweet-result?id=${tweetId}&lang=en&token=5`;
  try {
    const resp = await fetch(url);
    if (!resp.ok) return { ok: false, error: `Syndication API error ${resp.status}` };
    const json = await resp.json();
    const media = json?.mediaDetails || [];
    for (const m of media) {
      if (m.type === "video" || m.type === "animated_gif") {
        const videoUrl = pickBestMp4(m.video_info?.variants);
        if (videoUrl) return { ok: true, videoUrl, tweet: json };
      }
    }
    return { ok: false, error: "No MP4 variant in syndication response" };
  } catch (e) {
    return { ok: false, error: "Syndication API failed: " + (e?.message || e) };
  }
}

async function getVideoUrlGraphql(tweetId, auth) {
  const variables = encodeURIComponent(
    JSON.stringify({
      tweetId,
      withCommunity: false,
      includePromotedContent: false,
      withVoice: false,
    })
  );
  const features = encodeURIComponent(
    JSON.stringify({
      creator_subscriptions_tweet_preview_api_enabled: true,
      responsive_web_graphql_exclude_directive_enabled: true,
      verified_phone_label_enabled: false,
      responsive_web_graphql_timeline_navigation_enabled: true,
      responsive_web_graphql_skip_user_profile_image_extensions_enabled: false,
      communities_web_enable_tweet_community_results_fetch: true,
      c9s_tweet_anatomy_moderator_badge_enabled: true,
      articles_preview_enabled: true,
      responsive_web_edit_tweet_api_enabled: true,
      graphql_is_translatable_rweb_tweet_is_translatable_enabled: true,
      view_counts_everywhere_api_enabled: true,
      longform_notetweets_consumption_enabled: true,
      responsive_web_twitter_article_tweet_consumption_enabled: true,
      tweet_awards_web_tipping_enabled: false,
      creator_subscriptions_quote_tweet_preview_enabled: false,
      freedom_of_speech_not_reach_fetch_enabled: true,
      standardized_nudges_misinfo: true,
      tweet_with_visibility_results_prefer_gql_limited_actions_policy_enabled: true,
      rweb_video_timestamps_enabled: true,
      longform_notetweets_rich_text_read_enabled: true,
      longform_notetweets_inline_media_enabled: true,
      rweb_tipjar_consumption_enabled: true,
      responsive_web_enhance_cards_enabled: false,
    })
  );
  for (const qid of GRAPHQL_QUERY_IDS) {
    const url =
      `https://x.com/i/api/graphql/${qid}/TweetResultByRestId` +
      `?variables=${variables}&features=${features}`;
    try {
      const resp = await fetchWithRetry(url, auth.headers);
      if (!resp.ok) continue;
      const json = await resp.json();
      const videoUrl = findBestVideoUrl(json);
      if (videoUrl) return { ok: true, videoUrl, tweet: json };
    } catch (e) {
      dxvLog("graphql attempt failed:", qid, e?.message || e);
    }
  }
  return { ok: false, error: "GraphQL fallback found no video" };
}

async function getVideoUrl(tweetId, auth) {
  // 1. Logged-in v1.1 REST API (best metadata; needs session cookies).
  if (auth.headers.cookie) {
    const v1 = await getVideoUrlV1(tweetId, auth);
    if (v1.ok) return v1;
    dxvLog("v1.1 failed:", v1.error);
  }
  // 2. GraphQL fallback (also needs the session, but may expose variants
  //    the v1.1 response omitted).
  if (auth.headers.cookie) {
    const gq = await getVideoUrlGraphql(tweetId, auth);
    if (gq.ok) return gq;
    dxvLog("graphql failed:", gq.error);
  }
  // 3. Logged-out syndication fallback (public tweets only, no auth needed).
  const sy = await getVideoUrlSyndication(tweetId);
  if (sy.ok) return sy;
  return sy;
}

// ---------------------------------------------------------------------------
// Filename + download helpers
// ---------------------------------------------------------------------------

// Translate the user's outdir into a chrome.downloads filename (relative to
// the Downloads folder, or absolute when an absolute path was given).
function downloadFile(url, filename, outdir) {
  return new Promise((resolve) => {
    chrome.downloads.download(
      { url, filename: buildDownloadPath(outdir, filename), conflictAction: "uniquify" },
      (downloadId) => {
        if (chrome.runtime.lastError) {
          resolve({ ok: false, error: chrome.runtime.lastError.message });
        } else {
          resolve({ ok: true, downloadId });
        }
      }
    );
  });
}

function saveInfoJson(tweet, filename, outdir) {
  return new Promise((resolve) => {
    try {
      // data: URL avoids MV3 SW blob-lifetime issues with chrome.downloads.
      const json = JSON.stringify(tweet, null, 2);
      const b64 = btoa(unescape(encodeURIComponent(json))); // UTF-8 safe base64
      const url = `data:application/json;charset=utf-8;base64,${b64}`;
      chrome.downloads.download(
        {
          url,
          filename: buildDownloadPath(outdir, filename.replace(/\.mp4$/, ".info.json")),
          conflictAction: "uniquify",
        },
        () => {
          if (chrome.runtime.lastError) resolve({ ok: false });
          else resolve({ ok: true });
        }
      );
    } catch {
      resolve({ ok: false });
    }
  });
}

// ---------------------------------------------------------------------------
// Downloads progress routing (chrome.downloads.onChanged)
// ---------------------------------------------------------------------------

const speedWindow = new Map(); // downloadId -> [{t, bytes}]

chrome.downloads.onChanged.addListener((delta) => {
  const entry = activeDownloads.get(delta.id);
  if (!entry) return;
  const { tabId, requestId } = entry;

  if (delta.state?.current === "complete") {
    const filename = delta.filename || "";
    setTabState(tabId, {
      status: "done",
      filepath: filename,
      percent: 100,
      speed: "",
      eta: "",
      error: "",
    }).then(() => {
      try { chrome.action.setBadgeText({ tabId, text: "✓" }); } catch {}
    });
    activeDownloads.delete(delta.id);
    speedWindow.delete(delta.id);
    return;
  }

  if (delta.state?.current === "interrupted") {
    const err = delta.error?.current || "interrupted";
    setTabState(tabId, {
      status: "error",
      error: `Download interrupted (${err}). Try again.`,
    }).then(() => {
      try { chrome.action.setBadgeText({ tabId, text: "!" }); } catch {}
    });
    activeDownloads.delete(delta.id);
    speedWindow.delete(delta.id);
    return;
  }

  if (delta.bytesReceived && delta.totalBytes) {
    const received = delta.bytesReceived.current || delta.bytesReceived;
    const total = delta.totalBytes.current || delta.totalBytes;
    const percent = total > 0 ? (received / total) * 100 : 0;

    // Estimate speed from a small rolling window.
    const now = Date.now();
    let win = speedWindow.get(delta.id) || [];
    win.push({ t: now, bytes: received });
    win = win.filter((p) => now - p.t < 3000);
    speedWindow.set(delta.id, win);
    let speed = "";
    if (win.length >= 2) {
      const first = win[0], last = win[win.length - 1];
      const dt = (last.t - first.t) / 1000;
      if (dt > 0.3) {
        const bps = (last.bytes - first.bytes) / dt;
        speed = bps >= 1048576 ? (bps / 1048576).toFixed(1) + " MiB/s" :
                bps >= 1024 ? (bps / 1024).toFixed(0) + " KiB/s" : bps.toFixed(0) + " B/s";
      }
    }
    let eta = "";
    if (speed && /MiB/.test(speed)) {
      const mibps = parseFloat(speed) * 1048576;
      const remain = Math.max(0, total - received);
      const secs = mibps > 0 ? Math.ceil(remain / mibps) : 0;
      if (secs > 0) eta = `00:${String(secs).padStart(2, "0")}`;
    }

    setTabState(tabId, {
      status: "downloading",
      percent,
      speed,
      eta,
      error: "",
    }).then(() => {
      if (percent >= 1) {
        try { chrome.action.setBadgeText({ tabId, text: String(Math.round(percent)) }); } catch {}
      }
    });
  }
});

// ---------------------------------------------------------------------------
// Message routing
// ---------------------------------------------------------------------------

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    const tabId = sender.tab?.id ?? (await activeTabId());

    if (msg.type === "VIDEO_STATUS") {
      const cur = await getTabState(tabId);
      const busy = BUSY.has(cur.status);
      const patch = { hasVideo: msg.hasVideo, tweetUrl: msg.tweetUrl };
      if (!busy) patch.status = msg.hasVideo ? "ready" : "idle";
      const state = await setTabState(tabId, patch);
      try {
        chrome.action.setBadgeText({ tabId, text: badgeFor(state) });
        chrome.action.setBadgeBackgroundColor({ tabId, color: "#1d9bf0" });
      } catch {}
      sendResponse({ ok: true });

    } else if (msg.type === "GET_STATE") {
      const id = msg.tabId ?? (await activeTabId());
      sendResponse(await getTabState(id));

    } else if (msg.type === "DOWNLOAD_START") {
      sendResponse({ ok: true });
      startDownload(tabId, msg.tweetUrl).catch((e) => {
        dxvLog("startDownload threw:", e?.message || e);
      });

    } else if (msg.type === "REVEAL") {
      // Show the finished file in Finder via the downloads API.
      if (msg.downloadId != null) {
        try { chrome.downloads.show(msg.downloadId); sendResponse({ ok: true }); }
        catch (e) { sendResponse({ ok: false, error: e?.message || "show failed" }); }
      } else {
        sendResponse({ ok: false, error: "No download id (download not finished)" });
      }

    } else if (msg.type === "GET_SETTINGS") {
      const { settings } = await chrome.storage.local.get("settings");
      sendResponse(settings || DEFAULTS);

    } else if (msg.type === "SAVE_SETTINGS") {
      await chrome.storage.local.set({ settings: msg.settings });
      sendResponse({ ok: true });

    } else {
      sendResponse({ ok: false, error: "unknown message" });
    }
  })();
  return true;
});

// ---------------------------------------------------------------------------
// Main download flow
// ---------------------------------------------------------------------------

async function startDownload(tabId, tweetUrl) {
  dxvLog("startDownload tab=", tabId, "url=", tweetUrl);
  if (!tweetUrl) {
    await setTabState(tabId, { status: "error", error: "No tweet URL" });
    return;
  }
  const cur = await getTabState(tabId);
  if (BUSY.has(cur.status)) return;

  const { settings } = await chrome.storage.local.get("settings");
  const opts = settings || DEFAULTS;

  const m = tweetUrl.match(/\/status\/(\d+)/);
  if (!m) {
    await setTabState(tabId, { status: "error", error: "Not a tweet URL: " + tweetUrl });
    try { chrome.action.setBadgeText({ tabId, text: "!" }); } catch {}
    return;
  }
  const tweetId = m[1];
  const requestId = crypto.randomUUID();

  await setTabState(tabId, {
    requestId,
    tweetUrl,
    status: "starting",
    percent: 0,
    speed: "",
    eta: "",
    filepath: "",
    downloadId: null,
    error: "",
  });
  try { chrome.action.setBadgeText({ tabId, text: "…" }); } catch {}

  // 1. Auth + video URL lookup (v1.1 -> GraphQL).
  let auth;
  try {
    auth = await refreshAuth(tabId);
  } catch (e) {
    auth = { headers: {} };
  }
  const found = await getVideoUrl(tweetId, auth);
  if (!found.ok) {
    await setTabState(tabId, { status: "error", error: found.error || "No video found" });
    try { chrome.action.setBadgeText({ tabId, text: "!" }); } catch {}
    return;
  }

  // 2. Filename from the tweet metadata.
  const filename = buildFilename(tweetId, found.tweet, opts.template);

  // 3. Download the CDN MP4 via the browser download manager.
  const dl = await downloadFile(found.videoUrl, filename, opts.outdir);
  if (!dl.ok) {
    await setTabState(tabId, {
      status: "error",
      error: "Download failed: " + (dl.error || "unknown"),
    });
    try { chrome.action.setBadgeText({ tabId, text: "!" }); } catch {}
    return;
  }
  activeDownloads.set(dl.downloadId, { tabId, requestId });
  await setTabState(tabId, { downloadId: dl.downloadId, status: "downloading" });
  dxvLog("download started id=", dl.downloadId, "url=", found.videoUrl.slice(0, 100));

  // 4. Optional .info.json sidecar (best-effort, non-blocking).
  if (opts.writeInfoJson && found.tweet) {
    saveInfoJson(found.tweet, filename, opts.outdir).catch(() => {});
  }
}
