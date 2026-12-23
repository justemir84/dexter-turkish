// @provider {"id":"sinecini","name":"Sinecini","types":["movie","tv"],"domain":"sinecini.com","formats":["mp4","m3u8"],"description":"Sinecini film ve dizi arsivi; TorBox kaynak cozumleme, HLS/MP4 akislari, Turkce dublaj/altyazi.","sample":"550:movie:1:1","version":"1.0.2"}
/**
 * sinecini - Nuvio provider (readable ES5 port of the BigBull provider).
 *
 * Flow:
 *   1. TMDB id (or tt id) -> site detail API -> IMDb id
 *   2. /api/cinema/streams + /api/cinema/subtitles (parallel)
 *   3. Keep cached, non-download candidates; sort by TR audio, quality, seeders
 *   4. /api/cinema/resolve-stream -> TorBox direct URL
 *      - MP4 / non-MKV -> /stream/torbox proxy
 *      - MKV / HLS     -> POST /api/stream/hls/start -> HLS playlist
 *   5. Return at most 2 playable streams with up to 25 subtitles
 */

var UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
var BASE = "https://www.sinecini.com";
var ID = "Sinecini";
var TMDB_API_KEY_FALLBACK = "439c478a771f35c05022f9feabcca01c";
var KATALOG_BASE = "https://katalog.bigbullapp.com/resolve";

function enc(value) {
  return encodeURIComponent(String(value || ""));
}

function headers(extra) {
  var h = {
    "User-Agent": UA,
    "Accept-Language": "tr-TR,tr;q=0.9",
    "Accept": "application/json, text/plain, */*",
    "Referer": BASE + "/"
  };
  if (extra) {
    for (var key in extra) {
      if (extra.hasOwnProperty(key)) h[key] = extra[key];
    }
  }
  return h;
}

function text(url, opts) {
  var o = opts || {};
  return fetch(url, {
    method: o.method || "GET",
    headers: headers(o.headers),
    body: o.body
  }).then(function (response) {
    if (!response.ok) throw new Error("HTTP " + response.status + " " + url);
    return response.text();
  });
}

function jsonGet(url) {
  return text(url).then(function (body) {
    return JSON.parse(body);
  });
}

function postJson(url, payload) {
  return text(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Origin": BASE },
    body: JSON.stringify(payload)
  }).then(function (body) {
    return JSON.parse(body);
  });
}

/* Map site quality labels ("4K UHD", "1080p", ...) to Nuvio quality labels. */
function qualityLabel(raw) {
  var value = String(raw || "");
  if (/4K|2160/i.test(value)) return "2160p";
  if (/1440|2K/i.test(value)) return "1440p";
  if (/1080/i.test(value)) return "1080p";
  if (/720/i.test(value)) return "720p";
  if (/480/i.test(value)) return "480p";
  return "auto";
}

function qualityRank(raw) {
  return parseInt(qualityLabel(raw), 10) || 0;
}

function subtitleLanguage(lang) {
  var value = String(lang || "").toLowerCase();
  if (value === "tur" || value === "tr") return "tr";
  if (value === "eng" || value === "en") return "en";
  return value || "tr";
}

/* Turkish and English subtitles first, de-duplicated, max 25. */
function parseSubtitles(raw) {
  var list = (raw && raw.subtitles) || [];
  var out = [];
  var seen = {};
  var sorted = list.slice().sort(function (a, b) {
    var rankA = /^tur$/i.test(a && a.lang) ? 0 : (/^eng$/i.test(a && a.lang) ? 1 : 2);
    var rankB = /^tur$/i.test(b && b.lang) ? 0 : (/^eng$/i.test(b && b.lang) ? 1 : 2);
    return rankA - rankB;
  });

  for (var i = 0; i < sorted.length && out.length < 25; i++) {
    var item = sorted[i] || {};
    var vtt = String(item.vttUrl || "").trim();
    if (!vtt) continue;
    var url = vtt.indexOf("http") === 0 ? vtt : BASE + vtt;
    if (seen[url]) continue;
    seen[url] = 1;
    var lang = subtitleLanguage(item.lang);
    out.push({
      url: url,
      language: lang,
      name: String(item.label || item.langName || lang).trim(),
      headers: { "User-Agent": UA, "Referer": BASE + "/" }
    });
  }
  return out;
}

/* Resolve one torrent candidate into an MP4 proxy or HLS playback URL. */
function resolveCandidate(stream, subtitles) {
  var rawUrl = String(stream.url || "");
  if (!rawUrl) return Promise.resolve(null);

  return jsonGet(BASE + "/api/cinema/resolve-stream?url=" + enc(rawUrl))
    .then(function (info) {
      if (!info || info.downloading || info.error) return null;
      var direct = String(info.directUrl || "");
      if (!direct) return null;

      var container = String(info.container || "").toLowerCase();
      var fileName = String(info.fileName || "video");
      var label = qualityLabel(stream.quality);

      if (container === "mp4" || (!info.isMkv && container !== "mkv")) {
        return {
          name: ID,
          title: ID + " " + label + " [MP4]",
          url: BASE + "/stream/torbox?url=" + enc(direct) + "&name=" + enc(fileName),
          quality: label,
          headers: { "User-Agent": UA, "Referer": BASE + "/" },
          subtitles: subtitles
        };
      }

      return postJson(BASE + "/api/stream/hls/start", {
        source: "torbox",
        url: direct,
        title: fileName,
        startSec: 0,
        clientCaps: { h264: true }
      }).then(function (result) {
        var hlsUrl = String((result && result.hlsUrl) || "");
        if (!hlsUrl) return null;
        var fullUrl = hlsUrl.indexOf("http") === 0 ? hlsUrl : BASE + hlsUrl;
        return {
          name: ID,
          title: ID + " " + label + " [HLS]",
          url: fullUrl,
          quality: label,
          headers: { "User-Agent": UA, "Referer": BASE + "/" },
          subtitles: subtitles
        };
      });
    })
    .catch(function () {
      return null;
    });
}

/* Fallback: TMDB external_ids -> IMDb id. */
function imdbFromTmdb(tmdbId, isTv) {
  var key = typeof TMDB_API_KEY !== "undefined" ? TMDB_API_KEY : TMDB_API_KEY_FALLBACK;
  var kind = isTv ? "tv" : "movie";
  var url = "https://api.themoviedb.org/3/" + kind + "/" + tmdbId + "/external_ids?api_key=" + enc(key);
  return jsonGet(url)
    .then(function (json) {
      return String((json && json.imdb_id) || "");
    })
    .catch(function () {
      return "";
    });
}

/* Fallback: BigBull catalog lookup -> IMDb id. */
function imdbFromCatalog(rawId, isTv) {
  var kind = isTv ? "series" : "movie";
  return jsonGet(KATALOG_BASE + "/" + kind + "/" + enc(rawId) + ".json")
    .then(function (json) {
      return String((json && json.imdb) || "");
    })
    .catch(function () {
      return "";
    });
}

function resolveImdbId(rawId, isTv) {
  if (/^tt\d+$/i.test(rawId)) return Promise.resolve(rawId);

  var kind = isTv ? "series" : "movie";
  var detailUrl = BASE + "/platform-api/detail?mediaType=" + kind + "&lang=tr&platform=all&tmdbId=" + enc(rawId);
  return jsonGet(detailUrl)
    .then(function (detail) {
      return detail && detail.imdbId;
    })
    .catch(function () {
      return "";
    })
    .then(function (imdb) {
      if (imdb && /^tt\d+$/i.test(String(imdb))) return imdb;
      return imdbFromTmdb(rawId, isTv);
    })
    .then(function (imdb) {
      if (imdb && /^tt\d+$/i.test(String(imdb))) return imdb;
      return imdbFromCatalog(rawId, isTv);
    })
    .then(function (imdb) {
      return imdb && /^tt\d+$/i.test(String(imdb)) ? imdb : "";
    });
}

function getStreams(id, mediaType, season, episode) {
  var rawId = String(id || "").trim();
  if (!rawId) return Promise.resolve([]);

  var isTv = mediaType === "tv" || mediaType === "series";
  var seasonNo = isTv ? (Number(season) || 1) : 1;
  var episodeNo = isTv ? (Number(episode) || 1) : 1;

  return resolveImdbId(rawId, isTv)
    .then(function (imdbId) {
      if (!imdbId) return [];

      var query = isTv
        ? "type=series&id=" + enc(imdbId) + "&season=" + seasonNo + "&episode=" + episodeNo
        : "type=movie&id=" + enc(imdbId);

      return Promise.all([
        jsonGet(BASE + "/api/cinema/streams?" + query).catch(function () { return { streams: [] }; }),
        jsonGet(BASE + "/api/cinema/subtitles?" + query).catch(function () { return { subtitles: [] }; })
      ]).then(function (results) {
        var subtitles = parseSubtitles(results[1]);
        var streams = (results[0] && results[0].streams) || [];
        var candidates = [];

        for (var i = 0; i < streams.length; i++) {
          var stream = streams[i] || {};
          if (!stream.isCached) continue;
          if (/download/i.test(String(stream.name || ""))) continue;
          candidates.push(stream);
        }

        candidates.sort(function (a, b) {
          var trA = a.hasTurkish ? 1 : 0;
          var trB = b.hasTurkish ? 1 : 0;
          if (trA !== trB) return trB - trA;

          var qa = qualityRank(a.quality);
          var qb = qualityRank(b.quality);
          if (qa !== qb) return qb - qa;

          return (Number(b.seeders) || 0) - (Number(a.seeders) || 0);
        });

        candidates = candidates.slice(0, 5);
        var out = [];
        var chain = Promise.resolve();

        candidates.forEach(function (candidate) {
          chain = chain.then(function () {
            if (out.length >= 2) return null;
            return resolveCandidate(candidate, subtitles).then(function (item) {
              if (item) out.push(item);
            });
          });
        });

        return chain.then(function () {
          return out;
        });
      });
    })
    .catch(function (err) {
      console.log("[sinecini] " + (err && err.message ? err.message : err));
      return [];
    });
}

module.exports = { getStreams: getStreams };
