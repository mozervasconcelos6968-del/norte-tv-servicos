// Cliente da API Xtream Codes (player_api.php) — portado do app Android
// Norte Play (xtream.js) para JS puro de web app Tizen.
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

  function needsProxy(dns) {
    return typeof location !== 'undefined' && location.protocol === 'https:' &&
      /^http:\/\//i.test(normalizeDns(dns)) &&
      global.NTV_CONFIG && global.NTV_CONFIG.SUPABASE_URL;
  }

  function proxyApi(dns, username, password, action, params, timeoutMs) {
    var c = global.NTV_CONFIG;
    var url = c.SUPABASE_URL.replace(/\/+$/, '') + '/functions/v1/norte-play-proxy';
    var ctrl = null; var t = null;
    var opts = {
      method: 'POST',
      headers: {
        apikey: c.SUPABASE_ANON_KEY,
        Authorization: 'Bearer ' + c.SUPABASE_ANON_KEY,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ login: username, password: password, action: action || '', params: params || {} })
    };
    if (typeof AbortController !== 'undefined') {
      ctrl = new AbortController(); opts.signal = ctrl.signal;
      t = setTimeout(function () { ctrl.abort(); }, timeoutMs || 30000);
    }
    return fetch(url, opts).then(function (res) {
      if (t) clearTimeout(t);
      if (res.status === 401 || res.status === 403) {
        throw new Error('Login ou senha inválidos (ou conta expirada)');
      }
      if (!res.ok) throw new Error('O servidor da lista não respondeu. Tente de novo.');
      return res.text();
    }).then(parseJsonText).catch(function (e) {
      if (t) clearTimeout(t);
      if (e && e.name === 'AbortError') throw new Error('Tempo esgotado — confira sua internet e tente de novo.');
      if (e && e.message && /^(Login ou senha|O servidor|Resposta inválida)/.test(e.message)) throw e;
      throw new Error('Não consegui conectar. Confira sua internet e tente de novo.');
    });
  }

  function apiCall(dns, username, password, action, params, timeoutMs) {
    if (needsProxy(dns)) {
      // Primeiro tenta direto no servidor em https, saindo do IP do
      // celular igual aos outros aplicativos (alguns servidores
      // travam login que vem de IP de servidor/ponte e devolvem
      // "login inválido" mesmo com a senha certa). Se o navegador
      // bloquear (CORS) ou o servidor não responder em https, cai
      // para a ponte.
      var httpsDns = normalizeDns(dns).replace(/^http:\/\//i, 'https://');
      var url = buildUrl(httpsDns, username, password, action);
      if (params) {
        for (var k in params) {
          if (params[k] !== undefined && params[k] !== null && String(params[k]) !== '') {
            url += '&' + k + '=' + encodeURIComponent(params[k]);
          }
        }
      }
      return getJson(url, Math.min(timeoutMs || 20000, 15000)).then(function (data) {
        if (data && typeof data === 'object') return data;
        throw new Error('resposta vazia');
      }).catch(function () {
        return proxyApi(dns, username, password, action, params, timeoutMs);
      });
    }
    var url = buildUrl(dns, username, password, action);
    if (params) {
      for (var k in params) {
        if (params[k] !== undefined && params[k] !== null && String(params[k]) !== '') {
          url += '&' + k + '=' + encodeURIComponent(params[k]);
        }
      }
    }
    return getJson(url, timeoutMs);
  }

  function proxyStreamUrl(dns, username, directUrl) {
    if (!needsProxy(dns)) return directUrl;
    var c = global.NTV_CONFIG;
    return c.SUPABASE_URL.replace(/\/+$/, '') +
      '/functions/v1/norte-play-proxy?login=' + encodeURIComponent(username) +
      '&stream=' + encodeURIComponent(directUrl);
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
      if (res.status === 401 || res.status === 403) {
        throw new Error('Login ou senha inválidos (ou conta expirada)');
      }
      if (!res.ok) throw new Error('O servidor da lista não respondeu. Tente de novo.');
      return res.text();
    }).then(function (txt) {
      return parseJsonText(txt);
    }).catch(function (e) {
      if (t) clearTimeout(t);
      if (e && e.name === 'AbortError') throw new Error('Tempo esgotado — confira sua internet e tente de novo.');
      if (e && e.message && /^(Login ou senha|O servidor|Resposta inválida)/.test(e.message)) throw e;
      // TypeError "Failed to fetch" e afins: nunca mostrar inglês cru.
      throw new Error('Não consegui conectar. Confira sua internet e tente de novo.');
    });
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
    return apiCall(dns, username, password, null, null, 30000).then(function (data) {
      var ui = data && data.user_info;
      if (!ui || Number(ui.auth) !== 1) {
        throw new Error('Login ou senha inválidos (ou conta expirada)');
      }
      return data;
    });
  }

  function getLiveCategories(dns, username, password) {
    return apiCall(dns, username, password, 'get_live_categories', null, 30000)
      .then(normalizeCategories);
  }

  function getLiveStreams(dns, username, password, categoryId) {
    return apiCall(dns, username, password, 'get_live_streams',
      hasCategory(categoryId) ? { category_id: categoryId } : null,
      hasCategory(categoryId) ? 60000 : 45000).then(function (data) {
      return normalizeItems(data, categoryId);
    });
  }

  function getVodCategories(dns, username, password) {
    return apiCall(dns, username, password, 'get_vod_categories', null, 30000)
      .then(normalizeCategories);
  }

  function getVodStreams(dns, username, password, categoryId) {
    return apiCall(dns, username, password, 'get_vod_streams',
      hasCategory(categoryId) ? { category_id: categoryId } : null, 60000).then(function (data) {
      return normalizeItems(data, categoryId);
    });
  }

  function getSeriesCategories(dns, username, password) {
    return apiCall(dns, username, password, 'get_series_categories', null, 30000)
      .then(normalizeCategories);
  }

  function getSeries(dns, username, password, categoryId) {
    return apiCall(dns, username, password, 'get_series',
      hasCategory(categoryId) ? { category_id: categoryId } : null, 60000).then(function (data) {
      return normalizeItems(data, categoryId);
    });
  }

  // Detalhe do filme (sinopse, elenco, duracao...). Melhor esforco:
  // se o painel nao devolver, a tela mostra o que a lista ja tinha.
  function getVodInfo(dns, username, password, vodId) {
    return apiCall(dns, username, password, 'get_vod_info', { vod_id: vodId }, 20000).then(function (data) { return data || {}; });
  }

  function getSeriesInfo(dns, username, password, seriesId) {
    return apiCall(dns, username, password, 'get_series_info', { series_id: seriesId }, 30000).then(function (data) {
      return data || {};
    });
  }

  // EPG curto do canal (guia de programação) — melhor esforço.
  function getShortEpg(dns, username, password, streamId, limit) {
    return apiCall(dns, username, password, 'get_short_epg',
      { stream_id: streamId, limit: limit || 4 }, 15000).then(function (data) {
      return (data && data.epg_listings) || [];
    }).catch(function () {
      return [];
    });
  }

  // URLs de reprodução (o painel gera o stream a partir delas).
  function liveStreamUrl(dns, username, password, streamId, useTs) {
    var base = normalizeDns(dns);
    var direct = useTs
      ? base + '/live/' + encodeURIComponent(username) + '/' + encodeURIComponent(password) + '/' + streamId + '.ts'
      : base + '/live/' + encodeURIComponent(username) + '/' + encodeURIComponent(password) + '/' + streamId + '.m3u8';
    return proxyStreamUrl(dns, username, direct);
  }

  function normExt(ext) {
    var e = String(ext || 'mp4').trim().toLowerCase().replace(/^\.+/, '');
    return e || 'mp4';
  }
  function vodStreamUrl(dns, username, password, streamId, ext) {
    var base = normalizeDns(dns);
    return proxyStreamUrl(dns, username,
      base + '/movie/' + encodeURIComponent(username) + '/' + encodeURIComponent(password) + '/' + streamId + '.' + normExt(ext));
  }

  function seriesEpisodeUrl(dns, username, password, episodeId, ext) {
    var base = normalizeDns(dns);
    return proxyStreamUrl(dns, username,
      base + '/series/' + encodeURIComponent(username) + '/' + encodeURIComponent(password) + '/' + episodeId + '.' + normExt(ext));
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
    normExt: normExt,
    liveStreamUrl: liveStreamUrl,
    vodStreamUrl: vodStreamUrl,
    seriesEpisodeUrl: seriesEpisodeUrl
  };
})(window);
