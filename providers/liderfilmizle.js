/**
 * liderfilmizle - LiderFilm (liderfilmizle.vip) provider for Nuvio
 *
 * Akis:
 *   TMDB id -> TMDB basligi (tr) + orijinal baslik + yil
 *   -> GET /api/search.php?q=  (slug/type/title/original_title/year)
 *   -> film: /<slug>   dizi: /dizi/<slug>/sezon-<s>/bolum-<e>
 *   -> sayfadaki base64 window._vs (sources: vod / embed-)
 *   -> vod: /player/stream.php?url=... (+ VTT tracks)
 *      embed: iframe -> /dl?... -> JSON {url}
 *
 * Notlar:
 * - Akis Anthology liderfilmizle referans alinarak ES5 + Promise'e uyarlandi.
 * - Altyazilar VOD oynaticisindaki VTT track'lerinden alinir.
 * - Hermes uyumlu: async/await yok, yalnizca Promise zinciri.
 */
(function () {
  "use strict";

  var BASE = "https://liderfilmizle.vip";
  var UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
  var TMDB_API_KEY_FALLBACK = "439c478a771f35c05022f9feabcca01c";
  var TIMEOUT = 15000;
  var TAG = "[liderfilmizle]";

  var HEADERS = {
    "User-Agent": UA,
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "tr-TR,tr;q=0.9,en;q=0.8",
    "Referer": BASE + "/"
  };

  function getSettings(settings) {
    if (typeof SCRAPER_SETTINGS !== "undefined" && SCRAPER_SETTINGS) return SCRAPER_SETTINGS;
    return settings || {};
  }

  function getTmdbKey(settings) {
    var s = getSettings(settings);
    return s.tmdbApiKey || (typeof TMDB_API_KEY !== "undefined" ? TMDB_API_KEY : "") || TMDB_API_KEY_FALLBACK;
  }

  function fetchText(url, headers, ms) {
    var timer = null;
    var timeoutPromise = new Promise(function (_, reject) {
      timer = setTimeout(function () { reject(new Error("timeout")); }, ms || TIMEOUT);
    });
    return Promise.race([fetch(url, { headers: headers || HEADERS }), timeoutPromise])
      .then(function (res) {
        if (timer) clearTimeout(timer);
        if (!res || !res.ok) return null;
        return res.text();
      })
      .catch(function () {
        if (timer) clearTimeout(timer);
        return null;
      });
  }

  function fetchJson(url, headers, ms) {
    return fetchText(url, headers, ms).then(function (txt) {
      if (!txt) return null;
      try { return JSON.parse(txt); } catch (e) { return null; }
    });
  }

  function decodeEntities(s) {
    s = String(s || "");
    s = s.replace(/&#x([0-9a-f]+);/gi, function (_, h) { return String.fromCharCode(parseInt(h, 16)); });
    s = s.replace(/&#(\d+);/g, function (_, d) { return String.fromCharCode(parseInt(d, 10)); });
    return s.replace(/&quot;/gi, '"').replace(/&#0*39;|&apos;/gi, "'")
      .replace(/&lt;/gi, "<").replace(/&gt;/gi, ">")
      .replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&");
  }

  function stripTags(s) {
    return decodeEntities(String(s || "").replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
  }

  function cleanNoSpace(s) {
    return String(s || "").toLowerCase()
      .replace(/[ıİ]/g, "i").replace(/[üÜ]/g, "u").replace(/[öÖ]/g, "o")
      .replace(/[şŞ]/g, "s").replace(/[ğĞ]/g, "g").replace(/[çÇ]/g, "c")
      .replace(/[^a-z0-9]/g, "")
      .trim();
  }

  function resolveUrl(base, rel) {
    rel = String(rel || "").trim();
    if (!rel) return rel;
    if (/^https?:\/\//i.test(rel)) return rel;
    if (rel.indexOf("//") === 0) return "https:" + rel;
    var om = String(base || "").match(/^(https?:\/\/[^/]+)/i);
    var origin = om ? om[1] : BASE;
    if (rel.charAt(0) === "/") return origin + rel;
    return String(base || "").replace(/[^/]*$/, "") + rel;
  }

  // base64 -> UTF-8 metin (Hermes'te Buffer yok; cizgimax ile ayni yontem)
  var B64CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  function b64ToBytes(str) {
    str = String(str || "").replace(/[^A-Za-z0-9+/=]/g, "");
    var bytes = "";
    var i = 0;
    while (i < str.length) {
      var c1 = B64CHARS.indexOf(str.charAt(i++));
      var c2 = B64CHARS.indexOf(str.charAt(i++));
      var c3 = B64CHARS.indexOf(str.charAt(i++));
      var c4 = B64CHARS.indexOf(str.charAt(i++));
      if (c1 < 0 || c2 < 0) break;
      var n = (c1 << 18) | (c2 << 12) | ((c3 < 0 ? 0 : c3) << 6) | (c4 < 0 ? 0 : c4);
      bytes += String.fromCharCode((n >> 16) & 255);
      if (c3 >= 0) bytes += String.fromCharCode((n >> 8) & 255);
      if (c4 >= 0) bytes += String.fromCharCode(n & 255);
    }
    return bytes;
  }
  function utf8FromBytes(bytes) {
    var out = "";
    var i = 0;
    var len = bytes.length;
    while (i < len) {
      var c = bytes.charCodeAt(i++);
      if (c < 0x80) {
        out += String.fromCharCode(c);
      } else if (c >= 0xc0 && c < 0xe0) {
        var c2 = bytes.charCodeAt(i++);
        out += String.fromCharCode(((c & 0x1f) << 6) | (c2 & 0x3f));
      } else if (c >= 0xe0 && c < 0xf0) {
        var d2 = bytes.charCodeAt(i++);
        var d3 = bytes.charCodeAt(i++);
        out += String.fromCharCode(((c & 0x0f) << 12) | ((d2 & 0x3f) << 6) | (d3 & 0x3f));
      } else if (c >= 0xf0 && c < 0xf8) {
        var e2 = bytes.charCodeAt(i++);
        var e3 = bytes.charCodeAt(i++);
        var e4 = bytes.charCodeAt(i++);
        var cp = (((c & 0x07) << 18) | ((e2 & 0x3f) << 12) | ((e3 & 0x3f) << 6) | (e4 & 0x3f)) - 0x10000;
        out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
      } else {
        out += String.fromCharCode(c);
      }
    }
    return out;
  }
  function b64DecodeUtf8(str) { return utf8FromBytes(b64ToBytes(str)); }

  // ------------------------------------------------------------------ TMDB

  function tmdbInfo(tmdbId, isTv, apiKey) {
    var raw = String(tmdbId || "").trim();
    if (raw.indexOf(":") !== -1) raw = raw.split(":")[0];
    var path = isTv ? "tv" : "movie";
    var byNumeric = function (numId) {
      var url = "https://api.themoviedb.org/3/" + path + "/" + encodeURIComponent(numId) +
        "?api_key=" + encodeURIComponent(apiKey) + "&language=tr-TR";
      return fetchJson(url, { "User-Agent": UA, "Accept": "application/json" }).then(function (d) {
        if (!d || d.success === false) return null;
        return {
          title: isTv ? (d.name || "") : (d.title || ""),
          original: isTv ? (d.original_name || "") : (d.original_title || ""),
          year: String((isTv ? d.first_air_date : d.release_date) || "").slice(0, 4)
        };
      });
    };
    if (raw.indexOf("tt") === 0) {
      var findUrl = "https://api.themoviedb.org/3/find/" + encodeURIComponent(raw) +
        "?api_key=" + encodeURIComponent(apiKey) + "&external_source=imdb_id";
      return fetchJson(findUrl, { "User-Agent": UA, "Accept": "application/json" }).then(function (d) {
        if (!d) return null;
        var item = isTv ? ((d.tv_results || [])[0] || (d.movie_results || [])[0])
          : ((d.movie_results || [])[0] || (d.tv_results || [])[0]);
        if (!item) return null;
        return byNumeric(item.id);
      });
    }
    return byNumeric(raw);
  }

  // ------------------------------------------------------------------ arama

  function searchLider(query) {
    if (!query) return Promise.resolve([]);
    var url = BASE + "/api/search.php?q=" + encodeURIComponent(query);
    return fetchJson(url, {
      "User-Agent": UA,
      "Accept": "application/json, text/plain, */*",
      "Referer": BASE + "/"
    }).then(function (d) {
      return (d && Array.isArray(d.results)) ? d.results : [];
    });
  }

  function pickMatch(results, isTv, query) {
    if (!results || !results.length) return null;
    var wantType = isTv ? "series" : "movie";
    var filtered = results.filter(function (r) { return r && r.type === wantType; });
    // Tip kesin uyumu: dizi istenirken film (ya da tersi) eslesme sayilmaz
    if (!filtered.length) return null;
    var pool = filtered;
    var target = cleanNoSpace(query);
    for (var i = 0; i < pool.length; i++) {
      if (cleanNoSpace(pool[i].title) === target || cleanNoSpace(pool[i].original_title) === target) {
        return pool[i];
      }
    }
    return pool[0] || null;
  }

  // ------------------------------------------------------------------ player

  function subsFromVodHtml(html) {
    var subs = [];
    var seen = {};
    function addSub(u, label) {
      u = decodeEntities(String(u || "").replace(/\\/g, ""));
      if (!u || seen[u]) return;
      seen[u] = 1;
      var lang = /ing|eng/i.test(label || "") ? "en" : "tr";
      subs.push({ url: u, language: lang, name: label || lang });
    }
    var re = /file:\s*["']([^"']+\.vtt[^"']*)["']\s*,\s*label:\s*["']([^"']+)["']/gi;
    var m;
    while ((m = re.exec(html)) !== null) addSub(m[1], m[2]);
    // CFG.subs biçimi: {url:"....vtt", label:"...", ...} (embed sayfasi)
    var re2 = /url:\s*"([^"]+\.vtt[^"]*)"\s*,\s*label:\s*"([^"]+)"/gi;
    while ((m = re2.exec(html)) !== null) addSub(m[1], m[2]);
    var re3 = /"url"\s*:\s*"([^"]+\.vtt[^"]*)"\s*,\s*"label"\s*:\s*"([^"]+)"/gi;
    while ((m = re3.exec(html)) !== null) addSub(m[1], m[2]);
    return subs;
  }

  function resolveSourceStream(sourceUrl, pageUrl) {
    if (!sourceUrl || sourceUrl.indexOf("youtube.com") !== -1) return Promise.resolve(null);

    if (sourceUrl.indexOf("/vod/") !== -1) {
      return fetchText(sourceUrl, { "User-Agent": UA, "Referer": pageUrl }).then(function (html) {
        if (!html) return null;
        var m = html.match(/file:\s*["'](\/player\/stream\.php\?url=[^"']+)["']/i) ||
          html.match(/sources:\s*\[\s*\{\s*file:\s*["']([^"']+)["']/i);
        if (!m) return null;
        var streamUrl = resolveUrl(sourceUrl, m[1].replace(/\\/g, ""));
        return {
          url: streamUrl,
          subtitles: subsFromVodHtml(html),
          headers: { "User-Agent": UA, "Referer": sourceUrl }
        };
      });
    }

    // embed- zinciri (guncel): sayfanin CFG.src alani workers.dev proxied master URL;
    // CFG.subs altyazi listesi. Eski yapi (iframe -> /dl?) fallback olarak korunur.
    return fetchText(sourceUrl, { "User-Agent": UA, "Referer": pageUrl }).then(function (html) {
      if (!html) return null;
      var cm = html.match(/var\s+CFG\s*=\s*\{\s*src:\s*"([^"]+)"/);
      if (cm) {
        var streamUrl = cm[1]
          .replace(/\\u([0-9a-f]{4})/gi, function (_, h) { return String.fromCharCode(parseInt(h, 16)); })
          .replace(/\\\//g, "/");
        return {
          url: streamUrl,
          subtitles: subsFromVodHtml(html),
          headers: { "User-Agent": UA, "Referer": sourceUrl }
        };
      }
      var im = html.match(/<iframe[^>]+src=["']([^"']+)["']/i);
      if (!im) return null;
      var innerUrl = resolveUrl(sourceUrl, decodeEntities(im[1]));
      return fetchText(innerUrl, { "User-Agent": UA, "Referer": sourceUrl }).then(function (innerHtml) {
        if (!innerHtml) return null;
        var dm = innerHtml.match(/fetch\(['"](\/dl\?[^'"]+)['"]\)/);
        if (!dm) return null;
        var dlUrl = resolveUrl(innerUrl, dm[1]);
        var om = innerUrl.match(/^(https?:\/\/[^/]+)/i);
        var origin = om ? om[1] : BASE;
        return fetchJson(dlUrl, { "User-Agent": UA, "Referer": innerUrl, "Origin": origin }).then(function (dlData) {
          if (!dlData || !dlData.url) return null;
          return {
            url: dlData.url,
            subtitles: [],
            headers: { "User-Agent": UA, "Referer": origin + "/" }
          };
        });
      });
    });
  }

  function extractStreamsFromPage(pageUrl, display) {
    return fetchText(pageUrl, HEADERS).then(function (html) {
      if (!html) return [];
      var m = html.match(/window\._vs\s*=\s*['"]([^'"]+)['"]/);
      if (!m) return [];
      var sources;
      try { sources = JSON.parse(b64DecodeUtf8(m[1])); } catch (e) { return []; }
      if (!Array.isArray(sources)) return [];
      var out = [];
      var chain = Promise.resolve(out);
      sources.forEach(function (src) {
        chain = chain.then(function (acc) {
          if (!src || !src.url || src.id === "trailer" || src.url.indexOf("youtube.com") !== -1) return acc;
          return resolveSourceStream(src.url, pageUrl).then(function (resolved) {
            if (resolved && resolved.url) {
              var playUrl = resolved.url.indexOf("#") !== -1 ? resolved.url : resolved.url + "#.m3u8";
              var langTag = resolved.subtitles && resolved.subtitles.length ? " | TR Altyazı" : "";
              acc.push({
                name: "LiderFilm",
                title: display + " | LiderFilm" + langTag,
                url: playUrl,
                quality: "Auto",
                isM3u8: true,
                type: "hls",
                language: "tr",
                provider: "liderfilmizle",
                headers: resolved.headers,
                subtitles: resolved.subtitles || []
              });
            }
            return acc;
          });
        });
      });
      return chain;
    });
  }

  // ------------------------------------------------------------------ getStreams

  function getStreams(tmdbId, mediaType, season, episode, settings) {
    var isTv = mediaType === "tv" || mediaType === "series";
    var s = parseInt(season, 10) || 1;
    var e = parseInt(episode, 10) || 1;
    var apiKey = getTmdbKey(settings);

    return tmdbInfo(tmdbId, isTv, apiKey).then(function (info) {
      if (!info || (!info.title && !info.original)) {
        console.log(TAG + " TMDB bilgisi alinamadi");
        return [];
      }
      var titles = [];
      [info.title, info.original].forEach(function (t) {
        if (t && titles.indexOf(t) === -1) titles.push(t);
      });
      var displayBase = (info.title || info.original) + (info.year ? " (" + info.year + ")" : "");
      var display = isTv ? displayBase + " S" + s + "E" + e : displayBase;

      var chain = Promise.resolve(null);
      titles.forEach(function (q) {
        chain = chain.then(function (found) {
          if (found) return found;
          return searchLider(q).then(function (results) {
            var hit = pickMatch(results, isTv, q);
            if (!hit || !hit.slug) return null;
            var pageUrl = isTv
              ? BASE + "/dizi/" + hit.slug + "/sezon-" + s + "/bolum-" + e
              : BASE + "/" + hit.slug;
            return extractStreamsFromPage(pageUrl, display).then(function (streams) {
              console.log(TAG + " " + pageUrl + " -> " + streams.length + " kaynak");
              return streams.length ? streams : null;
            });
          });
        });
      });
      return chain.then(function (found) { return found || []; });
    }).catch(function (err) {
      console.log(TAG + " Hata: " + (err && err.message));
      return [];
    });
  }

  function onSettings() { return []; }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = { getStreams: getStreams, onSettings: onSettings };
  } else {
    this.getStreams = getStreams;
    this.onSettings = onSettings;
  }
})();
