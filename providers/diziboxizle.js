(function () {
  "use strict";

  var BASE = "https://diziboxizle.com";
  var UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36";
  var TMDB_API_KEY_FALLBACK = "439c478a771f35c05022f9feabcca01c";
  var TIMEOUT = 12000;
  var TAG = "[diziboxizle]";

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

  function cleanNoSpace(s) {
    return String(s || "").toLowerCase()
      .replace(/[ıİ]/g, "i").replace(/[üÜ]/g, "u").replace(/[öÖ]/g, "o")
      .replace(/[şŞ]/g, "s").replace(/[ğĞ]/g, "g").replace(/[çÇ]/g, "c")
      .replace(/[âîû]/g, function (c) { return { "â": "a", "î": "i", "û": "u" }[c] || c; })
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

  // ------------------------------------------------------------------ TMDB

  function tmdbTitles(tmdbId, apiKey) {
    var raw = String(tmdbId || "").trim();
    if (raw.indexOf(":") !== -1) raw = raw.split(":")[0];
    var titles = [];
    function collect(d) {
      if (!d) return;
      [d.name, d.title, d.original_name, d.original_title].forEach(function (t) {
        if (t && titles.indexOf(t) === -1) titles.push(t);
      });
    }
    function byNumeric(numId) {
      var chain = Promise.resolve(null);
      ["tr-TR", "en-US"].forEach(function (lang) {
        chain = chain.then(function () {
          var url = "https://api.themoviedb.org/3/tv/" + encodeURIComponent(numId) +
            "?api_key=" + encodeURIComponent(apiKey) + "&language=" + lang;
          return fetchJson(url, { "User-Agent": UA, "Accept": "application/json" }, 8000).then(collect);
        });
      });
      return chain.then(function () { return titles; });
    }
    if (raw.indexOf("tt") === 0) {
      var findUrl = "https://api.themoviedb.org/3/find/" + encodeURIComponent(raw) +
        "?api_key=" + encodeURIComponent(apiKey) + "&external_source=imdb_id";
      return fetchJson(findUrl, { "User-Agent": UA, "Accept": "application/json" }, 8000).then(function (d) {
        var item = d && d.tv_results && d.tv_results[0];
        if (item) collect(item);
        return item ? byNumeric(item.id) : titles;
      });
    }
    if (/^\d+$/.test(raw)) return byNumeric(raw);
    if (raw) titles.push(raw);
    return Promise.resolve(titles);
  }

  // ------------------------------------------------------------------ arama

  function searchSeries(query) {
    var out = [];
    var seen = {};
    function push(slug, title) {
      slug = String(slug || "").trim();
      if (!slug || seen[slug]) return;
      seen[slug] = 1;
      out.push({ slug: slug, title: decodeEntities(title || slug), url: BASE + "/" + slug + "/" });
    }
    var cleanAlt = String(query || "").replace(/['’`]/g, "").trim();
    var terms = [query];
    if (cleanAlt && cleanAlt !== query) terms.push(cleanAlt);

    var chain = Promise.resolve(null);
    terms.forEach(function (term) {
      chain = chain.then(function () {
        // 1) WP categories (bolumu olan kategoriler)
        var catUrl = BASE + "/wp-json/wp/v2/categories?search=" + encodeURIComponent(term) + "&hide_empty=true&per_page=20";
        return fetchJson(catUrl, HEADERS, 8000).then(function (cats) {
          if (Array.isArray(cats)) {
            cats.forEach(function (c) {
              if (c && c.slug && Number(c.count || 0) > 0) push(c.slug, c.name || c.slug);
            });
          }
          // 2) WP posts yedegi (linkten slug cikar)
          var postUrl = BASE + "/wp-json/wp/v2/posts?search=" + encodeURIComponent(term) + "&per_page=15&_fields=link,title";
          return fetchJson(postUrl, HEADERS, 8000).then(function (posts) {
            if (Array.isArray(posts)) {
              posts.forEach(function (post) {
                var pm = String((post && post.link) || "").match(/diziboxizle\.com\/([a-z0-9-]+?)(?:-\d+-sezon|\d*)-?\d*-bolum/i);
                // Baslik olarak post basligi (bolum adi) DEGIL slug kullan:
                // "Terminator Zero 1.Sezon 4.Bolum" gibi bolum basliklari
                // yanlis seriyi eslesme sanmaya yol aciyordu.
                if (pm) push(pm[1], pm[1].replace(/-/g, " "));
              });
            }
            // 3) HTML arama (categorytitle kartlari)
            return fetchBody(BASE + "/?s=" + encodeURIComponent(term), HEADERS, 8000).then(function (html) {
              if (!html) return;
              var re = /<div class="categorytitle"[^>]*>\s*<a href="https:\/\/diziboxizle\.com\/([a-z0-9-]+)\/"[^>]*>([^<]+)<\/a>/gi;
              var m;
              while ((m = re.exec(html)) !== null) push(m[1], m[2]);
            });
          });
        });
      });
    });
    return chain.then(function () { return out; });
  }

  function pickBestSeries(candidates, targetTitle) {
    if (!candidates || !candidates.length) return null;
    var cleanTarget = cleanNoSpace(targetTitle);
    if (!cleanTarget) return null;
    var i;
    // Tam eslesme (baslik veya slug)
    for (i = 0; i < candidates.length; i++) {
      if (cleanNoSpace(candidates[i].title) === cleanTarget ||
          cleanNoSpace(candidates[i].slug) === cleanTarget) return candidates[i];
    }
    // Onek eslesmesi: kisa aday uzunu ezmemeli (sayisal basliklarda ozellikle;
    // "12" gibi kisa aday her sayisal basligi yakaliyordu). Oran sarti var.
    for (i = 0; i < candidates.length; i++) {
      var cands = [cleanNoSpace(candidates[i].title), cleanNoSpace(candidates[i].slug)];
      for (var k = 0; k < cands.length; k++) {
        var c = cands[k];
        if (!c || c.length < 4) continue;
        var shorter = Math.min(c.length, cleanTarget.length);
        var longer = Math.max(c.length, cleanTarget.length);
        if (shorter / longer < 0.5) continue;
        if (c.indexOf(cleanTarget) === 0 || cleanTarget.indexOf(c) === 0) return candidates[i];
      }
    }
    // Ilk adaya dusme YOK (eslesmeyen baslikta alakasiz dizi aciliyordu:
    // "12 12 12" icin Terminator Zero donmesi bu yuzdendi).
    return null;
  }

  // ------------------------------------------------------------------ bolumler

  function parseEpisodes(html) {
    var episodes = [];
    var seen = {};
    var re = /<a[^>]+href="(https:\/\/diziboxizle\.com\/[a-z0-9-]+-(?:[0-9]+-sezon-[0-9]+-bolum|[0-9]+-bolum)\/)"[^>]*>([\s\S]*?)<\/a>/gi;
    var m;
    while ((m = re.exec(html)) !== null) {
      var url = m[1];
      if (seen[url]) continue;
      seen[url] = 1;
      var text = stripTags(m[2]);
      var sMatch = url.match(/(\d+)-sezon/i) || text.match(/(\d+)\.?\s*sezon/i);
      var eMatch = url.match(/(\d+)-bolum/i) || text.match(/(\d+)\.?\s*bölüm/i);
      episodes.push({
        url: url,
        season: sMatch ? parseInt(sMatch[1], 10) : 1,
        episode: eMatch ? parseInt(eMatch[1], 10) : episodes.length + 1
      });
    }
    return episodes;
  }

  function matchEpisode(episodes, targetSeason, targetEpisode) {
    if (!episodes || !episodes.length) return null;
    var i;
    for (i = 0; i < episodes.length; i++) {
      if (episodes[i].season === targetSeason && episodes[i].episode === targetEpisode) return episodes[i];
    }
    if (targetSeason === 1) {
      for (i = 0; i < episodes.length; i++) {
        if (episodes[i].episode === targetEpisode) return episodes[i];
      }
    }
    return null;
  }

  // ------------------------------------------------------------------ player cozucu

  function resolveVidMoly(iframeUrl) {
    var fullUrl = resolveUrl(BASE + "/", iframeUrl)
      .replace("vidmoly.to", "vidmoly.biz").replace("vidmoly.net", "vidmoly.biz");
    return fetchBody(fullUrl, { "User-Agent": UA }, 8000).then(function (html) {
      if (!html) return [];
      var m = html.match(/file\s*:\s*["'](https?:\/\/[^"'\s<>]+\.m3u8[^"'\s<>]*)["']/i);
      if (!m) return [];
      return [{
        name: "DiziBoxİzle 1080p",
        title: "VidMoly [1080p HLS Master]",
        url: m[1],
        quality: "1080p",
        isM3u8: true,
        type: "hls",
        provider: "diziboxizle",
        headers: { "User-Agent": UA, "Referer": "https://vidmoly.biz/" },
        subtitles: []
      }];
    });
  }

  function resolveOkRu(iframeUrl) {
    var fullUrl = resolveUrl(BASE + "/", iframeUrl);
    return fetchBody(fullUrl, { "User-Agent": UA }, 8000).then(function (html) {
      if (!html) return [];
      var m = html.match(/data-options=["']([^"']+)["']/i);
      if (!m) return [];
      var opts;
      try { opts = JSON.parse(decodeEntities(m[1])); } catch (e) { return []; }
      var flashvars = (opts && opts.flashvars) || {};
      var metadata = flashvars.metadata;
      if (typeof metadata === "string") {
        try { metadata = JSON.parse(metadata); } catch (e) { metadata = {}; }
      }
      if (!metadata || typeof metadata !== "object") metadata = {};
      var vids = metadata.videos || flashvars.videos || [];
      var nameMap = { "full": "1080p", "hd": "720p", "sd": "480p", "low": "360p", "lowest": "240p", "mobile": "240p" };
      var out = [];
      vids.forEach(function (v) {
        if (!v || !v.url) return;
        var q = nameMap[v.name] || v.name || "720p";
        out.push({
          name: "DiziBoxİzle " + q,
          title: "Ok.ru [" + String(q).toUpperCase() + " MP4]",
          url: v.url,
          quality: q,
          isM3u8: false,
          type: "direct",
          provider: "diziboxizle",
          headers: { "User-Agent": UA },
          subtitles: []
        });
      });
      var hlsUrl = metadata.hlsManifestUrl || flashvars.hlsManifestUrl;
      if (hlsUrl) {
        out.push({
          name: "DiziBoxİzle 1080p",
          title: "Ok.ru [HLS Master]",
          url: hlsUrl,
          quality: "1080p",
          isM3u8: true,
          type: "hls",
          provider: "diziboxizle",
          headers: { "User-Agent": UA },
          subtitles: []
        });
      }
      return out;
    });
  }

  function fetchEpisodeMirrors(episodeUrl, display) {
    return fetchBody(episodeUrl, HEADERS, 10000).then(function (html) {
      if (!html) return [];
      var cm = html.match(/<div class="video-container">([\s\S]*?)<\/div>/i);
      var area = cm ? cm[1] : html;
      var iframes = [];
      var seen = {};
      var re = /<iframe[^>]+src=["']([^"'>]+)["']/gi;
      var m;
      while ((m = re.exec(area)) !== null) {
        var src = decodeEntities(m[1]);
        if (src && !seen[src]) { seen[src] = 1; iframes.push(src); }
      }
      return Promise.all(iframes.map(function (src) {
        if (src.indexOf("vidmoly") !== -1) return resolveVidMoly(src);
        if (src.indexOf("ok.ru") !== -1 || src.indexOf("odnoklassniki") !== -1) return resolveOkRu(src);
        return Promise.resolve([]);
      })).then(function (results) {
        var out = [];
        var seenUrls = {};
        results.forEach(function (arr) {
          (arr || []).forEach(function (s) {
            if (s && s.url && !seenUrls[s.url]) {
              seenUrls[s.url] = 1;
              s.title = display + " | " + s.title;
              out.push(s);
            }
          });
        });
        return out;
      });
    });
  }

  // ------------------------------------------------------------------ getStreams

  function getStreams(tmdbId, mediaType, season, episode, settings) {
    if (mediaType === "movie") return Promise.resolve([]);
    var s = parseInt(season, 10) || 1;
    var e = parseInt(episode, 10) || 1;
    var apiKey = getTmdbKey(settings);

    return tmdbTitles(tmdbId, apiKey).then(function (titles) {
      if (!titles.length) return [];
      var chain = Promise.resolve(null);
      titles.forEach(function (q) {
        chain = chain.then(function (found) {
          if (found) return found;
          return searchSeries(q).then(function (candidates) {
            var best = pickBestSeries(candidates, q);
            if (!best) return null;
            return fetchBody(best.url, HEADERS, 10000).then(function (html) {
              if (!html) return null;
              var eps = parseEpisodes(html);
              var target = matchEpisode(eps, s, e);
              if (!target) {
                console.log(TAG + " bolum bulunamadi: " + best.slug + " S" + s + "E" + e + " (liste: " + eps.length + ")");
                return null;
              }
              var display = (best.title || q) + " S" + s + "E" + e;
              return fetchEpisodeMirrors(target.url, display);
            }).then(function (streams) {
              return streams && streams.length ? streams : null;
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
