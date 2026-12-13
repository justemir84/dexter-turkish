/**
 * kultfilmler - KultFilmler (kultfilmler.net) provider for Nuvio
 *
 * Akis:
 *   TMDB id -> TMDB basligi (tr) + orijinal baslik + yil
 *   -> GET /?s= (mcard kartlari) -> film/dizi sayfasi
 *   -> dizi: bolum listesi (.ep anchorlari) -> hedef bolum sayfasi
 *   -> sayfadaki iframe kaynaklari (player / kf-embed / kf-srcdata):
 *        vidpapi -> POST player/index.php?data=&do=getVideo -> securedLink
 *        vidmoly -> file: "...m3u8"
 *        diger   -> sayfada dogrudan m3u8/mp4 arama
 *
 * Notlar:
 * - Akis Anthology kultfilmler referans alinarak ES5 + Promise'e uyarlandi
 *   (paylasilan extractor/Vixolity yedegi dahil edilmedi).
 * - Hermes uyumlu: async/await yok, yalnizca Promise zinciri.
 */
(function () {
  "use strict";

  var BASE = "https://kultfilmler.net";
  var UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML like Gecko) Chrome/120.0.0.0 Safari/537.36";
  var TMDB_API_KEY_FALLBACK = "439c478a771f35c05022f9feabcca01c";
  var TIMEOUT = 15000;
  var TAG = "[kultfilmler]";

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

  function originOf(url) {
    var m = String(url || "").match(/^(https?:\/\/[^/]+)/i);
    return m ? m[1] : BASE;
  }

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
        return item ? byNumeric(item.id) : null;
      });
    }
    return byNumeric(raw);
  }

  // ------------------------------------------------------------------ arama

  function parseCards(html) {
    var out = [];
    var seen = {};
    var re = /<a[^>]+class="[^"]*\bmcard\b[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
    var m;
    while ((m = re.exec(html)) !== null) {
      var href = resolveUrl(BASE + "/", decodeEntities(m[1]));
      if (!href || seen[href]) continue;
      var inner = m[2];
      var titleMatch = inner.match(/<div[^>]+class="[^"]*\bmtx\b[^"]*"[^>]*>[\s\S]*?<h3[^>]*>([\s\S]*?)<\/h3>/i);
      var imgAlt = inner.match(/<img[^>]+class="[^"]*\bpimg\b[^"]*"[^>]*alt="([^"]*)"/i) ||
        inner.match(/<img[^>]+alt="([^"]*)"[^>]*class="[^"]*\bpimg\b[^"]*"/i);
      var title = titleMatch ? stripTags(titleMatch[1]) : (imgAlt ? decodeEntities(imgAlt[1]).trim() : "");
      if (!title) continue;
      seen[href] = 1;
      out.push({ title: title, href: href, isTv: href.indexOf("/dizi/") !== -1 });
    }
    return out;
  }

  function searchSite(query) {
    return fetchBody(BASE + "/?s=" + encodeURIComponent(query), HEADERS).then(function (html) {
      return html ? parseCards(html) : [];
    });
  }

  function pickBest(cards, title) {
    if (!cards || !cards.length) return null;
    var cleanTarget = cleanNoSpace(title);
    var i;
    for (i = 0; i < cards.length; i++) {
      if (cleanNoSpace(cards[i].title) === cleanTarget) return cards[i];
    }
    for (i = 0; i < cards.length; i++) {
      var c = cleanNoSpace(cards[i].title);
      if (c && (c.indexOf(cleanTarget) !== -1 || cleanTarget.indexOf(c) !== -1)) return cards[i];
    }
    return cards[0];
  }

  // ------------------------------------------------------------------ bolum listesi

  function parseEpisodes(html) {
    var videos = [];
    var seen = {};
    var re = /<a[^>]+class="[^"]*\bep\b[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
    var m;
    while ((m = re.exec(html)) !== null) {
      var href = resolveUrl(BASE + "/", decodeEntities(m[1]));
      if (!href || seen[href]) continue;
      var txt = stripTags(m[2]);
      var sM = txt.match(/(\d+)\.\s*Sezon/i) || m[0].match(/data-season="(\d+)"/i);
      var eM = txt.match(/(\d+)\.\s*Bölüm/i);
      seen[href] = 1;
      videos.push({
        url: href,
        season: sM ? parseInt(sM[1], 10) : 1,
        episode: eM ? parseInt(eM[1], 10) : videos.length + 1
      });
    }
    if (!videos.length) {
      // yedek: URL deseninden sezon/bolum cikaran genel tarama
      var re2 = /<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
      while ((m = re2.exec(html)) !== null) {
        var href2 = resolveUrl(BASE + "/", decodeEntities(m[1]));
        var um = href2.match(/(\d+)-sezon-(\d+)-bolum/i);
        if (!um || seen[href2]) continue;
        seen[href2] = 1;
        videos.push({ url: href2, season: parseInt(um[1], 10), episode: parseInt(um[2], 10) });
      }
    }
    return videos;
  }

  // ------------------------------------------------------------------ player cozucu

  function extractVttSubs(html) {
    var subs = [];
    var seen = {};
    var re = /https?:\/\/[^\s"'\\]+\.vtt/gi;
    var m;
    while ((m = re.exec(html)) !== null) {
      var u = m[0];
      if (seen[u] || u.indexOf("thumbnails") !== -1) continue;
      seen[u] = 1;
      var lang = /tur/i.test(u) ? "tr" : (/eng/i.test(u) ? "en" : "tr");
      subs.push({ url: u, language: lang, name: lang === "tr" ? "Türkçe" : "English" });
    }
    return subs;
  }

  function makeStream(display, label, url, referer, subs) {
    var origin = originOf(referer || "https://vidpapi.xyz/");
    return {
      name: "KultFilmler",
      title: display + " | " + label,
      url: url,
      quality: "Auto",
      isM3u8: true,
      type: "hls",
      language: "tr",
      provider: "kultfilmler",
      headers: { "User-Agent": UA, "Referer": referer || "https://vidpapi.xyz/", "Origin": origin },
      subtitles: subs || []
    };
  }

  function resolveVidmoly(iframeUrl, pageUrl, display, out, seen) {
    return fetchBody(iframeUrl, { "User-Agent": UA, "Referer": pageUrl }).then(function (html) {
      if (!html) return;
      var m = html.match(/file\s*:\s*"([^"]+)"/);
      if (m && m[1].indexOf(".m3u8") !== -1 && !seen[m[1]]) {
        seen[m[1]] = 1;
        out.push(makeStream(display, "VidMoly (HLS)", m[1], BASE + "/", extractVttSubs(html)));
      }
    });
  }

  function resolveVidpapi(iframeUrl, pageUrl, display, out, seen) {
    var parts = String(iframeUrl).split("/").filter(Boolean);
    var videoId = parts[parts.length - 1];
    if (!videoId) return Promise.resolve();
    return fetchText(iframeUrl, { "User-Agent": UA, "Referer": pageUrl }).then(function (res) {
      if (!res || !res.ok) return null;
      var setCookie = "";
      try {
        if (typeof res.headers.getSetCookie === "function") {
          var cookies = res.headers.getSetCookie() || [];
          for (var i = 0; i < cookies.length; i++) {
            if (cookies[i].indexOf("fireplayer_player=") !== -1) { setCookie = cookies[i].split(";")[0]; break; }
          }
        } else if (typeof res.headers.get === "function") {
          var sc = res.headers.get("set-cookie") || "";
          var cm = sc.match(/fireplayer_player=([^;]+)/);
          if (cm) setCookie = "fireplayer_player=" + cm[1];
        }
      } catch (e) {}
      return res.text().then(function (iHtml) {
        return { iHtml: iHtml, setCookie: setCookie };
      });
    }).then(function (ctx) {
      if (!ctx || !ctx.iHtml) return;
      var apiHeaders = {
        "User-Agent": UA,
        "Referer": iframeUrl,
        "X-Requested-With": "XMLHttpRequest",
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8"
      };
      if (ctx.setCookie) apiHeaders["Cookie"] = ctx.setCookie;
      var postTimer = null;
      var postTimeout = new Promise(function (_, reject) {
        postTimer = setTimeout(function () { reject(new Error("timeout")); }, TIMEOUT);
      });
      return Promise.race([fetch("https://vidpapi.xyz/player/index.php?data=" + encodeURIComponent(videoId) + "&do=getVideo", {
        method: "POST",
        headers: apiHeaders,
        body: "data=" + encodeURIComponent(videoId) + "&do=getVideo"
      }), postTimeout]).then(function (apiRes) {
        if (postTimer) clearTimeout(postTimer);
        if (!apiRes || !apiRes.ok) return null;
        return apiRes.text();
      }).then(function (apiText) {
        if (!apiText) return;
        var secMatch = apiText.match(/securedLink"\s*:\s*"([^"]+)"/);
        if (secMatch) {
          var secured = secMatch[1].replace(/\\\//g, "/");
          if (!seen[secured]) {
            seen[secured] = 1;
            out.push(makeStream(display, "Vidpapi (HLS)", secured, originOf(iframeUrl) + "/", extractVttSubs(ctx.iHtml)));
          }
        }
      });
    }).catch(function () {});
  }

  function resolveGeneric(iframeUrl, pageUrl, display, out, seen) {
    return fetchBody(iframeUrl, { "User-Agent": UA, "Referer": pageUrl }).then(function (html) {
      if (!html) return;
      var found = false;
      var re = /https?:\/\/[^\s"'\\]+\.m3u8[^\s"'\\]*/gi;
      var m;
      while ((m = re.exec(html)) !== null) {
        var u = m[0];
        if (/preview|thumb|sprite/i.test(u) || seen[u]) continue;
        seen[u] = 1;
        out.push(makeStream(display, "Direct (HLS)", u, iframeUrl, extractVttSubs(html)));
        found = true;
      }
      if (!found) {
        var fm = html.match(/file\s*:\s*["'](https?:[^"']+\.(?:m3u8|mp4)[^"']*)["']/i);
        if (fm && !seen[fm[1]]) {
          seen[fm[1]] = 1;
          out.push(makeStream(display, "Direct (HLS)", fm[1], iframeUrl, extractVttSubs(html)));
        }
      }
    });
  }

  function extractStreamsFromPage(pageUrl, display) {
    return fetchBody(pageUrl, HEADERS).then(function (html) {
      if (!html) return [];
      var out = [];
      var seen = {};
      var iframes = [];
      function addIframe(u) {
        u = resolveUrl(pageUrl, decodeEntities(String(u || "").replace(/\\\//g, "/")));
        if (u && iframes.indexOf(u) === -1) iframes.push(u);
      }
      var r1 = html.match(/<div[^>]+id="player"[^>]*>[\s\S]*?<iframe[^>]+src="([^"]+)"/i);
      if (r1) addIframe(r1[1]);
      var r2 = html.match(/<div[^>]+class="[^"]*kf-embed[^"]*"[^>]*>[\s\S]*?<iframe[^>]+src="([^"]+)"/i);
      if (r2) addIframe(r2[1]);
      var srcData = html.match(/<script[^>]+id="kf-srcdata"[^>]*>([\s\S]*?)<\/script>/i);
      var langBySrc = {};
      if (srcData) {
        try {
          var entries = JSON.parse(srcData[1]);
          if (Array.isArray(entries)) {
            entries.forEach(function (en) {
              var sm = String((en && en.html) || "").match(/<iframe[^>]+src=["']([^"']+)["']/i) ||
                String((en && en.html) || "").match(/src=\\?"([^"\\]+)"/);
              if (sm) {
                var u2 = resolveUrl(pageUrl, decodeEntities(sm[1].replace(/\\\//g, "/")));
                langBySrc[u2] = en.langLabel || en.name || "";
                addIframe(u2);
              }
            });
          }
        } catch (e) {
          var sr = /src=\\?"([^"\\]+)"/g;
          var sm2;
          while ((sm2 = sr.exec(srcData[1])) !== null) addIframe(sm2[1]);
        }
      }
      var chain = Promise.resolve(out);
      iframes.forEach(function (iframeUrl) {
        chain = chain.then(function (acc) {
          if (iframeUrl.indexOf("youtube.com") !== -1 || iframeUrl.indexOf("youtu.be") !== -1) return acc;
          var lang = langBySrc[iframeUrl] || "";
          var before = acc.length;
          var task;
          if (iframeUrl.indexOf("vidpapi.xyz") !== -1 || iframeUrl.indexOf("vidpapi.com") !== -1) {
            task = resolveVidpapi(iframeUrl, pageUrl, display, acc, seen);
          } else if (iframeUrl.indexOf("vidmoly") !== -1) {
            task = resolveVidmoly(iframeUrl, pageUrl, display, acc, seen);
          } else {
            task = resolveGeneric(iframeUrl, pageUrl, display, acc, seen);
          }
          return task.then(function () {
            if (lang) {
              for (var i = before; i < acc.length; i++) {
                if (acc[i].title.indexOf(lang) === -1) acc[i].title += " | " + lang;
              }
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
          return searchSite(q).then(function (cards) {
            // Tip kesin uyumu: dizi istenirken film karti (ya da tersi) eslesme sayilmaz
            var filtered = cards.filter(function (c) { return isTv ? c.isTv : !c.isTv; });
            if (!filtered.length) return null;
            var best = pickBest(filtered, q);
            if (!best) return null;
            if (best.isTv) {
              return fetchBody(best.href, HEADERS).then(function (showHtml) {
                if (!showHtml) return null;
                var vids = parseEpisodes(showHtml);
                var match = null;
                for (var i = 0; i < vids.length; i++) {
                  if (vids[i].season === s && vids[i].episode === e) { match = vids[i]; break; }
                }
                if (!match) return null;
                return extractStreamsFromPage(match.url, display);
              }).then(function (streams) {
                return streams && streams.length ? streams : null;
              });
            }
            return extractStreamsFromPage(best.href, display).then(function (streams) {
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
