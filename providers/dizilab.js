// @provider {"id":"dizilab","name":"Dizilab","types":["tv"],"domain":"dizilab.cc","formats":["m3u8"],"description":"Dizilab yabanci dizi arsivi; bolum iframe NP_CONFIG HLS, Turkce dublaj/altyazi.","sample":"1396:tv:1:1","version":"1.0.28"}
/**
 * dizilab - Nuvio provider (readable ES5 port of the BigBull provider).
 *
 * Flow:
 *   1. TMDB/IMDb id -> title candidates (BigBull catalog + TMDB + Cinemeta)
 *   2. GET /?s=<title> -> series card match
 *   3. Series page -> episode link (-S-sezon-E-bolum)
 *   4. Episode page -> first 4 non-YouTube iframes
 *   5. Each iframe -> NP_CONFIG { sources[], subtitles[] } -> HLS + VTT
 *      (fallback: .m3u8 URLs found in iframe HTML)
 */

var UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";
var BASE = "https://dizilab.cc";
var ID = "Dizilab";
var TMDB_API_KEY_FALLBACK = "439c478a771f35c05022f9feabcca01c";
var KATALOG_BASE = "https://katalog.bigbullapp.com/resolve";

function enc(value) {
  return encodeURIComponent(String(value || ""));
}

function first(pattern, body) {
  var match = pattern.exec(String(body || ""));
  return match ? match[1] : null;
}

function abs(base, href) {
  if (!href) return null;
  href = String(href).replace(/&amp;/g, "&").trim();
  if (/^https?:/i.test(href)) return href;
  if (href.indexOf("//") === 0) return "https:" + href;
  var origin = /^(https?:\/\/[^/]+)/.exec(base);
  if (!origin) return href;
  if (href.charAt(0) === "/") return origin[1] + href;
  return base.replace(/[^/]*$/, "") + href;
}

function hlsNoDownload(url) {
  var value = String(url || "");
  if (/\.m3u8(\?|$)/i.test(value) || value.indexOf("#") !== -1) return value;
  return value + "#.m3u8";
}

function text(url, opts, tries) {
  var o = opts || {};
  var left = typeof tries === "number" ? tries : 2;
  var headers = { "User-Agent": UA, "Accept-Language": "tr-TR,tr;q=0.9" };
  if (o.referer) headers.Referer = o.referer;
  if (o.headers) {
    for (var key in o.headers) {
      if (o.headers.hasOwnProperty(key) && o.headers[key]) headers[key] = o.headers[key];
    }
  }
  return fetch(url, { method: o.method || "GET", headers: headers, body: o.body })
    .then(function (response) {
      if ((response.status === 429 || response.status === 502 || response.status === 503 || response.status === 523) && left > 0) {
        return text(url, o, left - 1);
      }
      if (!response.ok) throw new Error("HTTP " + response.status + " " + url);
      return response.text();
    });
}

function getJson(url) {
  return text(url)
    .then(function (body) {
      return JSON.parse(body);
    })
    .catch(function () {
      return null;
    });
}

/* Turkish-aware title folding for matching site cards against the wanted title. */
function foldTitle(value) {
  return String(value || "")
    .replace(/[\u0130\u0131I]/g, "i")
    .replace(/\u0307/g, "")
    .replace(/[\u015e\u015f]/g, "s")
    .replace(/[\u011e\u011f]/g, "g")
    .replace(/[\u00dc\u00fc]/g, "u")
    .replace(/[\u00d6\u00f6]/g, "o")
    .replace(/[\u00c7\u00e7]/g, "c")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function cleanTitle(value) {
  return String(value || "")
    .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/* 100 = exact, 95 = exact after leading article, 80 = exact after removing (year/region). */
function titleScore(have, want) {
  var variants = [have, String(have || "").replace(/\s*\([^)]*\)\s*$/, "").trim()];
  var wants = [want, String(want || "").replace(/\s*\([^)]*\)\s*$/, "").trim()];
  var best = 0;

  for (var i = 0; i < variants.length; i++) {
    var a = foldTitle(variants[i]);
    if (!a) continue;
    var aCore = a.replace(/^(?:the|an|a)\s+/, "");

    for (var j = 0; j < wants.length; j++) {
      var b = foldTitle(wants[j]);
      if (!b) continue;
      var bCore = b.replace(/^(?:the|an|a)\s+/, "");

      if (a === b) return 100;
      if (aCore === bCore && aCore) best = Math.max(best, 95);
      if (aCore === b || a === bCore) best = Math.max(best, 90);
    }
  }
  return best;
}

/* Resolve TMDB/IMDb id to an ordered, de-duplicated list of search titles. */
function titleCandidates(id, mediaType) {
  var raw = String(id || "").trim();
  if (!raw) return Promise.resolve([]);

  if (/^__alt__:/.test(raw)) {
    var decoded = "";
    try { decoded = decodeURIComponent(raw.slice(8)); } catch (e) { decoded = raw.slice(8); }
    return Promise.resolve([cleanTitle(decoded)]);
  }

  var isTv = mediaType !== "movie";
  var kind = isTv ? "series" : "movie";
  var tasks = [];
  var indexes = {};

  if (/^(?:\d+|tt\d+)$/i.test(raw)) {
    indexes.katalog = tasks.length;
    tasks.push(getJson(KATALOG_BASE + "/" + kind + "/" + enc(raw) + ".json"));
  }

  if (/^\d+$/.test(raw)) {
    var key = typeof TMDB_API_KEY !== "undefined" ? TMDB_API_KEY : TMDB_API_KEY_FALLBACK;
    var tmdbKind = isTv ? "tv" : "movie";
    var tmdbUrl = "https://api.themoviedb.org/3/" + tmdbKind + "/" + raw +
      "?api_key=" + enc(key) +
      "&language=tr-TR" +
      "&append_to_response=alternative_titles";
    indexes.tmdb = tasks.length;
    tasks.push(getJson(tmdbUrl));
  }

  if (/^tt\d+$/i.test(raw)) {
    indexes.cinemeta = tasks.length;
    tasks.push(getJson("https://v3-cinemeta.strem.io/meta/" + kind + "/" + raw + ".json"));
  }

  return Promise.all(tasks).then(function (results) {
    var out = [];
    var seen = {};

    function add(value) {
      var title = cleanTitle(value);
      if (!title) return;
      var key = title.toLowerCase();
      if (seen[key]) return;
      seen[key] = 1;
      out.push(title);

      var base = title.replace(/\s*\([^)]*\)\s*$/, "").trim();
      if (base && base !== title && !seen[base.toLowerCase()]) {
        seen[base.toLowerCase()] = 1;
        out.push(base);
      }
    }

    var katalog = indexes.katalog !== undefined ? results[indexes.katalog] : null;
    var tmdb = indexes.tmdb !== undefined ? results[indexes.tmdb] : null;
    var cinemeta = indexes.cinemeta !== undefined ? results[indexes.cinemeta] : null;

    if (katalog) {
      add(katalog.tr);
      add(katalog.en);
      add(katalog.orig);
    }
    if (tmdb) {
      add(tmdb.name || tmdb.title);
      add(tmdb.original_name || tmdb.original_title);
      var alt = (tmdb.alternative_titles && (tmdb.alternative_titles.results || tmdb.alternative_titles.titles)) || [];
      for (var i = 0; i < alt.length && i < 8; i++) {
        if (alt[i]) add(alt[i].title || alt[i].name);
      }
    }
    if (katalog && katalog.alts) {
      for (var j = 0; j < katalog.alts.length && j < 6; j++) add(katalog.alts[j]);
    }
    if (cinemeta && cinemeta.meta) add(cinemeta.meta.name);

    return out.slice(0, 10);
  });
}

/* Search the site, parse result cards, pick the best title match. */
function findSeries(title) {
  var want = cleanTitle(title);
  if (!want) return Promise.resolve("");

  return text(BASE + "/?s=" + enc(want)).then(function (html) {
    var best = "";
    var bestScore = 0;

    function consider(href, label) {
      var url = abs(BASE, href);
      var name = cleanTitle(String(label || "").replace(/\s+izle\s*$/i, ""));
      if (!url || !name) return;
      var score = titleScore(name, want);
      if (score > bestScore) {
        bestScore = score;
        best = url;
      }
    }

    var match;
    var categoryRe = /<div[^>]*class="[^"]*categorytitle[^"]*"[^>]*>[\s\S]*?<a[^>]+href="([^"]*\/dizi\/[^"]+)"[^>]*>([^<]+)<\/a>/gi;
    while ((match = categoryRe.exec(html)) !== null) {
      consider(match[1], match[2]);
      if (bestScore === 100) break;
    }

    if (!best) {
      var cardRe = /<a[^>]*class="[^"]*r-card[^"]*"[^>]*href="([^"]*\/dizi\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
      while ((match = cardRe.exec(html)) !== null) {
        var cardTitle = first(/<span[^>]*class="[^"]*r-cap-t[^"]*"[^>]*>([^<]+)<\/span>/i, match[2]) ||
          first(/alt="([^"]+)"/i, match[2]) || "";
        consider(match[1], cardTitle);
        if (bestScore === 100) break;
      }
    }

    if (!best) {
      var articleRe = /<article[^>]*class="[^"]*card[^"]*"[^>]*>([\s\S]*?)<\/article>/gi;
      while ((match = articleRe.exec(html)) !== null) {
        var href = first(/href="([^"]*\/dizi\/[^"]+)"/i, match[1]);
        var titleText = first(/<h3[^>]*>([^<]+)<\/h3>/i, match[1]) ||
          first(/alt="([^"]+)"/i, match[1]) || "";
        consider(href, titleText);
        if (bestScore === 100) break;
      }
    }

    return bestScore >= 80 ? best : "";
  }).catch(function () {
    return "";
  });
}

/* Find the episode URL from a series page. */
function findEpisode(seriesUrl, season, episode) {
  return text(seriesUrl).then(function (detail) {
    var linkRe = /href="([^"]+)"/gi;
    var match;
    while ((match = linkRe.exec(detail)) !== null) {
      var url = abs(BASE, match[1]);
      if (!url || url.indexOf("/tum-bolumler/") !== -1) continue;
      var se = /-(\d+)-sezon-(\d+)-bolum/.exec(url);
      if (se && parseInt(se[1], 10) === season && parseInt(se[2], 10) === episode) {
        return url;
      }
    }
    return "";
  }).catch(function () {
    return "";
  });
}

/* Extract a balanced JSON object/array starting at an opening bracket. */
function sliceBalanced(body, open) {
  var depth = 0;
  var inString = false;
  var escaped = false;
  for (var i = open; i < body.length; i++) {
    var c = body.charAt(i);
    if (inString) {
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === "\"") inString = false;
      continue;
    }
    if (c === "\"") inString = true;
    else if (c === "{" || c === "[") depth++;
    else if (c === "}" || c === "]") {
      depth--;
      if (depth === 0) return body.slice(open, i + 1);
    }
  }
  return null;
}

function jsonAfter(body, marker) {
  var at = body.indexOf(marker);
  if (at < 0) return null;
  var open = body.indexOf("{", at + marker.length);
  if (open < 0) return null;
  var slice = sliceBalanced(body, open);
  if (!slice) return null;
  try {
    return JSON.parse(slice);
  } catch (e) {
    return null;
  }
}

/* Parse NP_CONFIG from an iframe page and build Nuvio stream rows. */
function extractFromFrame(frameUrl, inner, refOrigin) {
  var out = [];
  var config = jsonAfter(inner, "NP_CONFIG");

  if (config && config.sources && config.sources.length) {
    var subtitles = [];
    var tracks = config.subtitles || [];
    for (var i = 0; i < tracks.length && subtitles.length < 4; i++) {
      var track = tracks[i] || {};
      var subUrl = String(track.url || "");
      if (!/^https?:/i.test(subUrl)) continue;
      subtitles.push({
        url: subUrl,
        language: String(track.lang || "tr").toLowerCase(),
        name: String(track.label || "T\u00fcrk\u00e7e") + " [" + ID + "]",
        headers: { "User-Agent": UA, "Referer": refOrigin }
      });
    }

    for (var j = 0; j < config.sources.length; j++) {
      var source = config.sources[j] || {};
      var streamUrl = source.master || source.file;
      if (!streamUrl || !/^https?:/i.test(String(streamUrl))) continue;
      var label = cleanTitle(source.title) || "HLS";
      out.push({
        name: ID,
        title: ID + " - " + label,
        url: hlsNoDownload(streamUrl),
        quality: "auto",
        headers: { "Referer": refOrigin, "User-Agent": UA },
        subtitles: subtitles
      });
    }
  }

  /* Fallback: look for raw .m3u8 URLs in the iframe HTML. */
  if (!out.length) {
    var clean = String(inner || "").replace(/\\\//g, "/");
    var m3uRe = /https?:\/\/[^"'\s<>]+?\.m3u8(?:\?[^"'\s<>]*)?/g;
    var match;
    var seen = {};
    while ((match = m3uRe.exec(clean)) !== null) {
      var url = match[0];
      if (seen[url]) continue;
      seen[url] = 1;
      var headers = { "User-Agent": UA };
      if (url.indexOf("video.twimg.com") === -1) headers.Referer = frameUrl;
      out.push({
        name: ID,
        title: ID + " - HLS",
        url: hlsNoDownload(url),
        quality: "auto",
        headers: headers,
        subtitles: []
      });
    }
  }

  return out;
}

function streamsForEpisode(episodeUrl) {
  return text(episodeUrl).then(function (page) {
    var frames = [];
    var seenFrames = {};
    var match;
    var iframeRe = /<iframe[^>]+src=["']([^"']+)["']/gi;

    while ((match = iframeRe.exec(page)) !== null) {
      var frameUrl = abs(episodeUrl, match[1]);
      if (!frameUrl || !/^https?:/i.test(frameUrl)) continue;
      if (/youtu/i.test(frameUrl)) continue;
      if (seenFrames[frameUrl]) continue;
      seenFrames[frameUrl] = 1;
      frames.push(frameUrl);
    }

    return Promise.all(frames.slice(0, 4).map(function (frameUrl) {
      return text(frameUrl, { referer: episodeUrl }).then(function (inner) {
        var origin = first(/^(https?:\/\/[^/]+)/, frameUrl) || BASE;
        return extractFromFrame(frameUrl, inner, origin + "/");
      }).catch(function () {
        return [];
      });
    })).then(function (lists) {
      var out = [];
      var seenUrls = {};
      for (var i = 0; i < lists.length; i++) {
        for (var j = 0; j < lists[i].length; j++) {
          var row = lists[i][j];
          if (!row || seenUrls[row.url]) continue;
          seenUrls[row.url] = 1;
          out.push(row);
        }
      }
      return out;
    });
  }).catch(function () {
    return [];
  });
}

function tryTitle(title, season, episode) {
  return findSeries(title).then(function (seriesUrl) {
    if (!seriesUrl) return [];
    return findEpisode(seriesUrl, season, episode).then(function (episodeUrl) {
      if (!episodeUrl) return [];
      return streamsForEpisode(episodeUrl);
    });
  });
}

function getStreams(id, mediaType, season, episode) {
  if (mediaType === "movie") return Promise.resolve([]);

  var seasonNo = parseInt(season, 10) || 1;
  var episodeNo = parseInt(episode, 10) || 1;

  return titleCandidates(id, mediaType)
    .then(function (titles) {
      var chain = Promise.resolve([]);

      titles.forEach(function (title) {
        chain = chain.then(function (out) {
          if (out && out.length) return out;
          return tryTitle(title, seasonNo, episodeNo);
        });
      });

      return chain;
    })
    .catch(function (err) {
      console.log("[dizilab] " + (err && err.message ? err.message : err));
      return [];
    });
}

module.exports = { getStreams: getStreams };
