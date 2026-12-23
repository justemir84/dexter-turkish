// @provider {"id":"dizilla","name":"Dizilla","types":["tv"],"domain":"dizilla.so","formats":["m3u8"],"description":"Dizilla yabanci dizi arsivi; pichive NP_CONFIG HLS + VTT, Turkce dublaj/altyazi.","sample":"1396:tv:1:1","version":"1.0.50"}
/**
 * dizilla - Nuvio provider (readable ES5 port of the BigBull provider).
 *
 * Flow:
 *   1. TMDB/IMDb id -> title candidates (BigBull catalog + TMDB + Cinemeta)
 *   2. GET /ara?q=<title>&page=1 -> pcard result match (/dizi/...)
 *   3. Series page -> episode link (-S-sezon-E-bolum)
 *   4. Episode page -> Next.js "sources" array -> player iframe URLs
 *   5. Player iframe -> NP_CONFIG { sources[], subtitles[] }
 *      - pichive /nm.php and /nsub.php URLs are signed with the page gate
 *      - fallback: openPlayer token -> source2.php?v=... -> playlist
 */

var UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";
var PLAYER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:128.0) Gecko/20100101 Firefox/128.0";
var BASE = "https://dizilla.so";
var PLAYER_REFERER = "https://dizilla.so/";
var ID = "Dizilla";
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
  var headers = { "User-Agent": o.ua || UA, "Accept-Language": "tr-TR,tr;q=0.9" };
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

/* Turkish-aware title folding. */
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

function titleParts(raw) {
  var value = cleanTitle(raw);
  var parts = [value];
  var match;
  var parenRe = /\(([^()]{2,80})\)/g;
  while ((match = parenRe.exec(value)) !== null) {
    var inner = match[1].trim();
    if (!/^(?:19|20)\d{2}$/.test(inner)) parts.push(inner);
  }
  var stripped = value.replace(/\s*\([^)]*\)/g, " ").trim();
  if (stripped && stripped !== value) parts.push(stripped);
  var segments = stripped.split(/\s+[-\u2013\u2014/|]\s+/);
  if (segments.length > 1) {
    for (var i = 0; i < segments.length; i++) {
      if (segments[i].trim()) parts.push(segments[i].trim());
    }
  }
  return parts;
}

function titleScore(have, want) {
  var wanted = [];
  var wantParts = [want, String(want || "").replace(/\s*\([^)]*\)\s*$/, "").trim()];
  for (var w = 0; w < wantParts.length; w++) {
    var folded = foldTitle(wantParts[w]);
    if (folded) {
      wanted.push(folded);
      var core = folded.replace(/^(?:the|an|a)\s+/, "");
      if (core && core !== folded) wanted.push(core);
    }
  }
  if (!wanted.length) return 0;

  var haveParts = titleParts(have);
  var best = 0;
  for (var i = 0; i < haveParts.length; i++) {
    var a = foldTitle(haveParts[i]);
    if (!a) continue;
    var aCore = a.replace(/^(?:the|an|a)\s+/, "");
    for (var j = 0; j < wanted.length; j++) {
      var b = wanted[j];
      if (a === b) return 100;
      if (aCore === b || a === b) best = Math.max(best, 95);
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

/* Search /ara?q= -> parse <a class="pcard" aria-label="Title, Year, ..."> cards. */
function findSeries(title) {
  var want = cleanTitle(title);
  if (!want) return Promise.resolve("");

  return text(BASE + "/ara?q=" + enc(want) + "&page=1").then(function (html) {
    var best = "";
    var bestScore = 0;
    var tagRe = /<a[^>]*class="[^"]*pcard[^"]*"[^>]*>/g;
    var tag;

    while ((tag = tagRe.exec(html)) !== null) {
      var href = first(/href="([^"]*)"/, tag[0]);
      var label = first(/aria-label="([^"]*)"/, tag[0]);
      if (!href || !label) continue;
      var name = cleanTitle(label.split(",")[0]);
      var score = titleScore(name, want);
      if (score > bestScore) {
        bestScore = score;
        best = abs(BASE, href);
      }
      if (bestScore === 100) break;
    }

    return bestScore >= 80 ? best : "";
  }).catch(function () {
    return "";
  });
}

/* Find the episode URL from a series page (HTML links or JSON-LD/Next data). */
function findEpisode(seriesUrl, season, episode) {
  return text(seriesUrl).then(function (detail) {
    var linkRe = /href="([^"]+)"/gi;
    var match;
    while ((match = linkRe.exec(detail)) !== null) {
      var hrefUrl = abs(BASE, match[1]);
      if (!hrefUrl) continue;
      var hrefSe = /-(\d+)-sezon-(\d+)-bolum/.exec(hrefUrl);
      if (hrefSe && parseInt(hrefSe[1], 10) === season && parseInt(hrefSe[2], 10) === episode) {
        return hrefUrl;
      }
    }

    /* JSON-LD and Next.js flight data store the episode URL in "url" fields. */
    var unescaped = String(detail || "").replace(/\\"/g, "\"");
    var jsonRe = new RegExp("\"url\"\\s*:\\s*\"([^\"]*-" + season + "-sezon-" + episode + "-bolum[^\"]*)\"", "i");
    var jsonMatch = jsonRe.exec(unescaped);
    if (jsonMatch) return abs(BASE, jsonMatch[1]);

    return "";
  }).catch(function () {
    return "";
  });
}

/* Balanced JSON slicer used for Next.js flight data and NP_CONFIG. */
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

/* Extract "sources" array from the episode page (escaped Next.js flight JSON). */
function parsePlayers(html) {
  var body = String(html || "").replace(/\\"/g, "\"");
  var at = body.indexOf("\"sources\":[");
  if (at < 0) return [];

  var open = body.indexOf("[", at);
  var slice = open < 0 ? null : sliceBalanced(body, open);
  if (!slice) return [];

  var list;
  try {
    list = JSON.parse(slice);
  } catch (e) {
    return [];
  }

  var players = [];
  var seen = {};
  for (var i = 0; i < list.length; i++) {
    var item = list[i];
    if (!item || item.trailer) continue;
    if (!/^https?:/i.test(String(item.src || ""))) continue;

    var key = item.src;
    var langLabel = String(item.langLabel || item.lang || "").trim();
    if (seen[key]) {
      if (seen[key].lang && seen[key].lang !== langLabel) {
        seen[key].lang = seen[key].lang + " / " + langLabel;
      }
      continue;
    }

    seen[key] = {
      url: item.src,
      label: String(item.name || "").trim(),
      quality: String(item.quality || "").trim(),
      lang: langLabel
    };
    players.push(seen[key]);
  }
  return players;
}

/* ---------------------------- pichive gate signing ---------------------------- */

var LANGS = {
  "t\u00fcrk\u00e7e": "tr",
  "turkce": "tr",
  "i\u0307ngilizce": "en",
  "ingilizce": "en",
  "english": "en",
  "arap\u00e7a": "ar",
  "almanca": "de",
  "ispanyolca": "es"
};

var K256 = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
];

/* Small pure-JS SHA-256 returning the eight 32-bit state words. */
function sha256Words(input) {
  var msg = [];
  var i;
  for (i = 0; i < input.length; i++) msg.push(input.charCodeAt(i) & 0xff);
  var len = msg.length;
  msg.push(0x80);
  while (msg.length % 64 !== 56) msg.push(0);
  var bits = len * 8;
  msg.push(0, 0, 0, 0, (bits >>> 24) & 0xff, (bits >>> 16) & 0xff, (bits >>> 8) & 0xff, bits & 0xff);

  var h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
  var h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
  var w = new Array(64);

  for (var off = 0; off < msg.length; off += 64) {
    for (i = 0; i < 16; i++) {
      w[i] = (msg[off + 4 * i] << 24) | (msg[off + 4 * i + 1] << 16) | (msg[off + 4 * i + 2] << 8) | msg[off + 4 * i + 3];
    }
    for (i = 16; i < 64; i++) {
      var x = w[i - 15];
      var y = w[i - 2];
      var s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
      var s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }

    var a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (var r = 0; r < 64; r++) {
      var S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      var ch = (e & f) ^ (~e & g);
      var t1 = (h + S1 + ch + K256[r] + w[r]) | 0;
      var S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      var maj = (a & b) ^ (a & c) ^ (b & c);
      var t2 = (S0 + maj) | 0;
      h = g; g = f; f = e; e = (d + t1) | 0;
      d = c; c = b; b = a; a = (t1 + t2) | 0;
    }

    h0 = (h0 + a) | 0;
    h1 = (h1 + b) | 0;
    h2 = (h2 + c) | 0;
    h3 = (h3 + d) | 0;
    h4 = (h4 + e) | 0;
    h5 = (h5 + f) | 0;
    h6 = (h6 + g) | 0;
    h7 = (h7 + h) | 0;
  }

  return [h0 >>> 0, h1 >>> 0, h2 >>> 0, h3 >>> 0, h4 >>> 0, h5 >>> 0, h6 >>> 0, h7 >>> 0];
}

/* Sign /nm.php and /nsub.php URLs using the gate nonce from the player page. */
function pichiveSign(html, url) {
  var value = String(url || "");
  if ((value.indexOf("/nm.php") === -1 && value.indexOf("/nsub.php") === -1) || value.indexOf("&p=") !== -1) {
    return value;
  }

  var gate = /"gate"\s*:\s*\{\s*"n"\s*:\s*"([^"]+)"(?:\s*,\s*"b"\s*:\s*(\d+))?/.exec(String(html || ""));
  if (!gate) return value;

  var n = gate[1];
  var bits = parseInt(gate[2], 10) || 12;
  var fn = /window\.NP_GATE\s*=\s*function\(\s*(\w+)\s*,\s*(\w+)\s*\)\s*\{([\s\S]*?)\};/.exec(String(html || ""));

  if (!fn) {
    for (var i = 0; i < 5000000; i++) {
      if ((sha256Words(n + ":" + i)[0] >>> (32 - bits)) === 0) return value + "&p=" + i;
    }
    return value;
  }

  var nVar = fn[1];
  var body = fn[3];
  var constMatch = /var\s+(\w+)\s*=\s*String\.fromCharCode\(([\d,\s]+)\)/.exec(body);
  var nonceMatch = /var\s+(\w+)\s*=\s*(?:\w+\.toString\((\d*)\)|String\(\w+\))/.exec(body);
  var testMatch = /\(\s*\w+\(([^)]+)\)\[(\d+)\]\s*(>>>|&)\s*(\d+)\s*\)\s*===?\s*0/.exec(body);
  if (!constMatch || !nonceMatch || !testMatch) return value;

  var saltVar = constMatch[1];
  var salt = constMatch[2].split(",").map(function (part) {
    return String.fromCharCode(parseInt(part.trim(), 10));
  }).join("");

  var nonceVar = nonceMatch[1];
  var radix = parseInt(nonceMatch[2], 10) || 10;
  var parts = testMatch[1].split("+").map(function (part) {
    return part.trim();
  });
  var wordIndex = parseInt(testMatch[2], 10) || 0;
  var op = testMatch[3];
  var rhs = parseInt(testMatch[4], 10) >>> 0;

  for (var k = 0; k < 5000000; k++) {
    var nonce = k.toString(radix);
    var message = "";
    for (var p = 0; p < parts.length; p++) {
      var token = parts[p];
      if (token === nVar) message += n;
      else if (token === saltVar) message += salt;
      else if (token === nonceVar) message += nonce;
      else message += token.replace(/^["']|["']$/g, "");
    }
    var word = sha256Words(message)[wordIndex] >>> 0;
    if ((op === ">>>" ? (word >>> rhs) : ((word & rhs) >>> 0)) === 0) return value + "&p=" + nonce;
  }
  return value;
}

function langOf(label) {
  var key = String(label || "").toLowerCase().trim();
  return LANGS[key] || (key.indexOf("ingiliz") !== -1 ? "en" : "tr");
}

/* ---------------------------- player extraction ---------------------------- */

function fetchPlayerHtml(url) {
  var refs = [BASE + "/", PLAYER_REFERER];

  function step(index) {
    if (index >= refs.length) return Promise.resolve("");
    return text(url, { referer: refs[index], ua: PLAYER_UA }, 1)
      .then(function (html) {
        if (html && (html.indexOf("NP_CONFIG") !== -1 || html.indexOf("openPlayer") !== -1)) return html;
        return step(index + 1);
      })
      .catch(function () {
        return step(index + 1);
      });
  }

  return step(0);
}

function parseSubtitles(html, config, playerUrl, playerOrigin) {
  var subs = [];
  var tracks = (config && config.subtitles) || [];

  for (var i = 0; i < tracks.length && subs.length < 6; i++) {
    var track = tracks[i] || {};
    var rawSub = /^https?:/i.test(String(track.url || ""))
      ? track.url
      : (track.tok && playerOrigin ? playerOrigin + "/nsub.php?v=" + track.tok : "");
    if (!rawSub) continue;
    subs.push({
      url: pichiveSign(html, rawSub),
      language: langOf(track.label || track.lang),
      name: String(track.label || track.lang || "T\u00fcrk\u00e7e") + " [dizilla]",
      headers: { "User-Agent": PLAYER_UA, "Referer": playerUrl }
    });
  }
  return subs;
}

function processPlayer(player) {
  var playerOrigin = first(/^(https?:\/\/[^/]+)/, player.url) || "";
  var height = parseInt(first(/(\d{3,4})/, player.quality) || "", 10) || 0;
  var nameParts = ["Dizilla"];
  if (player.lang) nameParts.push(player.lang);
  if (player.label) nameParts.push(player.label);
  var displayName = nameParts.join(" ");

  return fetchPlayerHtml(player.url).then(function (html) {
    if (!html) return [];
    var rows = [];
    var config = jsonAfter(html, "NP_CONFIG");

    if (config && config.sources && config.sources.length) {
      var subs = parseSubtitles(html, config, player.url, playerOrigin);
      for (var i = 0; i < config.sources.length; i++) {
        var rawStream = config.sources[i] && (config.sources[i].master || config.sources[i].file);
        if (!rawStream || !/^https?:/i.test(String(rawStream))) continue;
        var stream = pichiveSign(html, rawStream);
        var marked = hlsNoDownload(stream);
        rows.push({
          name: ID,
          title: displayName + (height ? " - " + height + "p" : " - HLS"),
          url: marked,
          quality: height ? height + "p" : "auto",
          headers: { "Referer": player.url, "User-Agent": PLAYER_UA },
          subtitles: subs
        });
      }
    }

    if (rows.length) return rows;

    /* Fallback: openPlayer token -> source2.php JSON playlist. */
    var token = first(/openPlayer\s*\(\s*['"]([^'"]+)/, html);
    if (!token || !playerOrigin) return rows;

    return text(playerOrigin + "/source2.php?v=" + enc(token), {
      referer: player.url,
      ua: PLAYER_UA,
      headers: { "X-Requested-With": "XMLHttpRequest" }
    }, 0).then(function (body) {
      var json = null;
      try { json = JSON.parse(body); } catch (e) { json = null; }
      var playlist = (json && json.playlist) || [];

      for (var p = 0; p < playlist.length; p++) {
        var files = (playlist[p] && playlist[p].sources) || [];
        for (var f = 0; f < files.length; f++) {
          var file = files[f] && files[f].file;
          if (!file || !/^https?:/i.test(String(file))) continue;
          var streamUrl = hlsNoDownload(String(file).replace("m.php", "master.m3u8"));
          rows.push({
            name: ID,
            title: displayName + " - HLS",
            url: streamUrl,
            quality: height ? height + "p" : "auto",
            headers: { "Referer": player.url, "User-Agent": PLAYER_UA },
            subtitles: []
          });
        }
      }
      return rows;
    }).catch(function () {
      return rows;
    });
  }).catch(function () {
    return [];
  });
}

function streamsForEpisode(episodeUrl) {
  return text(episodeUrl).then(function (html) {
    var players = parsePlayers(html);
    return Promise.all(players.map(processPlayer)).then(function (lists) {
      var out = [];
      var seen = {};
      for (var i = 0; i < lists.length; i++) {
        for (var j = 0; j < lists[i].length; j++) {
          var row = lists[i][j];
          if (!row || seen[row.url]) continue;
          seen[row.url] = 1;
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
      console.log("[dizilla] " + (err && err.message ? err.message : err));
      return [];
    });
}

module.exports = { getStreams: getStreams };
