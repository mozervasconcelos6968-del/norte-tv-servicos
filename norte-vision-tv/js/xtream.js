// Cliente da API Xtream Codes (player_api.php) — portado do app Android
// Norte Max (xtream.js) para JS puro de web app Tizen.
// Nenhuma credencial fica fixa aqui: tudo vem da tela de login da TV.
//
// Robustez para TV (v1.1.2): a lista completa de vídeos de um painel
// pode ter dezenas de milhares de itens — baixar e interpretar esse
// JSON único estoura o tempo/memória da TV (as categorias, pequenas,
// carregavam; os itens vinham vazios). Por isso o app pede os itens
// POR CATEGORIA (category_id) e aqui normalizamos as variações de
// formato dos painéis: lista como array OU objeto, category_id
// numérico/texto, category_ids (array) no lugar de category_id e
// itens sem category_id (carimbamos a categoria pedida).

(function (global) {
  'use strict';

  function normalizeDns(raw) {
    var d = String(raw || '').trim();
    if (!d) return '';
    if (!/^https?:\/\//i.test(d)) d = 'http://' + d;
    return d.replace(/\/+$/, '');
  }

  function buildUrl(dns, username, password, action) {
    var u = normalizeDns(dns) + '/player_api.php?username=' +
      encodeURIComponent(username) + '&password=' + encodeURIComponent(password);
    if (action) u += '&action=' + encodeURIComponent(action);
    return u;
  }

  function parseJsonText(txt) {
    var s = String(txt || '').replace(/^\uFEFF/, '').trim();
    try {
      return JSON.parse(s);
    } catch (e) {
      // Alguns painéis colocam avisos antes/depois do JSON.
      var firstArr = s.indexOf('[');
      var firstObj = s.indexOf('{');
      var start = -1;
      var end = -1;
      if (firstArr !== -1 && (firstObj === -1 || firstArr < firstObj)) {
        start = firstArr; end = s.lastIndexOf(']');
      } else if (firstObj !== -1) {
        start = firstObj; end = s.lastIndexOf('}');
      }
      if (start !== -1 && end > start) {
        return JSON.parse(s.slice(start, end + 1));
      }
      throw new Error('Resposta inválida do painel');
    }
  }

  function getJson(url, timeoutMs) {
    var ctrl = null;
    var t = null;
    var opts = {};
    if (typeof AbortController !== 'undefined') {
      ctrl = new AbortController();
      opts.signal = ctrl.signal;
      t = setTimeout(function () { ctrl.abort(); }, timeoutMs || 20000);
    }
    return fetch(url, opts).then(function (res) {
      if (t) clearTimeout(t);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.text();
    }).then(function (txt) {
      return parseJsonText(txt);
    }).catch(function (e) {
      if (t) clearTimeout(t);
      if (e && e.name === 'AbortError') throw new Error('Tempo esgotado — confira a conexão');
      throw e;
    });
  }


  // ---------- Cache de respostas (abertura rápida) ----------
  // Categorias/canais/filmes/séries/guia repetidos NÃO voltam ao
  // servidor dentro da validade: revisitar uma tela ou um canal usa
  // a resposta guardada. Pedidos iguais ao mesmo tempo viram um só
  // (dedupe). Categorias também ficam no localStorage por 10 min
  // (pequenas e seguras: sem senha, chave é um resumo do servidor+
  // usuário), então reabrir o app não espera as categorias de novo.
  // "Atualizar conteúdo" chama clearCache() e busca tudo fresco.
  var CACHE_TTL = { cats: 5 * 60 * 1000, streams: 3 * 60 * 1000,
                    epg: 2 * 60 * 1000, info: 10 * 60 * 1000 };
  var _cache = {};    // chave -> { at, data }
  var _inflight = {}; // chave -> Promise
  var _preconnected = {};
  var _warmed = {};   // url do manifesto -> quando aqueceu
  var _warmActive = 0;

  function hashKey(s) {
    var h = 5381, str = String(s || '');
    for (var i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) >>> 0;
    return h.toString(36);
  }
  function cacheKey(dns, username, action, extra) {
    return hashKey(normalizeDns(dns) + '|' + username + '|' + action + '|' + (extra || ''));
  }
  function lsGet(key, ttl) {
    try {
      var raw = window.localStorage.getItem('@ntv:catcache:' + key);
      if (!raw) return null;
      var obj = JSON.parse(raw);
      if (!obj || !obj.at || Date.now() - obj.at > ttl) return null;
      return obj.data;
    } catch (e) { return null; }
  }
  function lsSet(key, data) {
    try {
      var raw = JSON.stringify({ at: Date.now(), data: data });
      if (raw.length > 200000) return; // categoria gigante não guarda
      window.localStorage.setItem('@ntv:catcache:' + key, raw);
    } catch (e) {}
  }
  // producer(): Promise com o dado já normalizado.
  function cached(key, ttl, producer, useLs) {
    var hit = _cache[key];
    if (hit && Date.now() - hit.at < ttl) return Promise.resolve(hit.data);
    if (useLs) {
      var fromLs = lsGet(key, 10 * 60 * 1000);
      if (fromLs) { _cache[key] = { at: Date.now(), data: fromLs }; return Promise.resolve(fromLs); }
    }
    if (_inflight[key]) return _inflight[key];
    var p = producer().then(function (data) {
      _cache[key] = { at: Date.now(), data: data };
      if (useLs) lsSet(key, data);
      delete _inflight[key];
      return data;
    }, function (e) { delete _inflight[key]; throw e; });
    _inflight[key] = p;
    return p;
  }
  function clearCache() {
    _cache = {}; _inflight = {}; _warmed = {};
    try {
      var kill = [];
      for (var i = 0; i < window.localStorage.length; i++) {
        var k = window.localStorage.key(i);
        if (k && k.indexOf('@ntv:catcache:') === 0) kill.push(k);
      }
      kill.forEach(function (k) { window.localStorage.removeItem(k); });
    } catch (e) {}
  }

  // Pré-conexão com o servidor da lista: resolve o DNS e abre a
  // conexão (TCP/TLS) antes do clique no canal; o navegador/TV
  // reaproveita a conexão (keep-alive) nos pedidos seguintes.
  function preconnect(dns) {
    try {
      var m = normalizeDns(dns).match(/^(https?:\/\/[^\/]+)/i);
      if (!m || _preconnected[m[1]] || !document.head) return;
      _preconnected[m[1]] = true;
      ['preconnect', 'dns-prefetch'].forEach(function (rel) {
        var l = document.createElement('link');
        l.rel = rel; l.href = m[1];
        document.head.appendChild(l);
      });
    } catch (e) {}
  }

  // Aquece o canal vizinho de forma leve: pede só o manifesto .m3u8
  // e cancela assim que o servidor responde (não baixa vídeo).
  // No máximo 2 ao mesmo tempo, mesmo canal só 1x por minuto.
  function warmManifest(url) {
    if (!url || typeof fetch === 'undefined') return;
    var now = Date.now();
    if (_warmed[url] && now - _warmed[url] < 60000) return;
    if (_warmActive >= 2) return;
    _warmed[url] = now;
    _warmActive++;
    var ctrl = null, timer = null, done = false;
    function finish() {
      if (done) return; done = true; _warmActive--;
      if (timer) clearTimeout(timer);
    }
    var opts = { method: 'GET', mode: 'no-cors', credentials: 'omit', cache: 'no-store' };
    if (typeof AbortController !== 'undefined') {
      ctrl = new AbortController();
      opts.signal = ctrl.signal;
      timer = setTimeout(function () { try { ctrl.abort(); } catch (e) {} finish(); }, 2500);
    }
    try {
      fetch(url, opts).then(function () {
        // Servidor respondeu (conexão e sessão aquecidas): cancela
        // antes de baixar qualquer pedaço de vídeo.
        if (ctrl) { try { ctrl.abort(); } catch (e) {} }
        finish();
      }).catch(finish);
    } catch (e) { finish(); }
  }

  // Aceita array, objeto de itens {id: {...}}, ou embrulhos comuns
  // ({data: [...]}, {streams: [...]}). Devolve sempre um array.
  function normalizeList(data) {
    if (Array.isArray(data)) return data;
    if (data && typeof data === 'object') {
      var keys = ['data', 'streams', 'items', 'results'];
      for (var i = 0; i < keys.length; i++) {
        if (Array.isArray(data[keys[i]])) return data[keys[i]];
      }
      var out = [];
      for (var k in data) {
        if (Object.prototype.hasOwnProperty.call(data, k)) {
          var v = data[k];
          if (v && typeof v === 'object' && !Array.isArray(v)) out.push(v);
        }
      }
      return out;
    }
    return [];
  }

  // Mantém só os campos que a tela usa (menos memória na TV) e
  // normaliza a categoria: category_ids[] vira category_id principal
  // e item sem categoria ganha a categoria que foi pedida ao painel.
  function normalizeItem(it, requestedCategoryId) {
    if (!it || typeof it !== 'object') return null;
    var catIds = [];
    if (Array.isArray(it.category_ids)) {
      it.category_ids.forEach(function (c) {
        if (c !== null && c !== undefined && String(c) !== '') catIds.push(String(c));
      });
    }
    var catId = (it.category_id === null || it.category_id === undefined)
      ? '' : String(it.category_id);
    if ((!catId || catId === '0') && catIds.length) catId = catIds[0];
    if ((!catId || catId === '0') && requestedCategoryId !== null &&
        requestedCategoryId !== undefined && String(requestedCategoryId) !== '') {
      catId = String(requestedCategoryId);
    }
    if (catId && catIds.indexOf(catId) === -1) catIds.push(catId);
    return {
      stream_id: it.stream_id,
      num: it.num,
      series_id: it.series_id,
      name: it.name || it.title || '',
      stream_icon: it.stream_icon || it.cover || it.icon || '',
      cover: it.cover || it.stream_icon || '',
      category_id: catId,
      category_ids: catIds,
      category_name: it.category_name || '',
      rating: it.rating || '',
      year: it.year || '',
      container_extension: it.container_extension || '',
      plot: it.plot || it.description || '',
      genre: it.genre || '',
      cast: it.cast || '',
      director: it.director || '',
      duration: it.duration || '',
      releaseDate: it.releaseDate || it.releasedate || it.release_date || '',
      backdrop: (Array.isArray(it.backdrop_path) && it.backdrop_path[0]) || it.backdrop || ''
    };
  }

  function normalizeItems(data, requestedCategoryId) {
    var list = normalizeList(data);
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var it = normalizeItem(list[i], requestedCategoryId);
      if (it && (it.stream_id !== undefined || it.series_id !== undefined)) out.push(it);
    }
    return out;
  }

  function normalizeCategories(data) {
    var list = normalizeList(data);
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var c = list[i];
      if (!c || typeof c !== 'object') continue;
      if (c.category_id === null || c.category_id === undefined) continue;
      out.push({
        category_id: String(c.category_id),
        category_name: c.category_name || c.name || ''
      });
    }
    return out;
  }

  function hasCategory(categoryId) {
    return categoryId !== null && categoryId !== undefined && String(categoryId) !== '';
  }

  // Autentica no painel. Retorna { user_info, server_info }.
  function login(dns, username, password) {
    preconnect(dns);
    return getJson(buildUrl(dns, username, password, null), 30000).then(function (data) {
      var ui = data && data.user_info;
      if (!ui || Number(ui.auth) !== 1) {
        throw new Error('Login ou senha inválidos (ou conta expirada)');
      }
      return data;
    });
  }

  function getLiveCategories(dns, username, password) {
    return cached(cacheKey(dns, username, 'get_live_categories'), CACHE_TTL.cats, function () {
      return getJson(buildUrl(dns, username, password, 'get_live_categories'), 30000)
        .then(normalizeCategories);
    }, true);
  }

  function getLiveStreams(dns, username, password, categoryId) {
    var url = buildUrl(dns, username, password, 'get_live_streams');
    if (hasCategory(categoryId)) url += '&category_id=' + encodeURIComponent(categoryId);
    return cached(cacheKey(dns, username, 'get_live_streams', categoryId), CACHE_TTL.streams, function () {
      return getJson(url, hasCategory(categoryId) ? 60000 : 45000).then(function (data) {
        return normalizeItems(data, categoryId);
      });
    });
  }

  function getVodCategories(dns, username, password) {
    return cached(cacheKey(dns, username, 'get_vod_categories'), CACHE_TTL.cats, function () {
      return getJson(buildUrl(dns, username, password, 'get_vod_categories'), 30000)
        .then(normalizeCategories);
    }, true);
  }

  function getVodStreams(dns, username, password, categoryId) {
    var url = buildUrl(dns, username, password, 'get_vod_streams');
    if (hasCategory(categoryId)) url += '&category_id=' + encodeURIComponent(categoryId);
    return cached(cacheKey(dns, username, 'get_vod_streams', categoryId), CACHE_TTL.streams, function () {
      return getJson(url, 60000).then(function (data) {
        return normalizeItems(data, categoryId);
      });
    });
  }

  function getSeriesCategories(dns, username, password) {
    return cached(cacheKey(dns, username, 'get_series_categories'), CACHE_TTL.cats, function () {
      return getJson(buildUrl(dns, username, password, 'get_series_categories'), 30000)
        .then(normalizeCategories);
    }, true);
  }

  function getSeries(dns, username, password, categoryId) {
    var url = buildUrl(dns, username, password, 'get_series');
    if (hasCategory(categoryId)) url += '&category_id=' + encodeURIComponent(categoryId);
    return cached(cacheKey(dns, username, 'get_series', categoryId), CACHE_TTL.streams, function () {
      return getJson(url, 60000).then(function (data) {
        return normalizeItems(data, categoryId);
      });
    });
  }

  // Detalhe do filme (sinopse, elenco, duracao...). Melhor esforco:
  // se o painel nao devolver, a tela mostra o que a lista ja tinha.
  function getVodInfo(dns, username, password, vodId) {
    return cached(cacheKey(dns, username, 'get_vod_info', vodId), CACHE_TTL.info, function () {
      return getJson(
        buildUrl(dns, username, password, 'get_vod_info') +
        '&vod_id=' + encodeURIComponent(vodId), 20000
      ).then(function (data) { return data || {}; });
    });
  }

  function getSeriesInfo(dns, username, password, seriesId) {
    return cached(cacheKey(dns, username, 'get_series_info', seriesId), CACHE_TTL.info, function () {
      return getJson(
        buildUrl(dns, username, password, 'get_series_info') +
        '&series_id=' + encodeURIComponent(seriesId), 30000
      ).then(function (data) {
        return data || {};
      });
    });
  }

  // EPG curto do canal (guia de programação) — melhor esforço.
  function getShortEpg(dns, username, password, streamId, limit) {
    var url = buildUrl(dns, username, password, 'get_short_epg') +
      '&stream_id=' + encodeURIComponent(streamId) +
      '&limit=' + (limit || 4);
    return cached(cacheKey(dns, username, 'get_short_epg', streamId), CACHE_TTL.epg, function () {
      return getJson(url, 15000).then(function (data) {
        return (data && data.epg_listings) || [];
      });
    }).catch(function () {
      return [];
    });
  }

  // URLs de reprodução (o painel gera o stream a partir delas).
  function liveStreamUrl(dns, username, password, streamId, useTs) {
    var base = normalizeDns(dns);
    return useTs
      ? base + '/live/' + encodeURIComponent(username) + '/' + encodeURIComponent(password) + '/' + streamId + '.ts'
      : base + '/live/' + encodeURIComponent(username) + '/' + encodeURIComponent(password) + '/' + streamId + '.m3u8';
  }

  function normExt(ext) {
    var e = String(ext || 'mp4').trim().toLowerCase().replace(/^\.+/, '');
    return e || 'mp4';
  }
  function vodStreamUrl(dns, username, password, streamId, ext) {
    var base = normalizeDns(dns);
    return base + '/movie/' + encodeURIComponent(username) + '/' + encodeURIComponent(password) + '/' + streamId + '.' + normExt(ext);
  }

  function seriesEpisodeUrl(dns, username, password, episodeId, ext) {
    var base = normalizeDns(dns);
    return base + '/series/' + encodeURIComponent(username) + '/' + encodeURIComponent(password) + '/' + episodeId + '.' + normExt(ext);
  }

  global.NTVXtream = {
    normalizeDns: normalizeDns,
    normalizeList: normalizeList,
    normalizeItems: normalizeItems,
    normalizeCategories: normalizeCategories,
    login: login,
    getLiveCategories: getLiveCategories,
    getLiveStreams: getLiveStreams,
    getVodCategories: getVodCategories,
    getVodStreams: getVodStreams,
    getSeriesCategories: getSeriesCategories,
    getSeries: getSeries,
    getVodInfo: getVodInfo,
    getSeriesInfo: getSeriesInfo,
    getShortEpg: getShortEpg,
    clearCache: clearCache,
    preconnect: preconnect,
    warmManifest: warmManifest,
    normExt: normExt,
    liveStreamUrl: liveStreamUrl,
    vodStreamUrl: vodStreamUrl,
    seriesEpisodeUrl: seriesEpisodeUrl
  };
})(window);
