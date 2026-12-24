/**
 * premiumtv 
 *
 * Akis:
 *   TMDB id -> TMDB external_ids ile IMDb id (tt...) fallback: tmdb:{id}
 *   -> {BRIDGE}/stream/{movie|series}/{id}[:sezon:bolum].json
 *   -> Bridge, hesapta etkin tum Cloudstream eklentilerini calistirir;
 *      donen her stream (kaynak ayirt edilmeksizin) Nuvio linkine cevrilir.
 *
 * Notlar:
 * - Katalog yok; yalnizca stream ucu kullanilir (tek katalogdan link gelir).
 * - Bridge yaniti aralıklı bos donebilir; istek 3 kez tekrarlanir.
 * - "support the project" kaydi (externalUrl) elenir, ayni url+isim tekillestirilir.
 * - Hermes/QuickJS uyumlu: async/await yok, Promise zinciri kullanilir.
 */
(function () {
  "use strict";

  var BRIDGE = "https://cncverse.dpdns.org/u/p_53fzpos5tcssud";
  var UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
  var TMDB_KEY_FALLBACK = "439c478a771f35c05022f9feabcca01c";
  var TIMEOUT = 50000;
  var MAX_ATTEMPTS = 3;
  var MAX_STREAMS = 40;

  function getSettings(settings) {
    if (typeof SCRAPER_SETTINGS !== "undefined" && SCRAPER_SETTINGS) return SCRAPER_SETTINGS;
    return settings || {};
  }

  function getTmdbKey(settings) {
    var s = getSettings(settings);
    return s.tmdbApiKey || (typeof TMDB_API_KEY !== "undefined" ? TMDB_API_KEY : "") || TMDB_KEY_FALLBACK;
  }

  function fetchJson(url, headers) {
    var h = { "User-Agent": UA, Accept: "application/json" };
    var k;
    if (headers) {
      for (k in headers) {
        if (Object.prototype.hasOwnProperty.call(headers, k)) h[k] = headers[k];
      }
    }
    var timer = null;
    var work = fetch(url, { headers: h });
    if (typeof setTimeout === "function") {
      var timeout = new Promise(function (_, reject) {
        timer = setTimeout(function () { reject(new Error("timeout")); }, TIMEOUT);
      });
      work = Promise.race([work, timeout]);
    }
    return work
      .then(function (res) {
        if (timer && typeof clearTimeout === "function") clearTimeout(timer);
        if (!res || !res.ok) return null;
        return res.text();
      })
      .then(function (txt) {
        if (!txt) return null;
        try { return JSON.parse(txt); } catch (e) { return null; }
      })
      .catch(function () {
        if (timer && typeof clearTimeout === "function") clearTimeout(timer);
        return null;
      });
  }

  function delay(ms) {
    return new Promise(function (resolve) {
      if (typeof setTimeout === "function") setTimeout(resolve, ms);
      else resolve();
    });
  }

  function tmdbImdbId(tmdbId, isTv, apiKey) {
    var path = isTv ? "tv/" + encodeURIComponent(tmdbId) : "movie/" + encodeURIComponent(tmdbId);
    var url = "https://api.themoviedb.org/3/" + path + "/external_ids?api_key=" + encodeURIComponent(apiKey);
    return fetchJson(url).then(function (d) {
      if (d && d.imdb_id) return d.imdb_id;
      if (isTv) return "";
      var url2 = "https://api.themoviedb.org/3/movie/" + encodeURIComponent(tmdbId) +
        "?api_key=" + encodeURIComponent(apiKey);
      return fetchJson(url2).then(function (d2) {
        return d2 && d2.imdb_id ? d2.imdb_id : "";
      });
    });
  }

  function qualityOf(text) {
    var t = String(text || "");
    if (/2160p|\b4K\b/i.test(t)) return "2160p";
    if (/1440p/i.test(t)) return "1440p";
    if (/1080p/i.test(t)) return "1080p";
    if (/720p/i.test(t)) return "720p";
    if (/576p/i.test(t)) return "576p";
    if (/480p/i.test(t)) return "480p";
    if (/360p/i.test(t)) return "360p";
    return "Auto";
  }

  function isHlsUrl(url) {
    var u = String(url || "").toLowerCase();
    if (/\.(mkv|mp4|avi|webm)(\?|#|$)/i.test(u)) return false;
    if (/pixeldrain/i.test(u)) return false;
    return /\.m3u8(\?|#|$)/i.test(u) || u.indexOf("/list/") !== -1 ||
      u.indexOf("stream.php") !== -1 || u.indexOf("/hls/") !== -1 ||
      u.indexOf("/vs/") !== -1 || u.indexOf("imgsapi") !== -1;
  }

  function langOf(stream) {
    var t = String(stream.title || "") + " " + String(stream.name || "") +
      " " + String(stream.behaviorHints && stream.behaviorHints.filename || "");
    if (/türk|turkish|dublaj/i.test(t)) return "tr";
    if (/english|cons_audio/i.test(t)) return "en";
    return "und";
  }

  function sourceOf(s) {
    var title = String(s.title || "");
    var m = title.match(/Source:\s*([^\n]+)/i);
    if (m) {
      var src = m[1].trim().replace(/\s+/g, " ").replace(/^CNC Verse\s*•\s*/i, "");
      if (src) return src;
    }
    var name = String(s.name || "");
    var ix = name.lastIndexOf("•");
    if (ix >= 0) {
      var tail = name.slice(ix + 1).trim();
      if (tail) return tail;
    }
    return "";
  }

  function mapStream(s) {
    if (!s || !s.url || !/^https?:\/\//i.test(s.url)) return null;
    var headers = { "User-Agent": UA };
    var proxy = s.behaviorHints && s.behaviorHints.proxyHeaders && s.behaviorHints.proxyHeaders.request;
    if (proxy && typeof proxy === "object") {
      for (var k in proxy) {
        if (Object.prototype.hasOwnProperty.call(proxy, k)) headers[k] = proxy[k];
      }
    }
    if (!headers.Referer && !headers.referer) headers.Referer = BRIDGE + "/";
    var subs = [];
    if (Array.isArray(s.subtitles)) {
      for (var i = 0; i < s.subtitles.length; i++) {
        var sub = s.subtitles[i];
        if (!sub || !sub.url) continue;
        var lang = String(sub.lang || "und").toLowerCase();
        if (lang === "tur") lang = "tr";
        else if (lang === "eng") lang = "en";
        subs.push({
          url: sub.url,
          language: lang,
          lang: lang,
          name: sub.id || lang,
          headers: headers
        });
      }
    }
    var firstLine = String(s.title || "").split("\n")[0].trim().replace(/^[^A-Za-z0-9]+/, "").trim();
    var source = sourceOf(s);
    var q = qualityOf(String(s.name || "") + " " + String(s.title || ""));
    var hls = isHlsUrl(s.url);
    var title = firstLine || "PremiumTV";
    if (source && title.indexOf(source) === -1) title += " • " + source;
    return {
      name: "PremiumTV - " + (source ? source + " " : "") + q,
      title: title,
      url: s.url,
      quality: q,
      isM3u8: hls,
      type: hls ? "hls" : "direct",
      provider: "premiumtv",
      language: langOf(s),
      headers: headers,
      subtitles: subs
    };
  }

  function fetchStreamsOnce(type, id) {
    var url = BRIDGE + "/stream/" + type + "/" + id + ".json";
    var hdrs = { "User-Agent": UA, Accept: "application/json" };
    return fetchJson(url, hdrs).then(function (d) {
      if (!d || !Array.isArray(d.streams)) return [];
      var out = [];
      var seen = {};
      for (var i = 0; i < d.streams.length && out.length < MAX_STREAMS; i++) {
        var s = d.streams[i];
        if (!s || s.externalUrl || !s.url) continue;
        var key = String(s.name || "") + "|" + s.url;
        if (seen[key]) continue;
        seen[key] = true;
        var mapped = mapStream(s);
        if (mapped) out.push(mapped);
      }
      return out;
    });
  }

  function fetchStreamsWithRetry(type, ids) {
    function attempt(idIdx, tryIdx) {
      if (idIdx >= ids.length) return Promise.resolve([]);
      return fetchStreamsOnce(type, ids[idIdx]).then(function (streams) {
        if (streams.length) return streams;
        if (tryIdx + 1 < MAX_ATTEMPTS) {
          return delay(1200).then(function () { return attempt(idIdx, tryIdx + 1); });
        }
        return attempt(idIdx + 1, 0);
      });
    }
    return attempt(0, 0);
  }

  function getStreams(tmdbId, mediaType, season, episode, settings) {
    var tag = "[premiumtv]";
    var isTv = mediaType === "tv" || mediaType === "series";
    var s = (season === null || typeof season === "undefined" || season === "") ? 1 : (isNaN(parseInt(season, 10)) ? 1 : parseInt(season, 10));
    var e = (episode === null || typeof episode === "undefined" || episode === "") ? 1 : (isNaN(parseInt(episode, 10)) ? 1 : parseInt(episode, 10));
    var apiKey = getTmdbKey(settings);
    var type = isTv ? "series" : "movie";

    return tmdbImdbId(tmdbId, isTv, apiKey).then(function (imdbId) {
      var ids = [];
      function addId(x) { if (x && ids.indexOf(x) === -1) ids.push(x); }
      if (imdbId) addId(isTv ? imdbId + ":" + s + ":" + e : imdbId);
      addId(isTv ? "tmdb:" + tmdbId + ":" + s + ":" + e : "tmdb:" + tmdbId);
      addId(isTv ? String(tmdbId) + ":" + s + ":" + e : String(tmdbId));
      console.log(tag + " ids:", ids.join(", "));
      return fetchStreamsWithRetry(type, ids).then(function (streams) {
        console.log(tag + " streams:", streams.length);
        return streams;
      });
    }).catch(function (err) {
      console.log(tag + " Hata: " + (err && err.message));
      return [];
    });
  }

  function onSettings() {
    return [];
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = {
      getStreams: getStreams,
      onSettings: onSettings,
      _test: { qualityOf: qualityOf, isHlsUrl: isHlsUrl, mapStream: mapStream, sourceOf: sourceOf }
    };
  } else {
    this.getStreams = getStreams;
    this.onSettings = onSettings;
  }
})();
