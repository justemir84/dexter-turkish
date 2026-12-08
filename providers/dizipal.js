// @provider {"id": "dizipal", "name": "DiziPal", "types": ["movie", "tv"], "domain": "dizipal2165.com", "formats": ["m3u8", "mp4"], "sample": "tt0133093:movie:1:1", "description": "DiziPal (2165) - Turkce dizi ve film arsivi; ajax-search -> data-cfg -> ajax-player-config -> embed (xupload/fireplayer) HLS.", "verified": true, "version":"1.0.20"}
/**
 * dizipal — Nuvio provider (bb-nuvio), dizipal2165.com sürümü.
 * Eski 1599 sitesi (PBKDF2/AES enc + dplayer82) Cloudflare challenge arkasına
 * geçtiği için bu akış kullanılamıyor; 2165 ayrı bir PHP sitesidir.
 * Flow: Cinemeta/wikidata başlığı -> GET /ajax-search -> /film/<slug> veya
 *       /dizi/<slug> -> /bolum/<slug>-<S>-sezon-<E>-bolum -> data-cfg ->
 *       POST /ajax-player-config {v,t,p} -> embed sayfası (xupload file: veya
 *       packed FirePlayer -> /player/index.php?do=getVideo securedLink) -> HLS master.
 * /bolum ve bazı /film sayfaları _bcs doğrulama ara sayfası verebilir:
 * meta (_bc/_bn/_bk/_br) + SHA-256 PoW -> POST /_bc_verify -> _bc_ok cookie.
 * Cookie'ler host bazlı jar'da elle taşınır (ortam cookie saklamayabilir).
 */

var UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:128.0) Gecko/20100101 Firefox/128.0";
var BASE = "https://dizipal2165.com";

// ------------------------------------------------------------------ cookies

var cookieJar = {};
function hostOf(url) {
  var m = String(url || "").match(/^https?:\/\/([^\/]+)/i);
  return m ? m[1].toLowerCase() : "";
}
function captureCookie(res, url) {
  try {
    if (!res || !res.headers) return;
    var list = [];
    if (typeof res.headers.getSetCookie === "function") list = res.headers.getSetCookie() || [];
    if (!list.length && typeof res.headers.get === "function") {
      var sc = res.headers.get("set-cookie");
      if (sc) list = [sc];
    }
    if (!list.length) return;
    var host = hostOf(url);
    if (!host) return;
    var jar = cookieJar[host] || (cookieJar[host] = {});
    for (var i = 0; i < list.length; i++) {
      var parts = String(list[i]).split(/,(?=\s*[^;,=]+\s*=)/);
      for (var j = 0; j < parts.length; j++) {
        var kv = String(parts[j]).split(";")[0].trim();
        var eq = kv.indexOf("=");
        if (eq > 0) jar[kv.slice(0, eq)] = kv.slice(eq + 1);
      }
    }
  } catch (e) {}
}
function cookieFor(url) {
  var jar = cookieJar[hostOf(url)];
  if (!jar) return null;
  var out = [];
  for (var k in jar) {
    if (Object.prototype.hasOwnProperty.call(jar, k)) out.push(k + "=" + jar[k]);
  }
  return out.length ? out.join("; ") : null;
}

function text(url, opts) {
  var o = opts || {};
  var headers = { "User-Agent": UA, "Accept-Language": "tr-TR,tr;q=0.9" };
  if (o.referer) headers.Referer = o.referer;
  if (o.headers) for (var k in o.headers) headers[k] = o.headers[k];
  if (!headers.Cookie) {
    var c = cookieFor(url);
    if (c) headers.Cookie = c;
  }
  return fetch(url, { method: o.method || "GET", headers: headers, body: o.body }).then(function (r) {
    captureCookie(r, url);
    if (!r.ok) throw new Error("HTTP " + r.status + " " + url);
    return r.text();
  });
}

function first(pattern, body) {
  var m = pattern.exec(String(body || ""));
  return m ? m[1] : null;
}

function origin(url) {
  var m = /^(https?:\/\/[^/]+)/.exec(String(url || ""));
  return m ? m[1] : null;
}

function abs(base, href) {
  if (/^https?:/i.test(href)) return href;
  if (href.slice(0, 2) === "//") return "https:" + href;
  if (href.charAt(0) === "/") {
    var root = origin(base);
    return root ? root + href : href;
  }
  return base.replace(/[^/]*$/, "") + href;
}

/** Nuvio yalnız progressive indirir; HLS'yi işaretle ki sahte dosya inmesin (fragment HTTP'de gönderilmez). */
function hlsNoDownload(url) {
  var u = String(url || "");
  if (/\.m3u8(\?|$)/i.test(u) || u.indexOf("#") !== -1) return u;
  return u + "#.m3u8";
}

function norm(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

// ------------------------------------------------------------------ SHA-256 (PoW için; eski dizipal'dan)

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
function sha256Words(str) {
  var msg = [];
  for (var i = 0; i < str.length; i++) msg.push(str.charCodeAt(i) & 0xff);
  var len = msg.length;
  msg.push(0x80);
  while (msg.length % 64 !== 56) msg.push(0);
  var bits = len * 8;
  msg.push(0, 0, 0, 0, (bits >>> 24) & 0xff, (bits >>> 16) & 0xff, (bits >>> 8) & 0xff, bits & 0xff);
  var h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
  var h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
  var w = [];
  for (var off = 0; off < msg.length; off += 64) {
    var t;
    for (t = 0; t < 16; t++) {
      var p = off + t * 4;
      w[t] = ((msg[p] << 24) | (msg[p + 1] << 16) | (msg[p + 2] << 8) | msg[p + 3]) >>> 0;
    }
    for (t = 16; t < 64; t++) {
      var s0 = ((w[t - 15] >>> 7) | (w[t - 15] << 25)) ^ ((w[t - 15] >>> 18) | (w[t - 15] << 14)) ^ (w[t - 15] >>> 3);
      var s1 = ((w[t - 2] >>> 17) | (w[t - 2] << 15)) ^ ((w[t - 2] >>> 19) | (w[t - 2] << 13)) ^ (w[t - 2] >>> 10);
      w[t] = (w[t - 16] + s0 + w[t - 7] + s1) >>> 0;
    }
    var a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (t = 0; t < 64; t++) {
      var S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      var ch = (e & f) ^ (~e & g);
      var t1 = (h + S1 + ch + K256[t] + w[t]) >>> 0;
      var S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      var maj = (a & b) ^ (a & c) ^ (b & c);
      var t2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  }
  return [h0 >>> 0, h1 >>> 0, h2 >>> 0, h3 >>> 0, h4 >>> 0, h5 >>> 0, h6 >>> 0, h7 >>> 0];
}
function sha256Hex(str) {
  var words = sha256Words(str);
  var out = "";
  for (var i = 0; i < words.length; i++) {
    var h = words[i].toString(16);
    while (h.length < 8) h = "0" + h;
    out += h;
  }
  return out;
}

/** _bcs PoW: sha256(nonce + ":" + i) hex'i zeros tane '0' ile başlamalı. */
function solvePow(nonce, zeros) {
  var pre = "";
  for (var k = 0; k < zeros; k++) pre += "0";
  if (!pre) return "0";
  for (var i = 0; i < 2000000; i++) {
    if (sha256Hex(nonce + ":" + i).indexOf(pre) === 0) return String(i);
  }
  return null;
}

// ------------------------------------------------------------------ site

/* Nuvio yalnız progressive indirir; başlık çözümleme eski akışla aynı. */
function imdbOf(id, mediaType) {
  if (!/^\d+$/.test(String(id || ""))) return Promise.resolve(String(id || ""));
  var prop = mediaType === "movie" ? "P4947" : "P4983";
  var api = "https://www.wikidata.org/w/api.php?format=json";
  return text(api + "&action=query&list=search&srlimit=1&srsearch=" +
      encodeURIComponent("haswbstatement:" + prop + "=" + id))
    .then(function (body) {
      var hits = (JSON.parse(body).query || {}).search || [];
      if (!hits.length) return "";
      return text(api + "&action=wbgetclaims&entity=" + hits[0].title + "&property=P345");
    })
    .then(function (body) {
      if (!body) return "";
      var claims = (JSON.parse(body).claims || {}).P345 || [];
      for (var i = 0; i < claims.length; i++) {
        var snak = claims[i].mainsnak || {};
        if (snak.datavalue) return String(snak.datavalue.value || "");
      }
      return "";
    })
    .catch(function () {
      return "";
    });
}

/** Başlık + yıl (ajax-search eşleşmesinde yıl bonusu için). */
function resolveNameYear(id, mediaType) {
  var raw = String(id || "");
  if (/^__alt__:/.test(raw)) return Promise.resolve({ name: decodeURIComponent(raw.slice(8)), year: "" });
  var kind = mediaType === "tv" ? "series" : "movie";
  var imdbPromise = /^tt\d+$/.test(raw) ? Promise.resolve(raw) : imdbOf(raw, mediaType);
  return imdbPromise.then(function (imdb) {
    if (!imdb) return { name: "", year: "" };
    return text("https://v3-cinemeta.strem.io/meta/" + kind + "/" + imdb + ".json").then(function (body) {
      var meta = JSON.parse(body).meta || {};
      var year = String(meta.year || meta.releaseDate || meta.firstAired || "").slice(0, 4);
      return { name: String(meta.name || "").trim(), year: /^\d{4}$/.test(year) ? year : "" };
    }).catch(function () {
      return { name: "", year: "" };
    });
  }).catch(function () {
    return { name: "", year: "" };
  });
}

function metaOf(html, name) {
  var m = new RegExp('name="' + name + '" content="([^"]*)"').exec(String(html || ""));
  return m ? m[1] : "";
}

function isInterstitial(html) {
  return String(html || "").indexOf('name="_bc"') >= 0 && String(html || "").indexOf("/_bcs") >= 0;
}

function hasClearance() {
  var jar = cookieJar[hostOf(BASE)];
  return !!(jar && jar._bc_ok);
}

/** Interstitial HTML'ini çözer: _bcs JS'ini çek, PoW çöz, /_bc_verify'a POST et, sayfayı tekrar çek. */
function solveInterstitial(html, url) {
  var start = Date.now();
  var Bc = metaOf(html, "_bc"), N = metaOf(html, "_bn");
  var Z = parseInt(metaOf(html, "_bk") || "4", 10);
  var R = metaOf(html, "_br") || url;
  if (!Bc || !N) return Promise.resolve(html);
  return text(BASE + "/_bcs?t=" + encodeURIComponent(Bc), {
    referer: url,
    headers: { Accept: "*/*", "Sec-Fetch-Dest": "script", "Sec-Fetch-Mode": "no-cors", "Sec-Fetch-Site": "same-origin" }
  }).catch(function () { return ""; }).then(function () {
    var ans = solvePow(N, Z);
    if (ans === null) return html;
    var payload = {
      b: Bc, a: ans, t: Date.now() - start,
      m: 4, tc: 0, sc: 2,
      c: sha256Hex(UA).slice(0, 16),
      w: "Mozilla|ANGLE (NVIDIA, NVIDIA GeForce GTX 1050 Ti, OpenGL 4.5)|WebGL 1.0".slice(0, 80),
      au: "18.27463",
      pl: 5, hw: 8, dp: 1, sw: "1920x1080",
      tz: -180, tn: "Europe/Istanbul", lg: "tr-TR",
      wd: 0, ck: 1, pm: "prompt", vs: "visible",
      r: R
    };
    return text(BASE + "/_bc_verify", {
      method: "POST",
      referer: url,
      headers: { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" },
      body: JSON.stringify(payload)
    }).then(function (body) {
      var j = null;
      try { j = JSON.parse(body); } catch (e) {}
      if (j && j.ok) {
        return text(url, { referer: BASE + "/" }).catch(function () { return html; });
      }
      return html;
    }).catch(function () { return html; });
  });
}

/**
 * Oturumda _bc_ok yoksa sahte bir /bolum/ yoluyla clearance alır.
 * data-cfg'nin geçerli olması için sayfanın clearance sonrası çekilmesi gerekiyor
 * (doğrudan gelen film/dizi sayfalarındaki cfg doğrulanmamış oturumda reddediliyor).
 */
function ensureClearance() {
  if (hasClearance()) return Promise.resolve(true);
  var trigger = BASE + "/bolum/dizipal-1-sezon-1-bolum";
  return text(trigger, { referer: BASE + "/" }).then(function (html) {
    if (!isInterstitial(html)) return hasClearance();
    return solveInterstitial(html, trigger).then(function () { return hasClearance(); });
  }).catch(function () { return hasClearance(); });
}

function fetchPage(url) {
  return text(url, { referer: BASE + "/" }).then(function (html) {
    if (isInterstitial(html)) return solveInterstitial(html, url);
    if (hasClearance()) return html;
    return ensureClearance().then(function (ok) {
      if (!ok) return html;
      return text(url, { referer: BASE + "/" }).then(function (h2) {
        return isInterstitial(h2) ? solveInterstitial(h2, url) : h2;
      }).catch(function () { return html; });
    });
  });
}

/** GET /ajax-search?q= -> [{id,title,year,type("Film"|"Dizi"),url,...}] */
function searchAjax(name) {
  if (norm(name).length < 2) return Promise.resolve([]);
  return text(BASE + "/ajax-search?q=" + encodeURIComponent(name), {
    referer: BASE + "/",
    headers: { Accept: "application/json, text/plain, */*", "X-Requested-With": "XMLHttpRequest" }
  }).then(function (body) {
    try {
      var j = JSON.parse(body);
      return (j && j.results) || [];
    } catch (e) {
      return [];
    }
  }).catch(function () { return []; });
}

function pickResult(results, name, mediaType, year) {
  if (!results || !results.length) return null;
  var want = mediaType === "tv" ? "Dizi" : "Film";
  var typed = results.filter(function (r) { return String(r.type || "") === want; });
  var pool = typed.length ? typed : results;
  var target = norm(name);
  var exact = pool.filter(function (r) { return norm(r.title) === target; });
  var base = exact.length ? exact : pool.filter(function (r) {
    var t = norm(r.title);
    return t === target || t.indexOf(target + " ") === 0 || target.indexOf(t + " ") === 0;
  });
  if (!base.length) return exact.length ? exact[0] : null;
  if (year && base.length > 1) {
    for (var i = 0; i < base.length; i++) {
      if (String(base[i].year || "") === String(year)) return base[i];
    }
  }
  return base[0];
}

function slugify(name) {
  var map = { "ç": "c", "ğ": "g", "ı": "i", "ö": "o", "ş": "s", "ü": "u", "â": "a", "î": "i", "û": "u" };
  return String(name || "").toLowerCase()
    .replace(/[çğıöşüâîû]/g, function (c) { return map[c] || c; })
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * ajax-search'in bulamadığı başlıklar için slug tahmini dener
 * (ör. "The Last of Us": aramada stopword muamelesi görüyor ama /dizi/the-last-of-us var).
 */
function probeSlugHit(info, mediaType) {
  var names = [info.name, String(info.name || "").replace(/^the\s+/i, "")];
  var seen = {};
  var queue = [];
  names.forEach(function (n) {
    var s = slugify(n);
    if (s && !seen[s]) { seen[s] = 1; queue.push(s); }
  });
  var prefix = mediaType === "tv" ? "/dizi/" : "/film/";
  function next(i) {
    if (i >= queue.length) return Promise.resolve(null);
    var url = BASE + prefix + queue[i];
    return text(url, { referer: BASE + "/" }).then(function (html) {
      var title = (String(html).match(/<title>([^<]*)<\/title>/i) || [])[1] || "";
      var t = norm(title.replace(/izle.*$/i, ""));
      if (t && (t === norm(info.name) || t.indexOf(norm(info.name)) !== -1 || norm(info.name).indexOf(t) !== -1)) {
        return { url: url, title: info.name, type: mediaType === "tv" ? "Dizi" : "Film" };
      }
      return next(i + 1);
    }).catch(function () { return next(i + 1); });
  }
  return next(0);
}

/** Dizi sayfasındaki /bolum/<slug>-<S>-sezon-<E>-bolum linki. */
function findEpisodeLink(html, season, ep) {
  var exact = "-" + season + "-sezon-" + ep + "-bolum";
  var links = [];
  var re = /href="([^"]*\/bolum\/[^"]+)"/g;
  var m;
  while ((m = re.exec(String(html || ""))) !== null) links.push(m[1]);
  for (var i = 0; i < links.length; i++) {
    var slug = links[i].replace(/[?#].*$/, "");
    if (slug.slice(-exact.length) === exact || slug.slice(-(exact.length + 1)) === exact + "/") return slug;
  }
  for (var j = 0; j < links.length; j++) {
    if (links[j].indexOf(exact) !== -1) return links[j];
  }
  return null;
}

// ------------------------------------------------------------------ embed çözme

function parseJsString(s, i) {
  var out = "";
  var j = i + 1;
  while (j < s.length) {
    var c = s.charAt(j);
    if (c === "\\") {
      var n = s.charAt(++j);
      if (n === "n") out += "\n";
      else if (n === "r") out += "\r";
      else if (n === "t") out += "\t";
      else if (n === "x") { out += String.fromCharCode(parseInt(s.substr(j + 1, 2), 16)); j += 2; }
      else if (n === "u") { out += String.fromCharCode(parseInt(s.substr(j + 1, 4), 16)); j += 4; }
      else out += n;
      j++;
      continue;
    }
    if (c === "'") break;
    out += c;
    j++;
  }
  return { value: out, end: j + 1 };
}

/** Dean Edwards packer (imagestoo/fireplayer) -> açılmış JS, yoksa "". */
function unpackPacked(html) {
  try {
    var s = String(html || "");
    var start = s.indexOf("eval(function(p,a,c,k,e,d)");
    if (start < 0) return "";
    var callIdx = s.indexOf("}('", start);
    if (callIdx < 0) return "";
    var pRes = parseJsString(s, callIdx + 2);
    var m = s.slice(pRes.end).match(/^,(\d+),(\d+),/);
    if (!m) return "";
    var radix = parseInt(m[1], 10), count = parseInt(m[2], 10);
    var dRes = parseJsString(s, pRes.end + m[0].length);
    var dict = dRes.value.split("|");
    var enc = function (c) {
      return (c < radix ? "" : enc(parseInt(c / radix, 10))) +
        ((c = c % radix) > 35 ? String.fromCharCode(c + 29) : c.toString(36));
    };
    var out = pRes.value;
    for (var ci = count - 1; ci >= 0; ci--) {
      if (dict[ci]) out = out.replace(new RegExp("\\b" + enc(ci) + "\\b", "g"), dict[ci]);
    }
    return out;
  } catch (e) {
    return "";
  }
}

var SUB_LANG = { tur: "Turkish", tr: "Turkish", eng: "English", en: "English", ara: "Arabic", ar: "Arabic", rus: "Russian", ru: "Russian", fre: "French", fr: "French", ger: "German", de: "German", spa: "Spanish", es: "Spanish", ita: "Italian", it: "Italian", por: "Portuguese", pt: "Portuguese", hin: "Hindi", hi: "Hindi", jpn: "Japanese", ja: "Japanese", kor: "Korean", ko: "Korean" };
function subFromFile(file) {
  var m = /_([a-z]{2,3})\.(vtt|srt|ass)(\?|#|$)/i.exec(String(file || ""));
  var lang = m ? (SUB_LANG[m[1].toLowerCase()] || m[1]) : "Unknown";
  return { url: file, language: lang, name: lang };
}

function extractTracks(html) {
  var out = [];
  var re = /\{[^{}]*file\s*:\s*"([^"]+\.(?:vtt|srt|ass)[^"]*)"[^{}]*\}/gi;
  var m;
  while ((m = re.exec(String(html || ""))) !== null) {
    var obj = m[0];
    var label = (obj.match(/label\s*:\s*"([^"]+)"/) || [])[1] || "";
    var sub = subFromFile(m[1]);
    if (label) { sub.language = label; sub.name = label; }
    out.push(sub);
  }
  return out;
}

/**
 * Embed sayfasından gerçek stream URL'si çözer.
 * 1) Packed FirePlayer: unpack -> FirePlayer(ID) -> POST /player/index.php?do=getVideo -> securedLink
 * 2) Düz jwplayer/xupload: file:"...m3u8|mp4"
 */
function resolveEmbed(embedUrl, pageUrl) {
  return text(embedUrl, {
    referer: pageUrl,
    headers: { Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8" }
  }).then(function (html) {
    var unpacked = unpackPacked(html);
    if (unpacked) {
      var fm = unpacked.match(/FirePlayer\("([^"]+)"/);
      if (fm) {
        var eo = origin(embedUrl);
        var body = "hash=" + encodeURIComponent(fm[1]) + "&r=" + encodeURIComponent(pageUrl);
        return text(eo + "/player/index.php?data=" + encodeURIComponent(fm[1]) + "&do=getVideo", {
          method: "POST",
          referer: embedUrl,
          headers: { "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8", "X-Requested-With": "XMLHttpRequest", Origin: eo },
          body: body
        }).then(function (resp) {
          var j = null;
          try { j = JSON.parse(resp); } catch (e) {}
          var u = j && (j.securedLink || j.videoSource) || "";
          if (u && /^https?:/.test(u)) return { url: u, subs: extractTracks(unpacked) };
          return null;
        }).catch(function () { return null; });
      }
    }
    var files = [];
    var re = /file\s*:\s*"([^"]+)"/g;
    var m;
    while ((m = re.exec(html)) !== null) files.push(m[1]);
    var video = null;
    for (var i = 0; i < files.length && !video; i++) if (/\.m3u8(\?|#|$)/i.test(files[i])) video = files[i];
    for (var j2 = 0; j2 < files.length && !video; j2++) if (/\.mp4(\?|#|$)/i.test(files[j2])) video = files[j2];
    if (!video) {
      var gm = html.match(/https?:\/\/[^\s"'\\]+\.m3u8[^\s"'\\]*/);
      if (gm) video = gm[0];
    }
    if (!video) return null;
    return { url: video, subs: extractTracks(html) };
  }).catch(function () { return null; });
}

// ------------------------------------------------------------------ HLS master

/** Cinema-aspect masters still read as their ladder rung, so label by width first. */
function label(width, height) {
  if (width >= 3400) return "2160p";
  if (width >= 1700) return "1080p";
  if (width >= 1100) return "720p";
  return height ? height + "p" : "1080p";
}

function variants(master, playlist) {
  if (/TYPE=AUDIO|AUDIO=/i.test(String(playlist || ""))) return [];
  var list = [];
  var size = null;
  var lines = String(playlist || "").split(/\r?\n/);
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i].trim();
    if (line.indexOf("#EXT-X-STREAM-INF") === 0) {
      var m = /RESOLUTION=(\d+)x(\d+)/.exec(line);
      size = m ? label(parseInt(m[1], 10), parseInt(m[2], 10)) : null;
      continue;
    }
    if (!line || line.charAt(0) === "#" || !size) continue;
    list.push({ quality: size, url: abs(master, line) });
    size = null;
  }
  return list;
}

function maxLabel(playlist) {
  var best = null;
  var re = /RESOLUTION=(\d+)x(\d+)/g;
  var m;
  while ((m = re.exec(String(playlist || ""))) !== null) {
    var w = parseInt(m[1], 10), h = parseInt(m[2], 10);
    if (!best || w > best.w) best = { w: w, h: h };
  }
  return best ? label(best.w, best.h) : "1080p";
}

/** Master playlist'i çekip satırlara böler; çok sesli master tek satır (max kalite etiketi) döner. */
function masterRows(url, headers) {
  return text(url, { headers: headers }).then(function (body) {
    if (body.indexOf("#EXTM3U") !== 0) return [{ url: url, quality: "1080p" }];
    if (body.indexOf("#EXT-X-STREAM-INF") >= 0) {
      var rows = variants(url, body);
      if (rows.length) return rows;
      return [{ url: url, quality: maxLabel(body) }];
    }
    return [{ url: url, quality: "1080p" }];
  }).catch(function () {
    return [{ url: url, quality: "1080p" }];
  });
}

function getStreams(tmdbId, mediaType, season, episode) {
  var mt = mediaType === "series" ? "tv" : (mediaType === "tv" ? "tv" : "movie");
  var want = parseInt(season, 10) || 1;
  var wantEp = parseInt(episode, 10) || 1;
  var pageUrl = null;
  var embedUrlForHeaders = null;
  var subs = [];

  function tryConfig(html) {
    var cfg = (String(html || "").match(/data-cfg="([^"]+)"/) || [])[1];
    if (!cfg) return Promise.resolve(null);
    return text(BASE + "/ajax-player-config", {
      method: "POST",
      referer: pageUrl,
      headers: { "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" },
      body: "cfg=" + encodeURIComponent(cfg)
    }).then(function (body) {
      var j = null;
      try { j = JSON.parse(body); } catch (e) {}
      return (j && j.success && j.config) || null;
    }).catch(function () { return null; });
  }

  return resolveNameYear(tmdbId, mt).then(function (info) {
    if (!info || !info.name) return null;
    return searchAjax(info.name).then(function (results) {
      var hit = pickResult(results, info.name, mt, info.year);
      if (hit) return hit;
      // "The Matrix" / "The Last of Us" gibi: artikel düşürülmüş başlıkla tekrar
      var stripped = info.name.replace(/^the\s+/i, "");
      var chain = stripped !== info.name
        ? searchAjax(stripped).then(function (r2) { return pickResult(r2, stripped, mt, info.year); })
        : Promise.resolve(null);
      return chain.then(function (h2) {
        return h2 || probeSlugHit(info, mt);
      });
    }).then(function (hit) {
      if (!hit) return null;
      pageUrl = /^https?:/.test(hit.url || "") ? hit.url : abs(BASE + "/", hit.url || "");
      if (mt !== "tv") {
        return fetchPage(pageUrl);
      }
      // Dizi: bölüm linkini sayfadan bul, yoksa deterministik kur
      return fetchPage(pageUrl).then(function (seriesHtml) {
        var link = findEpisodeLink(seriesHtml, want, wantEp);
        if (link) {
          pageUrl = abs(BASE, link);
        } else {
          var slug = String(pageUrl).replace(/\/+$/, "").split("/").pop();
          pageUrl = BASE + "/bolum/" + slug + "-" + want + "-sezon-" + wantEp + "-bolum";
        }
        return fetchPage(pageUrl);
      });
    }).then(function (html) {
      if (!html) return [];
      return tryConfig(html).then(function (config) {
        if (config) return config;
        // cfg reddedildiyse sayfayı taze çekip bir kez daha dene
        return fetchPage(pageUrl).then(tryConfig);
      });
    }).then(function (config) {
      if (!config || !config.v) return [];
      var v = String(config.v);
      var t = String(config.t || "embed");
      var direct = null;
      if ((t === "m3u8" || t === "mp4") && /^https?:/.test(v)) {
        direct = { url: v, subs: [] };
        embedUrlForHeaders = pageUrl;
      } else {
        var embedUrl = v;
        if (v.indexOf("<iframe") >= 0) {
          embedUrl = (v.match(/src="([^"]+)"/) || [])[1] || "";
        }
        if (embedUrl.slice(0, 2) === "//") embedUrl = "https:" + embedUrl;
        if (!/^https?:/.test(embedUrl)) return [];
        embedUrlForHeaders = embedUrl;
        return resolveEmbed(embedUrl, pageUrl);
      }
      return direct;
    }).then(function (resolved) {
      if (!resolved || !resolved.url) return [];
      subs = resolved.subs || [];
      var eo = origin(embedUrlForHeaders || resolved.url) || origin(resolved.url);
      var streamHeaders = {
        "User-Agent": UA,
        Referer: embedUrlForHeaders || (eo + "/"),
        Origin: eo || BASE,
        Accept: "*/*",
        "Sec-Fetch-Dest": "empty",
        "Sec-Fetch-Mode": "cors",
        "Sec-Fetch-Site": "same-origin"
      };
      return masterRows(resolved.url, streamHeaders).then(function (rows) {
        var out = [];
        var seen = {};
        for (var i = 0; i < rows.length; i++) {
          var row = rows[i];
          if (!row || seen[row.url]) continue;
          seen[row.url] = 1;
          var isM3u8 = /\.m3u8(\?|#|$)/i.test(row.url);
          out.push({
            name: "DiziPal",
            title: "DiziPal - " + row.quality + " [HLS]",
            url: isM3u8 ? hlsNoDownload(row.url) : row.url,
            quality: row.quality,
            headers: streamHeaders,
            ...(subs.length && { subtitles: subs })
          });
        }
        return out;
      });
    });
  }).catch(function (e) {
      console.log("[bb-nuvio][dizipal] " + (e && e.message));
      return [];
    });
}

module.exports = { getStreams };

/* NuvioMobile always calls getStreams with args.tmdbId (JsBindings.kt); the
   value is a numeric TMDB id after TmdbService.ensureTmdbId. Resolve it to
   IMDb so the existing Cinemeta/title flow keeps working. */
var __origGetStreams = module.exports.getStreams;
module.exports.getStreams = function (id, mediaType, season, episode) {
  var raw = String(id || "");
  var mt = mediaType === "series" ? "tv" : mediaType;
  if (!/^\d+$/.test(raw)) {
    try {
      return Promise.resolve(__origGetStreams(raw, mt, season, episode)).catch(function () { return []; });
    } catch (e) {
      return Promise.resolve([]);
    }
  }
  var tv = mt !== "movie";
  var headers = { "User-Agent": "BigBullNuvio/1.0 (https://github.com/F0Rextasy/bigbullapp-cs)", "Accept": "application/json" };
  var key = typeof TMDB_API_KEY !== "undefined" ? TMDB_API_KEY : "";
  var api = "https://www.wikidata.org/w/api.php?format=json";
  var prop = tv ? "P4983" : "P4947";
  function fromTmdb() {
    if (!key) return Promise.resolve("");
    return fetch("https://api.themoviedb.org/3/" + (tv ? "tv" : "movie") + "/" + raw + "/external_ids?api_key=" + encodeURIComponent(key), { headers: headers })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (json) { return String((json && json.imdb_id) || ""); })
      .catch(function () { return ""; });
  }
  function fromWikidata() {
    return fetch(api + "&action=query&list=search&srlimit=1&srsearch=" + encodeURIComponent("haswbstatement:" + prop + "=" + raw), { headers: headers })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (json) {
        var hits = (json && json.query && json.query.search) || [];
        if (!hits.length) return "";
        return fetch(api + "&action=wbgetentities&props=claims&ids=" + hits[0].title, { headers: headers });
      })
      .then(function (r) { return r && r.ok ? r.json() : null; })
      .then(function (json) {
        var entities = (json && json.entities) || {};
        for (var entity in entities) {
          var rows = ((entities[entity] || {}).claims || {}).P345 || [];
          for (var i = 0; i < rows.length; i++) {
            var value = rows[i] && rows[i].mainsnak && rows[i].mainsnak.datavalue && rows[i].mainsnak.datavalue.value;
            if (/^tt\d+$/.test(String(value || ""))) return value;
          }
        }
        return "";
      })
      .catch(function () { return ""; });
  }
  function fromTmdbTitle() {
    if (!key) return Promise.resolve("");
    return fetch("https://api.themoviedb.org/3/" + (tv ? "tv" : "movie") + "/" + raw + "?api_key=" + encodeURIComponent(key) + "&language=tr-TR", { headers: headers })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (json) {
        var t = (json && (json.original_name || json.name || json.original_title || json.title)) || "";
        return t ? "__alt__:" + encodeURIComponent(t) : "";
      })
      .catch(function () { return ""; });
  }
  return fromTmdb().then(function (imdb) { return imdb || fromWikidata(); }).then(function (imdb) { return imdb || fromTmdbTitle(); }).then(function (imdb) {
    try {
      return Promise.resolve(__origGetStreams(imdb || raw, mt, season, episode)).catch(function () { return []; });
    } catch (e) {
      return [];
    }
  }).catch(function () { return []; });
};

/* Cinemeta basligi yerellestirir ("Gibi" -> "As If"); sonuc bossa Wikidata TR/EN basliklariyla yeniden dene. */
function __altTitles(raw, mediaType) {
  var wdHeaders = { "User-Agent": "BigBullNuvio/1.0 (https://github.com/F0Rextasy/bigbullapp-cs)", "Accept": "application/json" };
  var h = { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36", "Accept": "application/json" };
  var api = "https://www.wikidata.org/w/api.php?format=json";
  var stmt = /^tt\d+$/.test(raw) ? "P345=" + raw : (mediaType === "movie" ? "P4947=" : "P4983=") + raw;
  var wd = fetch(api + "&action=query&list=search&srlimit=1&srsearch=" + encodeURIComponent("haswbstatement:" + stmt), { headers: wdHeaders })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (j) {
      var hits = (j && j.query && j.query.search) || [];
      if (!hits.length) return null;
      return fetch(api + "&action=wbgetentities&props=labels|aliases&languages=tr|en&ids=" + hits[0].title, { headers: wdHeaders }).then(function (r) { return r.ok ? r.json() : null; });
    })
    .then(function (j) {
      var res = [], ents = (j && j.entities) || {}, k, l, a, i;
      for (k in ents) {
        l = ents[k].labels || {}; a = ents[k].aliases || {};
        if (l.tr && l.tr.value) res.push(l.tr.value);
        if (l.en && l.en.value) res.push(l.en.value);
        for (i = 0; i < (a.tr || []).length && i < 2; i++) res.push(a.tr[i].value);
      }
      return res;
    }).catch(function () { return []; });
  var imdb = /^tt\d+$/.test(raw)
    ? fetch("https://v3.sg.media-imdb.com/suggestion/t/" + raw + ".json", { headers: h })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (j) { return (j && j.d && j.d[0] && j.d[0].l) ? [j.d[0].l] : []; })
        .catch(function () { return []; })
    : Promise.resolve([]);
  var tvm = /^tt\d+$/.test(raw) && mediaType !== "movie"
    ? fetch("https://api.tvmaze.com/lookup/shows?imdb=" + raw, { headers: h })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (j) { return (j && j.name) ? [j.name] : []; })
        .catch(function () { return []; })
    : Promise.resolve([]);
  return Promise.all([wd, imdb, tvm]).then(function (lists) {
    var out = [], seen = {};
    for (var i = 0; i < lists.length; i++) {
      for (var j = 0; j < lists[i].length; j++) {
        var v = String(lists[i][j] || "").replace(/\s*\([^)]*\)\s*$/, "").trim();
        if (v && !seen[v.toLowerCase()]) { seen[v.toLowerCase()] = 1; out.push(v); }
      }
    }
    return out;
  });
}
var __cinemetaGetStreams = module.exports.getStreams;
module.exports.getStreams = function (id, mediaType, season, episode) {
  var raw = String(id || "");
  try {
    if (/^__alt__:/.test(raw)) return Promise.resolve(__cinemetaGetStreams(raw, mediaType, season, episode)).catch(function () { return []; });
    function tryPrimary() {
      if (!/^tt\d+$/.test(raw)) return Promise.resolve(__cinemetaGetStreams(raw, mediaType, season, episode)).catch(function () { return []; });
      var h = { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36", "Accept": "application/json" };
      return fetch("https://v3.sg.media-imdb.com/suggestion/t/" + raw + ".json", { headers: h })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (j) {
          var t = j && j.d && j.d[0] && j.d[0].l ? String(j.d[0].l).replace(/\s*\([^)]*\)\s*$/, "").trim() : "";
          return t ? __cinemetaGetStreams("__alt__:" + encodeURIComponent(t), mediaType, season, episode) : [];
        })
        .catch(function () { return []; })
        .then(function (streams) {
          return (streams && streams.length) ? streams : __cinemetaGetStreams(raw, mediaType, season, episode);
        });
    }
    return tryPrimary().then(function (streams) {
      if (streams && streams.length) return streams;
      return __altTitles(raw, mediaType).then(function (titles) {
        var chain = Promise.resolve([]);
        titles.forEach(function (t) {
          chain = chain.then(function (out) {
            return out.length ? out : __cinemetaGetStreams("__alt__:" + encodeURIComponent(t), mediaType, season, episode);
          });
        });
        return chain;
      });
    }).catch(function () { return []; });
  } catch (e) {
    return Promise.resolve([]);
  }
};

/* Dil etiketi (AGENTS.md): Nuvio karti "quality \u2022 ..." satirini gosterir; dil etiketi kalitenin yanina yazilir. */
var __subOnly = false;
var __langLabeled = module.exports.getStreams;
module.exports.getStreams = function (id, mediaType, season, episode) {
  try {
    return Promise.resolve(__langLabeled.apply(this, arguments)).then(function (streams) {
      return (streams || []).map(function (s) {
        if (!s) return s;
        var hay = String(s.title || "") + " " + String(s.name || "");
        var tags = [];
        if (/dublaj/i.test(hay)) tags.push("TR Dublaj");
        if (/altyaz/i.test(hay) || (s.subtitles && s.subtitles.length) || (!tags.length && __subOnly)) tags.push("Altyaz\u0131l\u0131");
        if (!tags.length) return s;
        var q = String(s.quality || "").replace(/\s*\u2022.*$/, "") || "auto";
        s.quality = q + " \u2022 " + tags.join(" \u2022 ");
        return s;
      });
    }).catch(function () { return []; });
  } catch (e) {
    return Promise.resolve([]);
  }
};
