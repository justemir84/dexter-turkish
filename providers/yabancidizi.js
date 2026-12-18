/**
 * YabanciDizi — Nuvio provider
 *
 * Kaynak: https://github.com/falsisdev/anthology :: providers/yabancidizi.js
 * Site:   https://yabancidizi.news/
 *
 * Anthology surumu esbuild ciktilari (arrow, generator, globalThis) kullandigi
 * icin birebir kopyalanmadi; ayni akis ES5 + Promise ile yeniden yazildi.
 *
 * Akis:
 *   TMDB baslik -> POST /search?qr= -> /dizi/<slug>/sezon-S/bolum-E
 *   -> VidMoly dl/embed -> file: "...m3u8"
 *
 * Cikti: diger provider'larla ayni sozlesme (getStreams), dil/kalite
 * etiketleri title/name icinde.
 */

var UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML like Gecko) Chrome/120.0.0.0 Safari/537.36";
var BASE = "https://yabancidizi.news";
var VIDMOLY = "https://vidmoly.biz";
var TMDB_KEY = "500330721680edb6d5f7f12ba7cd9023";
var NET_TIMEOUT = 8000;

function withTimeout(promise, ms) {
  return new Promise(function (resolve, reject) {
    var done = false;
    var timer = setTimeout(function () {
      if (!done) { done = true; reject(new Error("timeout")); }
    }, ms || NET_TIMEOUT);
    promise.then(function (value) {
      if (!done) { done = true; clearTimeout(timer); resolve(value); }
    }, function (err) {
      if (!done) { done = true; clearTimeout(timer); reject(err); }
    });
  });
}

function request(url, opts) {
  var o = opts || {};
  var headers = { "User-Agent": UA, "Accept-Language": "tr-TR,tr;q=0.9,en;q=0.8" };
  var k;
  if (o.headers) for (k in o.headers) headers[k] = o.headers[k];
  if (headers["X-Requested-With"]) {
    if (!headers["Sec-Fetch-Dest"]) headers["Sec-Fetch-Dest"] = "empty";
    if (!headers["Sec-Fetch-Mode"]) headers["Sec-Fetch-Mode"] = "cors";
    if (!headers["Sec-Fetch-Site"]) headers["Sec-Fetch-Site"] = "same-origin";
  }
  return withTimeout(fetch(url, {
    method: o.method || "GET",
    headers: headers,
    body: o.body
  }).then(function (r) {
    if (!r.ok) throw new Error("HTTP " + r.status + " " + url);
    return r.text();
  }));
}

// Yonlendirme sonrasi final URL'i de dondurur (api/drive -> molystream embed).
function requestFinal(url, opts) {
  var o = opts || {};
  var headers = { "User-Agent": UA, "Accept-Language": "tr-TR,tr;q=0.9,en;q=0.8" };
  var k;
  if (o.headers) for (k in o.headers) headers[k] = o.headers[k];
  return withTimeout(fetch(url, {
    method: o.method || "GET",
    headers: headers,
    body: o.body
  }).then(function (r) {
    if (!r.ok) throw new Error("HTTP " + r.status + " " + url);
    return r.text().then(function (t) { return { text: t, url: r.url || url }; });
  }));
}

function absUrl(base, rel) {
  rel = String(rel || "");
  if (/^https?:\/\//i.test(rel)) return rel;
  if (/^\/\//.test(rel)) return "https:" + rel;
  var schemeIdx = base.indexOf("://");
  var hostStart = schemeIdx === -1 ? 0 : schemeIdx + 3;
  var pathStart = base.indexOf("/", hostStart);
  if (pathStart === -1) return base + "/" + rel.replace(/^\//, "");
  if (rel.charAt(0) === "/") return base.slice(0, pathStart) + rel;
  var clean = base.split("#")[0].split("?")[0];
  return clean.slice(0, clean.lastIndexOf("/") + 1) + rel;
}

function parseJson(body) {
  try { return JSON.parse(body); } catch (e) { return null; }
}

function arrayOf(v) {
  return Object.prototype.toString.call(v) === "[object Array]";
}

function has(list, value) {
  for (var i = 0; i < list.length; i++) if (list[i] === value) return true;
  return false;
}

function ultraClean(str) {
  if (!str) return "";
  return String(str).toLowerCase()
    .replace(/[ıİ]/g, "i").replace(/[üÜ]/g, "u").replace(/[öÖ]/g, "o")
    .replace(/[şŞ]/g, "s").replace(/[ğĞ]/g, "g").replace(/[çÇ]/g, "c")
    .replace(/[^a-z0-9]/g, "");
}

function isTv(mediaType) {
  return mediaType === "tv" || mediaType === "series";
}

// ---------------------------------------------------------------- TMDB

function tmdbByNumeric(numericId, tv) {
  var kind = tv ? "tv" : "movie";
  var url = "https://api.themoviedb.org/3/" + kind + "/" + encodeURIComponent(numericId) +
    "?api_key=" + TMDB_KEY + "&language=tr-TR";
  return request(url).then(function (body) {
    var d = parseJson(body) || {};
    return {
      title: d.name || d.title || "",
      origTitle: d.original_name || d.original_title || "",
      numericId: numericId
    };
  }).catch(function () {
    return { title: "", origTitle: "", numericId: numericId };
  });
}

function tmdbInfo(id, mediaType) {
  var raw = String(id || "").trim();
  if (raw.indexOf(":") !== -1) raw = raw.split(":")[0];
  var tv = isTv(mediaType);

  if (raw.indexOf("tt") !== 0) return tmdbByNumeric(raw, tv);

  var findUrl = "https://api.themoviedb.org/3/find/" + encodeURIComponent(raw) +
    "?api_key=" + TMDB_KEY + "&external_source=imdb_id";
  return request(findUrl).then(function (body) {
    var d = parseJson(body) || {};
    var list = tv ? (d.tv_results || []) : (d.movie_results || []);
    var item = list[0];
    if (!item) return { title: "", origTitle: "", numericId: null };
    return {
      title: item.name || item.title || "",
      origTitle: item.original_name || item.original_title || "",
      numericId: item.id
    };
  }).then(function (info) {
    if (info.numericId && (!info.title || !info.origTitle)) {
      return tmdbByNumeric(info.numericId, tv).then(function (extra) {
        return {
          title: info.title || extra.title,
          origTitle: info.origTitle || extra.origTitle,
          numericId: info.numericId
        };
      });
    }
    return info;
  }).catch(function () {
    return { title: "", origTitle: "", numericId: null };
  });
}

// --------------------------------------------------------------- arama

function searchSite(query) {
  var url = BASE + "/search?qr=" + encodeURIComponent(query);
  return request(url, {
    method: "POST",
    headers: {
      "X-Requested-With": "XMLHttpRequest",
      "Accept": "application/json, text/javascript, */*; q=0.01",
      "Referer": BASE + "/",
      "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8"
    },
    body: "qr=" + encodeURIComponent(query)
  }).then(function (body) {
    var d = parseJson(body);
    return (d && d.data && arrayOf(d.data.result)) ? d.data.result : [];
  }).catch(function () { return []; });
}

// Arama JSON donmezse ana sayfadaki dizi kartlarindan sonuc uret.
function homeResults() {
  return request(BASE + "/", { headers: { "Referer": BASE + "/" } }).then(function (html) {
    var re = /<a[^>]+href=["'](?:https?:\/\/[^"'/]+)?\/?dizi\/([^"'/]+)["'][^>]*>([\s\S]*?)<\/a>/gi;
    var out = [], seen = {}, m, slug, name;
    while ((m = re.exec(html)) !== null) {
      slug = m[1];
      if (!slug || slug.indexOf("tur/") === 0 || seen[slug]) continue;
      seen[slug] = 1;
      name = m[2].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
      if (name) out.push({ s_name: name, s_link: slug });
    }
    return out;
  }).catch(function () { return []; });
}

function pickShow(results, query) {
  var clean = ultraClean(query);
  var i, cleanRow;
  for (i = 0; i < results.length; i++) {
    cleanRow = ultraClean(results[i].s_name);
    if (cleanRow && cleanRow === clean) return results[i];
  }
  for (i = 0; i < results.length; i++) {
    cleanRow = ultraClean(results[i].s_name);
    if (cleanRow && (cleanRow.indexOf(clean) !== -1 || clean.indexOf(cleanRow) !== -1)) return results[i];
  }
  return results.length ? results[0] : null;
}

// --------------------------------------------------------------- akislar

// ---- MolyStream AES cozer (CryptoJS OpenSSL salted formati, saf JS) ----
function md5Bytes(input) {
  function rl(x, c) { return (x << c) | (x >>> (32 - c)); }
  var S = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
    5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
    6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21
  ];
  var K = [];
  for (var ki = 0; ki < 64; ki++) K[ki] = Math.floor(Math.abs(Math.sin(ki + 1)) * 4294967296) | 0;
  var a0 = 0x67452301 | 0, b0 = 0xefcdab89 | 0, c0 = 0x98badcfe | 0, d0 = 0x10325476 | 0;
  var len = input.length;
  var paddedLen = (((len + 9 + 63) >> 6) << 6);
  var msg = new Uint8Array(paddedLen);
  for (var mi = 0; mi < len; mi++) msg[mi] = input[mi];
  msg[len] = 0x80;
  var dv = new DataView(msg.buffer);
  dv.setUint32(paddedLen - 8, (len << 3) >>> 0, true);
  dv.setUint32(paddedLen - 4, Math.floor(len / 0x20000000) >>> 0, true);
  var w = new Uint32Array(16);
  for (var chunk = 0; chunk < paddedLen; chunk += 64) {
    for (var wi = 0; wi < 16; wi++) w[wi] = dv.getUint32(chunk + wi * 4, true);
    var A = a0, B = b0, C = c0, D = d0;
    for (var i = 0; i < 64; i++) {
      var F, g;
      if (i < 16) { F = (B & C) | (~B & D); g = i; }
      else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) % 16; }
      else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) % 16; }
      else { F = C ^ (B | ~D); g = (7 * i) % 16; }
      var tmp = D;
      D = C; C = B;
      B = (B + rl((A + F + K[i] + w[g]) | 0, S[i])) | 0;
      A = tmp;
    }
    a0 = (a0 + A) | 0; b0 = (b0 + B) | 0; c0 = (c0 + C) | 0; d0 = (d0 + D) | 0;
  }
  var out = new Uint8Array(16);
  var od = new DataView(out.buffer);
  od.setUint32(0, a0 >>> 0, true); od.setUint32(4, b0 >>> 0, true);
  od.setUint32(8, c0 >>> 0, true); od.setUint32(12, d0 >>> 0, true);
  return out;
}

var AES_INV_SBOX = null;
function aesTables() {
  if (AES_INV_SBOX) return AES_INV_SBOX;
  function gfMul(a, b) {
    var p = 0;
    for (var i = 0; i < 8; i++) {
      if (b & 1) p ^= a;
      var hi = a & 0x80;
      a = (a << 1) & 0xff;
      if (hi) a ^= 0x1b;
      b >>= 1;
    }
    return p;
  }
  function gfInv(a) {
    if (a === 0) return 0;
    var r = 1;
    for (var i = 0; i < 254; i++) r = gfMul(r, a);
    return r;
  }
  var sbox = new Uint8Array(256);
  var invSbox = new Uint8Array(256);
  for (var i = 0; i < 256; i++) {
    var v = gfInv(i);
    var s = v;
    s ^= (((v << 1) | (v >> 7)) & 0xff);
    s ^= (((v << 2) | (v >> 6)) & 0xff);
    s ^= (((v << 3) | (v >> 5)) & 0xff);
    s ^= (((v << 4) | (v >> 4)) & 0xff);
    s ^= 0x63;
    sbox[i] = s & 0xff;
    invSbox[s & 0xff] = i;
  }
  AES_INV_SBOX = { sbox: sbox, invSbox: invSbox, gfMul: gfMul };
  return AES_INV_SBOX;
}

function aesDecryptCbc(data, key, iv) {
  var T = aesTables();
  var sbox = T.sbox, invSbox = T.invSbox, gfMul = T.gfMul;
  var Nk = key.length / 4;
  var Nr = Nk + 6;
  var Rcon = [0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1b, 0x36];
  var w = new Uint8Array(16 * (Nr + 1));
  for (var ki = 0; ki < key.length; ki++) w[ki] = key[ki];
  var bytes = Nk * 4;
  var total = 16 * (Nr + 1);
  var rconIter = 0;
  while (bytes < total) {
    var t0 = w[bytes - 4], t1 = w[bytes - 3], t2 = w[bytes - 2], t3 = w[bytes - 1];
    if (bytes % (Nk * 4) === 0) {
      var u0 = sbox[t1] ^ Rcon[rconIter++], u1 = sbox[t2], u2 = sbox[t3], u3 = sbox[t0];
      t0 = u0; t1 = u1; t2 = u2; t3 = u3;
    } else if (Nk > 6 && bytes % (Nk * 4) === 16) {
      t0 = sbox[t0]; t1 = sbox[t1]; t2 = sbox[t2]; t3 = sbox[t3];
    }
    w[bytes] = w[bytes - Nk * 4] ^ t0; bytes++;
    w[bytes] = w[bytes - Nk * 4] ^ t1; bytes++;
    w[bytes] = w[bytes - Nk * 4] ^ t2; bytes++;
    w[bytes] = w[bytes - Nk * 4] ^ t3; bytes++;
  }
  function decryptBlock(input, outArr, outOff) {
    var state = new Uint8Array(16);
    var i, t;
    for (i = 0; i < 16; i++) state[i] = input[i];
    function addRoundKey(round) {
      for (var j = 0; j < 16; j++) state[j] ^= w[round * 16 + j];
    }
    function invShiftRows() {
      t = state[13]; state[13] = state[9]; state[9] = state[5]; state[5] = state[1]; state[1] = t;
      var a2 = state[2], b2 = state[6], c2 = state[10], d2 = state[14];
      state[2] = c2; state[6] = d2; state[10] = a2; state[14] = b2;
      t = state[3]; state[3] = state[7]; state[7] = state[11]; state[11] = state[15]; state[15] = t;
    }
    function invSubBytes() { for (var j = 0; j < 16; j++) state[j] = invSbox[state[j]]; }
    function invMixColumns() {
      for (var c = 0; c < 4; c++) {
        var idx = c * 4;
        var a0 = state[idx], a1 = state[idx + 1], a2 = state[idx + 2], a3 = state[idx + 3];
        state[idx] = gfMul(a0, 14) ^ gfMul(a1, 11) ^ gfMul(a2, 13) ^ gfMul(a3, 9);
        state[idx + 1] = gfMul(a0, 9) ^ gfMul(a1, 14) ^ gfMul(a2, 11) ^ gfMul(a3, 13);
        state[idx + 2] = gfMul(a0, 13) ^ gfMul(a1, 9) ^ gfMul(a2, 14) ^ gfMul(a3, 11);
        state[idx + 3] = gfMul(a0, 11) ^ gfMul(a1, 13) ^ gfMul(a2, 9) ^ gfMul(a3, 14);
      }
    }
    addRoundKey(Nr);
    for (var round = Nr - 1; round >= 1; round--) {
      invShiftRows();
      invSubBytes();
      addRoundKey(round);
      invMixColumns();
    }
    invShiftRows();
    invSubBytes();
    addRoundKey(0);
    for (i = 0; i < 16; i++) outArr[outOff + i] = state[i];
  }
  var out = new Uint8Array(data.length);
  var prev = new Uint8Array(iv.length >= 16 ? 16 : iv.length);
  for (var pi = 0; pi < 16 && pi < iv.length; pi++) prev[pi] = iv[pi];
  var block = new Uint8Array(16);
  var dec = new Uint8Array(16);
  for (var off = 0; off + 16 <= data.length; off += 16) {
    for (var bi = 0; bi < 16; bi++) block[bi] = data[off + bi];
    decryptBlock(block, dec, 0);
    for (var bj = 0; bj < 16; bj++) out[off + bj] = dec[bj] ^ prev[bj];
    for (var bk = 0; bk < 16; bk++) prev[bk] = block[bk];
  }
  return out;
}

var B64CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function b64DecodeBytes(s) {
  var clean = String(s || "").replace(/-/g, "+").replace(/_/g, "/").replace(/[^A-Za-z0-9+/]/g, "");
  var out = [], acc = 0, bits = 0;
  for (var i = 0; i < clean.length; i++) {
    var v = B64CHARS.indexOf(clean.charAt(i));
    if (v < 0) continue;
    acc = (acc << 6) | v; bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((acc >> bits) & 0xff);
      acc &= (1 << bits) - 1;
    }
  }
  var u8 = new Uint8Array(out.length);
  for (var j = 0; j < out.length; j++) u8[j] = out[j];
  return u8;
}

function utf8EncodeBytes(s) {
  var bytes = [];
  for (var i = 0; i < s.length; i++) {
    var c = s.charCodeAt(i);
    if (c < 0x80) bytes.push(c);
    else if (c < 0x800) bytes.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      var c2 = s.charCodeAt(++i);
      var cp = 0x10000 + ((c & 0x3ff) << 10) + (c2 & 0x3ff);
      bytes.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    } else bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
  }
  var u8 = new Uint8Array(bytes.length);
  for (var j = 0; j < bytes.length; j++) u8[j] = bytes[j];
  return u8;
}

function utf8DecodeBytes(bytes) {
  var out = "";
  for (var i = 0; i < bytes.length;) {
    var b0 = bytes[i++];
    if (b0 < 0x80) out += String.fromCharCode(b0);
    else if (b0 < 0xe0) out += String.fromCharCode(((b0 & 0x1f) << 6) | (bytes[i++] & 0x3f));
    else if (b0 < 0xf0) out += String.fromCharCode(((b0 & 0x0f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f));
    else {
      var cp = ((b0 & 0x07) << 18) | ((bytes[i++] & 0x3f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f);
      var v = cp - 0x10000;
      out += String.fromCharCode(0xd800 + (v >> 10), 0xdc00 + (v & 0x3ff));
    }
  }
  return out;
}

function evpKeyIv(passBytes, salt, keyLen, ivLen) {
  var prev = new Uint8Array(0);
  var parts = [];
  var total = 0;
  while (total < keyLen + ivLen) {
    var input = new Uint8Array(prev.length + passBytes.length + salt.length);
    input.set(prev, 0);
    input.set(passBytes, prev.length);
    input.set(salt, prev.length + passBytes.length);
    prev = md5Bytes(input);
    parts.push(prev);
    total += prev.length;
  }
  var all = new Uint8Array(total);
  var off = 0;
  for (var i = 0; i < parts.length; i++) { all.set(parts[i], off); off += parts[i].length; }
  return { key: all.subarray(0, keyLen), iv: all.subarray(keyLen, keyLen + ivLen) };
}

function molyDecrypt(cipherB64, passphrase) {
  try {
    var raw = b64DecodeBytes(cipherB64);
    if (!raw || raw.length < 32) return "";
    var magic = String.fromCharCode(raw[0], raw[1], raw[2], raw[3], raw[4], raw[5], raw[6], raw[7]);
    if (magic !== "Salted__") return "";
    var salt = raw.subarray(8, 16);
    var kiv = evpKeyIv(utf8EncodeBytes(String(passphrase || "")), salt, 32, 16);
    var plain = aesDecryptCbc(raw.subarray(16), kiv.key, kiv.iv);
    var end = plain.length;
    var pad = plain[plain.length - 1];
    if (pad >= 1 && pad <= 16) end = plain.length - pad;
    return utf8DecodeBytes(plain.subarray(0, end));
  } catch (e) { return ""; }
}

function parseMasterInfo(txt) {
  var maxH = 0, codec = "", audios = [], subs = [];
  var lines = String(txt || "").split(/\r?\n/);
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i];
    if (/^#EXT-X-MEDIA:TYPE=AUDIO/i.test(line)) {
      var nm = (line.match(/NAME="([^"]+)"/i) || [])[1] || "";
      var lg = (line.match(/LANGUAGE="([^"]+)"/i) || [])[1] || "";
      var code = lg.toLowerCase();
      if (!code || code === "und") {
        if (/türk|turk/i.test(nm)) code = "tr";
        else if (/english|ingiliz/i.test(nm)) code = "en";
      }
      if (code && code !== "und" && audios.indexOf(code) === -1) audios.push(code);
    } else if (/^#EXT-X-MEDIA:TYPE=SUBTITLES/i.test(line)) {
      var uri = (line.match(/URI="([^"]+)"/i) || [])[1] || "";
      var sl = (line.match(/LANGUAGE="([^"]+)"/i) || [])[1] || "";
      var sn = (line.match(/NAME="([^"]+)"/i) || [])[1] || sl;
      if (uri) subs.push({ url: uri, language: sl.toLowerCase(), name: sn });
    } else if (/^#EXT-X-STREAM-INF:/i.test(line)) {
      var rm = line.match(/RESOLUTION=\d+x(\d+)/i);
      if (rm) maxH = Math.max(maxH, parseInt(rm[1], 10) || 0);
      if (!codec) {
        var cm = line.match(/CODECS="([^"]+)"/i);
        if (cm) {
          var cd = cm[1].toLowerCase();
          if (/avc1|avc3/.test(cd)) codec = "H.264";
          else if (/hev1|hvc1|hevc/.test(cd)) codec = "HEVC";
          else if (/av01/.test(cd)) codec = "AV1";
          else if (/vp09/.test(cd)) codec = "VP9";
        }
      }
    }
  }
  var quality = maxH >= 2000 ? "4K" : maxH >= 1300 ? "1440p" : maxH >= 1000 ? "1080p" :
    maxH >= 700 ? "720p" : maxH >= 400 ? "480p" : maxH > 0 ? maxH + "p" : "1080p";
  return { maxH: maxH, codec: codec, audios: audios, subs: subs, quality: quality };
}

function sheilaToStream(sheilaUrl, embedUrl, pageLang) {
  return request(sheilaUrl, { headers: { "Referer": embedUrl, "Accept": "*/*" } }).then(function (mtxt) {
    var mi = parseMasterInfo(mtxt);
    var subs = [];
    mi.subs.forEach(function (sr) {
      subs.push({
        url: absUrl(sheilaUrl, sr.url),
        language: sr.language || "und",
        name: sr.name,
        headers: { "User-Agent": UA, "Referer": embedUrl }
      });
    });
    return {
      name: "YabanciDizi " + pageLang + " " + mi.quality + (mi.codec ? " " + mi.codec : ""),
      title: "YabanciDizi [" + pageLang + " | MolyStream | " + mi.quality + (mi.codec ? " \u2022 " + mi.codec : "") + (mi.audios.length ? " | Ses: " + mi.audios.join("/") : "") + "]",
      url: sheilaUrl,
      quality: mi.quality,
      isM3u8: true,
      type: "hls",
      language: "tr",
      provider: "yabancidizi",
      headers: { "User-Agent": UA, "Referer": embedUrl, "Accept": "*/*" },
      subtitles: subs,
      _dub: pageLang === "TR Dublaj",
      _sub: pageLang !== "TR Dublaj",
      _audioLangs: mi.audios,
      _codec: mi.codec,
      _quality: mi.quality
    };
  }).catch(function () {
    return {
      name: "YabanciDizi " + pageLang,
      title: "YabanciDizi [" + pageLang + " | MolyStream]",
      url: sheilaUrl,
      quality: "1080p",
      isM3u8: true,
      type: "hls",
      language: "tr",
      provider: "yabancidizi",
      headers: { "User-Agent": UA, "Referer": embedUrl, "Accept": "*/*" },
      subtitles: [],
      _dub: pageLang === "TR Dublaj",
      _sub: pageLang !== "TR Dublaj",
      _audioLangs: [],
      _codec: "",
      _quality: "1080p"
    };
  });
}

function resolveMolystream(driveUrl, pageLang) {
  return requestFinal(driveUrl, { headers: { "Referer": BASE + "/" } }).then(function (pg) {
    if (!pg) return null;
    function fromEmbedText(txt, embedFinalUrl) {
      var m = String(txt || "").match(/AES\.decrypt\("([^"]+)","([^"]+)"\)/);
      if (!m) return null;
      var plain = molyDecrypt(m[1], m[2]);
      if (!plain) return null;
      var fm = plain.match(/file:\s*'([^']+)'/);
      if (!fm) return null;
      return sheilaToStream(fm[1], embedFinalUrl, pageLang);
    }
    var direct = fromEmbedText(pg.text, pg.url);
    if (direct) return direct;
    var im = String(pg.text || "").match(/<iframe[^>]+src=["']([^"']+)["']/i);
    if (!im) return null;
    var embedUrl = absUrl(pg.url, decodeEntities(im[1]));
    return requestFinal(embedUrl, { headers: { "Referer": pg.url } }).then(function (pg2) {
      if (!pg2) return null;
      var got = fromEmbedText(pg2.text, pg2.url);
      if (got) return got;
      // embed sayfasi icinde ikinci katman iframe olabilir
      var im2 = String(pg2.text || "").match(/<iframe[^>]+src=["']([^"']+)["']/i);
      if (!im2) return null;
      return request(absUrl(pg2.url, decodeEntities(im2[1])), { headers: { "Referer": pg2.url } }).then(function (t3) {
        var m3 = String(t3 || "").match(/AES\.decrypt\("([^"]+)","([^"]+)"\)/);
        if (!m3) return null;
        var plain3 = molyDecrypt(m3[1], m3[2]);
        var fm3 = plain3 && plain3.match(/file:\s*'([^']+)'/);
        if (!fm3) return null;
        return sheilaToStream(fm3[1], pg2.url, pageLang);
      }).catch(function () { return null; });
    });
  }).catch(function () { return null; });
}

function langFromLabel(label) {
  if (/dublaj/i.test(label)) return "TR Dublaj";
  if (/ingilizce|english/i.test(label)) return "EN Altyazi";
  return "TR Altyazi";
}

function m3u8FromEmbed(embedUrl, lang, pageUrl) {
  // VidMoly embed sayfasi artik yalniz gomulu sayfanin (bolum sayfasi) referer'ini
  // kabul ediyor; vidmoly referer'i "Erisim Engeli" sayfasi donduruyor.
  return request(embedUrl, { headers: { "Referer": pageUrl || (BASE + "/") } }).then(function (html) {
    var m = /file\s*:\s*['"](https?:\/\/[^'"<>]+\.m3u8[^'"<>]*)['"]/i.exec(html);
    if (!m) return null;
    var headers = { "User-Agent": UA, "Referer": embedUrl, "Accept": "*/*" };
    return {
      name: "YabanciDizi " + lang,
      title: "YabanciDizi [" + lang + " | VidMoly | 1080p]",
      url: m[1],
      quality: "1080p",
      isM3u8: true,
      type: "hls",
      language: "tr",
      provider: "yabancidizi",
      headers: headers,
      subtitles: [],
      _dub: lang === "TR Dublaj",
      _sub: lang !== "TR Dublaj",
      _quality: "1080p"
    };
  }).catch(function () { return null; });
}

function extractStreams(epUrl) {
  return request(epUrl, { headers: { "Referer": BASE + "/" } }).then(function (html) {
    var dlRe = /<a[^>]+href=["'](https?:\/\/vidmoly\.[a-z0-9]+\/dl\/([a-zA-Z0-9_-]+))["'][^>]*>([\s\S]*?)<\/a>/gi;
    var vmRe = /vidmoly\.[a-z0-9]+\/(?:dl\/|embed-)([a-zA-Z0-9_-]+)/gi;
    var ids = [], langs = {}, seenIds = {}, seenUrls = {}, m;
    var titleTxt = (html.match(/<title>([^<]*)<\/title>/i) || [])[1] || "";
    var pageLang = /dublaj/i.test(titleTxt) ? "TR Dublaj" : "TR Altyazi";
    var driveM = html.match(/<iframe[^>]+src=["']([^"']*\/api\/drive\/[^"']+)["']/i);

    while ((m = dlRe.exec(html)) !== null) {
      if (seenIds[m[2]]) continue;
      seenIds[m[2]] = 1;
      ids.push(m[2]);
      langs[m[2]] = langFromLabel(m[3].replace(/<[^>]+>/g, ""));
    }
    while ((m = vmRe.exec(html)) !== null) {
      if (seenIds[m[1]]) continue;
      seenIds[m[1]] = 1;
      ids.push(m[1]);
      langs[m[1]] = "TR Altyazi";
    }

    function next(i, out) {
      if (i >= ids.length) return Promise.resolve(out);
      var id = ids[i];
      return m3u8FromEmbed(VIDMOLY + "/embed-" + id + ".html", langs[id], epUrl).then(function (stream) {
        if (stream && !seenUrls[stream.url]) {
          seenUrls[stream.url] = 1;
          out.push(stream);
        }
        return next(i + 1, out);
      });
    }
    return next(0, []).then(function (out) {
      if (!driveM) return out;
      return resolveMolystream(absUrl(epUrl, decodeEntities(driveM[1])), pageLang).then(function (ms) {
        if (ms && !seenUrls[ms.url]) out.unshift(ms);
        return out;
      });
    });
  }).catch(function () { return []; });
}

// ------------------------------------------------------------- getStreams

function getStreams(tmdbId, mediaType, season, episode) {
  var raw = tmdbId;
  if (raw && typeof raw === "object" && raw.id) {
    return getStreams(raw.id, mediaType || raw.type, season || raw.season, episode || raw.episode);
  }

  var id = String(raw || "");
  var s = parseInt(season, 10) || 1;
  var e = parseInt(episode, 10) || 1;

  // Anthology katalog id'leri: yabancidizi:ep:<slug>:<S>:<E> / :show:<slug>
  if (id.indexOf("yabancidizi:ep:") === 0) {
    var parts = id.slice("yabancidizi:ep:".length).split(":");
    return extractStreams(BASE + "/dizi/" + parts[0] + "/sezon-" + (parts[1] || "1") + "/bolum-" + (parts[2] || "1"));
  }
  if (id.indexOf("yabancidizi:show:") === 0) {
    var slug = id.slice("yabancidizi:show:".length);
    return request(BASE + "/dizi/" + slug, { headers: { "Referer": BASE + "/" } }).then(function (html) {
      var m = /sezon-(\d+)\/bolum-(\d+)/i.exec(html);
      var epUrl = m
        ? BASE + "/dizi/" + slug + "/sezon-" + m[1] + "/bolum-" + m[2]
        : BASE + "/dizi/" + slug;
      return extractStreams(epUrl);
    }).catch(function () { return []; });
  }

  return tmdbInfo(id, mediaType).then(function (info) {
    var titles = [];
    if (info.origTitle) titles.push(info.origTitle);
    if (info.title && !has(titles, info.title)) titles.push(info.title);
    if (!titles.length) return [];

    function tryTitle(i) {
      if (i >= titles.length) return Promise.resolve([]);
      var query = titles[i];
      return searchSite(query).then(function (results) {
        return results.length ? results : homeResults();
      }).then(function (results) {
        if (!results.length) return tryTitle(i + 1);
        var show = pickShow(results, query);
        if (!show || !show.s_link) return tryTitle(i + 1);
        var epUrl = BASE + "/dizi/" + show.s_link + "/sezon-" + s + "/bolum-" + e;
        return extractStreams(epUrl).then(function (streams) {
          return streams.length ? streams : tryTitle(i + 1);
        });
      });
    }
    return tryTitle(0);
  }).catch(function () { return []; });
}

function onSettings() { return []; }

if (typeof module !== "undefined" && module.exports) {
  module.exports = { getStreams: getStreams, onSettings: onSettings };
} else {
  this.getStreams = getStreams;
  this.onSettings = onSettings;
}
