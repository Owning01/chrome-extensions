"use strict";
/* Helpers puros para posts de X. Sin DOM ni chrome.*: se prueban con node. */

const X_POST_RE = /^https?:\/\/(www\.|mobile\.)?(x|twitter)\.com\/([A-Za-z0-9_]{1,15})\/status\/(\d+)/i;

function parseXPostUrl(url) {
  const m = (url || "").match(X_POST_RE);
  return m ? { user: m[3], id: m[4] } : null;
}

// Elige el MP4 directo de la respuesta de api.fxtwitter.com.
// data: JSON de https://api.fxtwitter.com/{user}/status/{id}
function parseFixTweet(data) {
  if (!data || data.code !== 200 || !data.tweet) {
    throw new Error((data && data.message) || "post no disponible");
  }
  const media = data.tweet.media || {};
  const vids = (media.videos || []).filter((v) => v && v.url && /\.mp4(\?|#|$)/i.test(v.url));
  vids.sort((a, b) => (b.width || 0) * (b.height || 0) - (a.width || 0) * (a.height || 0));
  const photos = (media.photos || []).map((p) => p && p.url).filter(Boolean);
  return { video: vids[0] || null, photos, text: data.tweet.text || "" };
}

// Elige el mejor MP4 ya capturado (red/DOM). Twimg primero, luego cualquier MP4.
function pickBestMp4(items) {
  const direct = (items || []).filter(
    (it) => it && it.url && it.url.startsWith("http") && !/m3u8|mpd/i.test(it.url) &&
      !/hls|dash/i.test(it.type || "") && /\.(mp4|webm|mov)(\?|#|$)/i.test(it.url)
  );
  if (!direct.length) return null;
  const tw = direct.filter((it) => /twimg\.com\//i.test(it.url));
  const pool = tw.length ? tw : direct;
  pool.sort((a, b) => (b.size || 0) - (a.size || 0) || b.url.length - a.url.length);
  return pool[0];
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { X_POST_RE, parseXPostUrl, parseFixTweet, pickBestMp4 };
}
