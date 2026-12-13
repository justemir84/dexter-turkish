/**
 * filmmodu - FilmModu (filmmodu.one + filmmodu.live yedegi) provider for Nuvio
 *
 * Akis:
 *   TMDB film -> /film-ara?term= (tek sonuc 301 ile film sayfasina gider)
 *   -> film sayfasi div.alternates kaynaklari (Dublaj / Altyazili / Fragman)
 *   -> her kaynak: videoId/videoType -> /get-source?movie_id=&type= -> sources[]
 *   -> ilk kaynak segment canlilik dogrulamasi (olu CDN dugumlerini ele)
 *   -> bulunamazsa filmmodu.live + Pilavyer (data-pv -> __PLAYER__.stream)
 *
 * Notlar:
 * - Akis Anthology filmmodu referans alinarak ES5 + Promise'e uyarlandi
 *   (cheerio yerine regex parser kullanilir).
 * - Sadece film destekler.
 * - Hermes uyumlu: async/await yok, yalnizca Promise zinciri.
 */
(function () {
  "use strict";

  var BASE = "https://www.filmmodu.one";
  var LIVE = "https://filmmodu.live";
  var PLAYER_HOST = "https://play2.pilavyerplay.top";
  var UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
  var TMDB_API_KEY_FALLBACK = "439c478a771f35c05022f9feabcca01c";
  var TIMEOUT = 15000;
  var TAG = "[filmmodu]";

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

  function fetchText(url, headers, ms, followRedirect) {
    var timer = null;
    var timeoutPromise = new Promise(function (_, reject) {
      timer = setTimeout(function () { reject(new Error("timeout")); }, ms || TIMEOUT);
    });
    var opts = { headers: headers || HEADERS };
    if (followRedirect === false) opts.redirect = "manual";
    return Promise.race([fetch(url, opts), timeoutPromise])
      .then(function (res) {
        if (timer) clearTimeout(timer);
        return res;
      })
      .catch(function () {
        if (timer) clearTimeout(timer);
        return null;
      });
  }

  function fetchBody(url, headers, ms) {
    return fetchText(url, headers, ms).then(function (res) {
      if (!res || !res.ok) return null;
      return res.text();
    });
  }

  function fetchJson(url, headers, ms) {
    return fetchBody(url, headers, ms).then(function (txt) {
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

  function cleanTitle(str) {
    return String(str || "").replace(/[:"'\-_/\\,.]/g, " ").replace(/\s+/g, " ").trim();
  }

  function normalizeForUrl(str) {
    return String(str || "").toLowerCase()
      .replace(/ğ/g, "g").replace(/ü/g, "u").replace(/ş/g, "s")
      .replace(/ı/g, "i").replace(/ö/g, "o").replace(/ç/g, "c")
      .replace(/â|á|à/g, "a").replace(/î|í/g, "i").replace(/û|ú/g, "u")
      .replace(/[^a-z0-9]/g, "");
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

  function sliceBalanced(body, open) {
    var depth = 0, inString = false, escaped = false, i, c;
    for (i = open; i < body.length; i++) {
      c = body.charAt(i);
      if (inString) {
        if (escaped) escaped = false;
        else if (c === "\\") escaped = true;
        else if (c === '"') inString = false;
        continue;
      }
      if (c === '"') inString = true;
      else if (c === "{" || c === "[") depth++;
      else if (c === "}" || c === "]") { depth--; if (depth === 0) return body.slice(open, i + 1); }
    }
    return null;
  }

  // ------------------------------------------------------------------ TMDB

  function tmdbInfo(tmdbId, apiKey) {
    var raw = String(tmdbId || "").trim();
    if (raw.indexOf(":") !== -1) raw = raw.split(":")[0];
    var byNumeric = function (numId) {
      var url = "https://api.themoviedb.org/3/movie/" + encodeURIComponent(numId) +
        "?api_key=" + encodeURIComponent(apiKey) + "&language=tr-TR";
      return fetchJson(url, { "User-Agent": UA, "Accept": "application/json" }).then(function (d) {
        if (!d || d.success === false) return null;
        return {
          titleTr: d.title || "",
          titleEn: d.original_title || "",
          year: String(d.release_date || "").slice(0, 4)
        };
      });
    };
    if (raw.indexOf("tt") === 0) {
      var findUrl = "https://api.themoviedb.org/3/find/" + encodeURIComponent(raw) +
        "?api_key=" + encodeURIComponent(apiKey) + "&external_source=imdb_id";
      return fetchJson(findUrl, { "User-Agent": UA, "Accept": "application/json" }).then(function (d) {
        var item = d && d.movie_results && d.movie_results[0];
        return item ? byNumeric(item.id) : null;
      });
    }
    return byNumeric(raw);
  }

  // ------------------------------------------------------------------ arama (filmmodu.one)

  function slugFromHref(href) {
    var last = String(href || "").split("/").filter(Boolean).pop() || "";
    return last.replace(/-film-izle.*$/i, "").replace(/-izle.*$/i, "").trim();
  }

  function findBestMatch(results, searchTitle, year) {
    var normalizedSearch = normalizeForUrl(searchTitle);
    var i;
    for (i = 0; i < results.length; i++) {
      if (normalizeForUrl(slugFromHref(results[i].href)) === normalizedSearch) return results[i].href;
    }
    if (year) {
      for (i = 0; i < results.length; i++) {
        if (normalizeForUrl(results[i].href).indexOf(normalizedSearch) !== -1 &&
            results[i].href.indexOf(year) !== -1) return results[i].href;
      }
    }
    var best = null, bestLen = Infinity;
    for (i = 0; i < results.length; i++) {
      var nh = normalizeForUrl(results[i].href);
      if (nh.indexOf(normalizedSearch) !== -1 && nh.length < bestLen) { best = results[i].href; bestLen = nh.length; }
    }
    if (best) return best;
    if (year) {
      for (i = 0; i < results.length; i++) {
        if (results[i].href.indexOf(year) !== -1) return results[i].href;
      }
    }
    return null;
  }

  function searchFilmModu(rawTitle, year) {
    var title = cleanTitle(rawTitle);
    if (!title) return Promise.resolve(null);
    var searchUrl = BASE + "/film-ara?term=" + encodeURIComponent(title);
    return fetchText(searchUrl, HEADERS, TIMEOUT, false).then(function (res) {
      if (!res) return null;
      if (res.status === 301 || res.status === 302) {
        var loc = null;
        try { loc = res.headers.get("location"); } catch (e) {}
        if (loc && loc.indexOf("/film-ara") === -1) {
          var locAbs = resolveUrl(BASE + "/", loc);
          return fetchText(locAbs, HEADERS).then(function (r2) {
            return (r2 && r2.ok) ? locAbs : null;
          });
        }
        return null;
      }
      if (!res.ok) return null;
      return res.text().then(function (html) {
        if (html.indexOf("alternates") !== -1) {
          var cm = html.match(/<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["']/i) ||
            html.match(/<link[^>]+href=["']([^"']+)["'][^>]+rel=["']canonical["']/i);
          return cm ? cm[1] : searchUrl;
        }
        var results = [];
        var seen = {};
        var cardRe = /<div[^>]+class="[^"]*\bmovie\b[^"]*"[^>]*>([\s\S]*?)<\/div>/gi;
        var cm2;
        while ((cm2 = cardRe.exec(html)) !== null) {
          var am = cm2[1].match(/<a[^>]+href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i);
          if (!am) continue;
          var href = resolveUrl(BASE + "/", decodeEntities(am[1]));
          if (seen[href]) continue;
          seen[href] = 1;
          results.push({ href: href, text: stripTags(am[2]) });
        }
        if (!results.length) {
          // yedek: sayfadaki tum film linkleri
          var linkRe = /<a[^>]+href=["']([^"']*?-film-izle[^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi;
          var lm;
          while ((lm = linkRe.exec(html)) !== null) {
            var h2 = resolveUrl(BASE + "/", decodeEntities(lm[1]));
            if (seen[h2]) continue;
            seen[h2] = 1;
            results.push({ href: h2, text: stripTags(lm[2]) });
          }
        }
        return results.length ? findBestMatch(results, title, year) : null;
      });
    }).catch(function () { return null; });
  }

  // ------------------------------------------------------------------ kaynaklar (.one)

  function parseAlternateLinks(html, filmUrl) {
    var links = [];
    var seen = {};
    var start = html.search(/<div[^>]+class="[^"]*\balternates\b[^"]*"/i);
    if (start !== -1) {
      var block = html.slice(start, start + 4000);
      var re = /<a[^>]+href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
      var m;
      while ((m = re.exec(block)) !== null) {
        var href = resolveUrl(filmUrl, decodeEntities(m[1]));
        var name = stripTags(m[2]);
        if (!href || !name || /fragman/i.test(name) || seen[href]) continue;
        seen[href] = 1;
        links.push({ href: href, name: name });
      }
    }
    if (!links.length) links.push({ href: filmUrl, name: "Ana Kaynak" });
    return links;
  }

  function fetchAlternateLinks(filmUrl) {
    return fetchBody(filmUrl, HEADERS).then(function (html) {
      if (!html) return [];
      return parseAlternateLinks(html, filmUrl);
    });
  }

  function verifySegmentPlayable(m3u8Url, headers) {
    return fetchText(m3u8Url, headers, 3500).then(function (res) {
      if (!res || !res.ok) return false;
      return res.text().then(function (text) {
        var lines = String(text).split("\n");
        var firstSeg = null;
        for (var i = 0; i < lines.length; i++) {
          var line = lines[i].trim();
          if (line && line.charAt(0) !== "#" && line.indexOf("http") === 0) { firstSeg = line; break; }
        }
        if (!firstSeg) return false;
        var segHeaders = {};
        var k;
        for (k in headers) segHeaders[k] = headers[k];
        segHeaders["Range"] = "bytes=0-1024";
        return fetchText(firstSeg, segHeaders, 3500).then(function (segRes) {
          return !!(segRes && (segRes.ok || segRes.status === 206));
        });
      });
    }).catch(function () { return false; });
  }

  function langTagFromName(name) {
    if (/dublaj/i.test(name)) return " | TR Dublaj";
    if (/altyaz/i.test(name)) return " | TR Altyazı";
    return "";
  }

  function fetchStreamsFromAlt(altLink, filmUrl) {
    var altHeaders = { "User-Agent": UA, "Accept": HEADERS.Accept, "Accept-Language": HEADERS["Accept-Language"], "Referer": filmUrl };
    return fetchBody(altLink.href, altHeaders).then(function (altHtml) {
      if (!altHtml) return [];
      var idm = altHtml.match(/var videoId\s*=\s*'([^']+)'/);
      if (!idm) return [];
      var tm = altHtml.match(/var videoType\s*=\s*'([^']*)'/);
      var videoType = tm ? tm[1] : "";
      var sourceUrl = BASE + "/get-source?movie_id=" + encodeURIComponent(idm[1]) + "&type=" + encodeURIComponent(videoType);
      var sourceHeaders = {
        "User-Agent": UA,
        "Accept": "application/json, text/javascript, */*",
        "Accept-Language": HEADERS["Accept-Language"],
        "Referer": altLink.href,
        "X-Requested-With": "XMLHttpRequest"
      };
      // fetchJson ozel Accept ile cagrilacak; govdeyi fetchBody ile alip parse edelim
      return fetchBody(sourceUrl, sourceHeaders).then(function (txt) {
        if (!txt) return [];
        var data;
        try { data = JSON.parse(txt); } catch (e) { return []; }
        if (!data || !data.sources || !data.sources.length) return [];
        var subtitleUrl = null;
        if (data.subtitle) subtitleUrl = resolveUrl(BASE + "/", data.subtitle);
        var fmHeaders = { "Referer": BASE + "/", "User-Agent": UA };
        var probeSrc = data.sources[0].src;
        if (probeSrc.indexOf(".m3u8") === -1) probeSrc += ".m3u8";
        return verifySegmentPlayable(probeSrc, fmHeaders).then(function (playable) {
          if (!playable) return [];
          var out = [];
          var tag = langTagFromName(altLink.name);
          data.sources.forEach(function (source) {
            if (!source || !source.src) return;
            var qualityLabel = source.label || (source.res ? source.res + "p" : "HD");
            var srcUrl = source.src.indexOf(".m3u8") === -1 ? source.src + ".m3u8" : source.src;
            var stream = {
              name: "FilmModu " + qualityLabel,
              title: altLink.name + " • " + qualityLabel + tag,
              url: srcUrl,
              quality: qualityLabel,
              isM3u8: true,
              type: "hls",
              language: "tr",
              provider: "filmmodu",
              headers: fmHeaders,
              subtitles: subtitleUrl ? [{ url: subtitleUrl, language: "tr", name: "Türkçe" }] : []
            };
            out.push(stream);
          });
          return out;
        });
      });
    }).catch(function () { return []; });
  }

  // ------------------------------------------------------------------ yedek: filmmodu.live / Pilavyer

  function fetchStreamsFromLive(rawTitle, year) {
    var q = cleanTitle(rawTitle);
    if (!q) return Promise.resolve([]);
    var liveHeaders = { "User-Agent": UA, "Referer": LIVE + "/" };
    var searchUrl = LIVE + "/ara?q=" + encodeURIComponent(q);
    return fetchBody(searchUrl, liveHeaders, 12000).then(function (html) {
      if (!html) return [];
      // Filmler bolumu adaylari: /film/ linkleri + h3 baslik + p yil
      var candidates = [];
      var seen = {};
      var re = /<a[^>]+href=["']([^"']*\/film\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
      var m;
      while ((m = re.exec(html)) !== null) {
        var href = resolveUrl(LIVE + "/", decodeEntities(m[1]));
        if (seen[href]) continue;
        seen[href] = 1;
        var inner = m[2];
        var hm = inner.match(/<h3[^>]*>([\s\S]*?)<\/h3>/i);
        var pm = inner.match(/<p[^>]*>([\s\S]*?)<\/p>/i);
        var am = inner.match(/<img[^>]+alt=["']([^"']+)["']/i);
        candidates.push({
          href: href,
          title: hm ? stripTags(hm[1]) : (am ? decodeEntities(am[1]) : ""),
          year: pm ? stripTags(pm[1]) : ""
        });
      }
      var normQ = normalizeForUrl(q);
      var stopWords = ["the", "a", "an", "and", "or", "in", "on", "at", "to", "for", "of", "with", "by", "bir", "ve", "ile", "icin", "de", "da"];
      var words = q.toLowerCase().split(/\s+/).filter(function (w) { return w.length > 2 && stopWords.indexOf(w) === -1; });
      if (!words.length) words = q.toLowerCase().split(/\s+/).filter(function (w) { return w.length > 2; });
      var best = null, bestScore = -1;
      candidates.forEach(function (cand) {
        var normH = normalizeForUrl(cand.href);
        var normT = normalizeForUrl(cand.title);
        var score = 0;
        if (normH.indexOf(normQ) !== -1 || normT.indexOf(normQ) !== -1) score += 10;
        var matched = 0;
        words.forEach(function (w) {
          var nw = normalizeForUrl(w);
          if (normH.indexOf(nw) !== -1 || normT.indexOf(nw) !== -1) matched++;
        });
        if (year && cand.year && /^\d{4}$/.test(cand.year) && cand.year !== year) return;
        if (score === 0 && matched === 0) return;
        if (year && cand.year === year) score += 8;
        else if (year && cand.href.indexOf(year) !== -1) score += 5;
        score += matched * 3;
        if (score > bestScore && score >= 3) { bestScore = score; best = cand; }
      });
      if (!best) return [];
      return fetchBody(best.href, liveHeaders, 12000).then(function (pHtml) {
        if (!pHtml) return [];
        var pvMatch = pHtml.match(/data-pv="([^"]+)"/);
        if (!pvMatch) return [];
        var embedUrl = PLAYER_HOST + "/assets/js/s.php?s=" + encodeURIComponent(pvMatch[1]);
        return fetchBody(embedUrl, { "Referer": LIVE + "/", "User-Agent": UA }, 12000).then(function (eHtml) {
          if (!eHtml) return [];
          var at = eHtml.indexOf("__PLAYER__");
          if (at === -1) return [];
          var open = eHtml.indexOf("{", at);
          if (open === -1) return [];
          var slice = sliceBalanced(eHtml, open);
          if (!slice) return [];
          var pData;
          try { pData = JSON.parse(slice); } catch (e) { return []; }
          if (!pData || !pData.stream) return [];
          var subs = [];
          if (Array.isArray(pData.subs)) {
            pData.subs.forEach(function (sub) {
              if (sub && sub.src) {
                subs.push({
                  url: sub.src,
                  language: sub.lang === "tr" ? "tr" : (sub.lang || "tr"),
                  name: sub.label || "Türkçe"
                });
              }
            });
          }
          var streamHeaders = { "Referer": PLAYER_HOST + "/", "User-Agent": UA };
          var audios = (Array.isArray(pData.audios) && pData.audios.length) ? pData.audios : [{ label: "Türkçe Dublaj" }];
          return audios.map(function (aud) {
            var label = (aud && aud.label) || "Türkçe Dublaj";
            return {
              name: "FilmModu 1080p",
              title: label + " • 1080p FHD",
              url: pData.stream,
              quality: "1080p",
              isM3u8: true,
              type: "hls",
              language: "tr",
              provider: "filmmodu",
              headers: streamHeaders,
              subtitles: subs
            };
          });
        });
      });
    }).catch(function () { return []; });
  }

  // ------------------------------------------------------------------ getStreams

  function getStreams(tmdbId, mediaType, season, episode, settings) {
    var apiKey = getTmdbKey(settings);
    return tmdbInfo(tmdbId, apiKey).then(function (info) {
      if (!info || (!info.titleEn && !info.titleTr)) {
        console.log(TAG + " TMDB bilgisi alinamadi");
        return [];
      }
      function viaLive() {
        return fetchStreamsFromLive(info.titleEn, info.year).then(function (streams) {
          if (streams.length) return streams;
          if (info.titleTr && info.titleTr !== info.titleEn) {
            return fetchStreamsFromLive(info.titleTr, info.year);
          }
          return [];
        });
      }
      return searchFilmModu(info.titleEn, info.year).then(function (filmUrl) {
        if (!filmUrl && info.titleTr && info.titleTr !== info.titleEn) {
          return searchFilmModu(info.titleTr, info.year);
        }
        return filmUrl;
      }).then(function (filmUrl) {
        if (!filmUrl) return viaLive();
        return fetchAlternateLinks(filmUrl).then(function (altLinks) {
          return Promise.all(altLinks.map(function (alt) {
            return fetchStreamsFromAlt(alt, filmUrl);
          })).then(function (results) {
            var streams = [];
            results.forEach(function (arr) {
              (arr || []).forEach(function (s) {
                var dup = streams.some(function (x) { return x.url === s.url; });
                if (!dup) streams.push(s);
              });
            });
            return streams.length ? streams : viaLive();
          });
        });
      });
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
