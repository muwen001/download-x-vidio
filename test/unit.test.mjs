// Unit tests for the pure helpers in extension/core.js (no network, no Chrome).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  sanitize, pickBestMp4, findBestVideoUrl, extractUploader, extractText,
  buildFilename, buildDownloadPath,
} from "../extension/core.js";

test("sanitize strips illegal filename chars", () => {
  assert.equal(sanitize('a/b\\c:d*e?f"g<h>i|j'), "a_b_c_d_e_f_g_h_i_j");
  assert.equal(sanitize(""), "video");
  assert.equal(sanitize("   "), "video");
  assert.equal(sanitize("hello world"), "hello world");
});

test("pickBestMp4 returns highest-bitrate mp4 variant", () => {
  const variants = [
    { content_type: "application/x-mpegURL", url: "x.m3u8" },
    { content_type: "video/mp4", bitrate: 256000, url: "low.mp4" },
    { content_type: "video/mp4", bitrate: 832000, url: "med.mp4" },
    { content_type: "video/mp4", bitrate: 2176000, url: "high.mp4" },
    { content_type: "video/mp4", bitrate: 3840000, url: "best.mp4" },
  ];
  assert.equal(pickBestMp4(variants), "best.mp4");
});

test("pickBestMp4 returns null when no mp4 (hls only)", () => {
  assert.equal(pickBestMp4([{ content_type: "application/x-mpegURL", url: "x.m3u8" }]), null);
  assert.equal(pickBestMp4([]), null);
  assert.equal(pickBestMp4(null), null);
});

test("findBestVideoUrl recurses into nested graphql payloads", () => {
  const payload = {
    data: {
      tweetResult: {
        result: {
          legacy: {
            extended_entities: {
              media: [
                { type: "video", video_info: { variants: [
                  { content_type: "video/mp4", bitrate: 100000, url: "a.mp4" },
                  { content_type: "video/mp4", bitrate: 2000000, url: "b.mp4" },
                ] } },
              ],
            },
          },
        },
      },
    },
  };
  assert.equal(findBestVideoUrl(payload), "b.mp4");
});

test("findBestVideoUrl handles arrays + animated_gif", () => {
  const payload = {
    items: [
      { type: "photo", url: "pic.jpg" },
      { type: "animated_gif", video_info: { variants: [
        { content_type: "video/mp4", bitrate: 0, url: "gif.mp4" },
      ] } },
    ],
  };
  assert.equal(findBestVideoUrl(payload), "gif.mp4");
});

test("findBestVideoUrl returns null on garbage / depth bomb", () => {
  assert.equal(findBestVideoUrl(null), null);
  assert.equal(findBestVideoUrl(42), null);
  assert.equal(findBestVideoUrl("str"), null);
  let deep = { type: "video" };
  for (let i = 0; i < 40; i++) deep = { x: { y: deep } };
  assert.equal(findBestVideoUrl(deep), null);
});

test("extractUploader handles v1.1 and graphql shapes", () => {
  assert.equal(extractUploader({ user: { screen_name: "Alice" } }), "Alice");
  assert.equal(extractUploader({ core: { user_results: { result: { legacy: { screen_name: "Bob" } } } } }), "Bob");
  assert.equal(extractUploader({}), "unknown");
});

test("extractUploader unwraps graphql data.tweetResult.result envelope", () => {
  const gql = {
    data: {
      tweetResult: {
        result: {
          core: {
            user_results: {
              result: { legacy: { screen_name: "GraphqlUser" } },
            },
          },
          legacy: { full_text: "some text here" },
        },
      },
    },
  };
  assert.equal(extractUploader(gql), "GraphqlUser");
  assert.equal(extractText(gql), "some_text_here");
});

test("buildFilename uses graphql-wrapped uploader", () => {
  const gql = {
    data: {
      tweetResult: {
        result: {
          core: { user_results: { result: { legacy: { screen_name: "PixelAigc" } } } },
          legacy: { full_text: "hello" },
        },
      },
    },
  };
  assert.equal(buildFilename("123", gql, "%(uploader)s_%(id)s"), "PixelAigc_123.mp4");
});

test("buildFilename applies template", () => {
  const tweet = { user: { screen_name: "PixelAigc" }, full_text: "hello world this is a long text that keeps going" };
  assert.equal(buildFilename("123", tweet, "%(uploader)s_%(id)s"), "PixelAigc_123.mp4");
  assert.equal(buildFilename("123", tweet, "%(title)s"), "hello_world_this_is_a_long_text_that_kee.mp4");
});

test("buildDownloadPath uses default x-videos dir", () => {
  const p = buildDownloadPath("~/Downloads/x-videos", "PixelAigc_123.mp4");
  assert.match(p, /^x-videos\/\d{4}-\d{2}-\d{2}\/PixelAigc_123\.mp4$/);
});

test("buildDownloadPath honors custom absolute outdir", () => {
  const p = buildDownloadPath("/Users/me/Movies", "x.mp4");
  assert.match(p, /^\/Users\/me\/Movies\/\d{4}-\d{2}-\d{2}\/x\.mp4$/);
});
