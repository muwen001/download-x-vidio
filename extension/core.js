// Pure, dependency-free helpers shared by the service worker and unit tests.

export function sanitize(name) {
  return (name || "video")
    .replace(/[\\/:*?"<>|]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80) || "video";
}

// Pick the highest-bitrate video/mp4 variant from X's video_info.variants.
export function pickBestMp4(variants) {
  let bestUrl = null;
  let bestBitrate = -1;
  for (const v of variants || []) {
    if (v.content_type === "video/mp4") {
      const br = v.bitrate || 0;
      if (br > bestBitrate) {
        bestBitrate = br;
        bestUrl = v.url;
      }
    }
  }
  return bestUrl;
}

// Recursively search an arbitrary GraphQL payload for the best MP4 variant.
export function findBestVideoUrl(obj, depth) {
  if (!obj || typeof obj !== "object" || (depth || 0) > 25) return null;
  if (obj.type === "video" || obj.type === "animated_gif") {
    const url = pickBestMp4(obj.video_info?.variants);
    if (url) return url;
  }
  if (Array.isArray(obj)) {
    for (const item of obj) {
      const r = findBestVideoUrl(item, (depth || 0) + 1);
      if (r) return r;
    }
  } else {
    for (const key of Object.keys(obj)) {
      if (obj[key] && typeof obj[key] === "object") {
        const r = findBestVideoUrl(obj[key], (depth || 0) + 1);
        if (r) return r;
      }
    }
  }
  return null;
}

// Normalize the tweet payload to its innermost result object across all
// three API shapes:
//   - v1.1 statuses/show.json: { user, full_text, ... }
//   - GraphQL TweetResultByRestId: { data: { tweetResult: { result: {...} } } }
//   - Syndication tweet-result: { user, text, ... }
function unwrapTweet(tweet) {
  return tweet?.data?.tweetResult?.result || tweet || {};
}

// Extract the uploader screen name from any API shape.
export function extractUploader(tweet) {
  const t = unwrapTweet(tweet);
  const user = t?.user || t?.core?.user_results?.result || t?.legacy?.user;
  return user?.screen_name || user?.legacy?.screen_name || "unknown";
}

// Extract tweet text from any shape (for %(title)s in templates).
export function extractText(tweet) {
  const t = unwrapTweet(tweet);
  return sanitize(t?.full_text || t?.legacy?.full_text || "")
    .replace(/\s+/g, "_")
    .slice(0, 40);
}

export function buildFilename(tweetId, tweet, template) {
  const uploader = sanitize(extractUploader(tweet));
  const text = extractText(tweet);
  const tpl = (template || "%(uploader)s_%(id)s")
    .replace("%(uploader)s", uploader)
    .replace("%(id)s", String(tweetId))
    .replace("%(title)s", text || uploader);
  return sanitize(tpl) + ".mp4";
}

export function buildDownloadPath(outdir, filename) {
  const date = new Date();
  const day = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  const sub = `${day}/${filename}`;
  const dir = (outdir || "~/Downloads/x-videos").trim().replace(/\/+$/, "");
  if (dir === "" || dir === "~/Downloads/x-videos" || dir === "Downloads/x-videos") {
    return `x-videos/${sub}`;
  }
  if (dir.startsWith("~")) {
    return `${dir.replace(/^~/, "")}/${sub}`;
  }
  return `${dir}/${sub}`;
}
