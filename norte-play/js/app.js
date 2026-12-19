// Norte Play — reprodutor de mídia independente (Samsung/LG).
// Funcionamento estilo streaming: login só usuário/senha, tela de
// perfis locais, menu lateral (Início, Canais, Filmes, Séries,
// Favoritos, Configuração), grades de capas e continuar assistindo.
// Marca fixa Norte Play (preto #02040A + azul neon #00CFFF).
// Sem conteúdo adulto: categorias restritas são filtradas
// permanentemente, sem PIN, classificação livre.
//
// JS puro, sem módulos: roda no WebKit/Chromium das TVs Samsung
// (Tizen 4.0+) e LG (webOS). Navegação 100% pelo controle remoto
// (setas + Enter + Voltar); sem toque.

(function () {
  'use strict';

  var CFG = window.NTV_CONFIG || {};
  var APP_VERSION = CFG.APP_VERSION || '1.1.0';
  var pendingPreviewSection = null; // Smart Hub Preview deep link

  // ---------- Armazenamento (localStorage, prefixo igual ao Android) ----------
  var CREDS_KEY = '@norteplay:creds';
  var FAVS_KEY = '@norteplay:favs';
  var ACTIVATION_KEY = '@norteplay:activation';
  var PROGRESS_KEY = '@norteplay:progress';
  var PROFILES_KEY = '@norteplay:profiles';
  var PROFILE_KEY = '@norteplay:profile';

  function storeGet(k) {
    try { return window.localStorage.getItem(k); } catch (e) { return null; }
  }
  function storeSet(k, v) {
    try { window.localStorage.setItem(k, v); } catch (e) {}
  }
  function storeDel(k) {
    try { window.localStorage.removeItem(k); } catch (e) {}
  }

  // ---------- Temas (iguais aos do Android — theme.js) ----------
  var THEMES = [
    { id: 'norte-play', name: 'Norte Play', appName: 'Norte Play', colors: {
      navy: '#050A14', navyDark: '#02040A', card: '#0A1428', cardLight: '#10203F',
      gold: '#00CFFF', onAccent: '#02040A', text: '#FFFFFF', muted: '#9FC7E8',
      danger: '#FF6B6B', border: '#144A7A', playerBg: '#000000' } }
  ];

  function getThemeById(id) {
    for (var i = 0; i < THEMES.length; i++) {
      if (THEMES[i].id === id) return THEMES[i];
    }
    return THEMES[0];
  }

  // ---------- Detecção por nome de categoria (igual ao Android) ----------
  var ADULT_TERMS = ['adult', 'xxx', 'porn', '+18', '18+', 'erotic', 'erotico', 'sexo'];

  function normName(name) {
    var n = String(name || '').toLowerCase();
    try { n = n.normalize('NFD').replace(/[\u0300-\u036f]/g, ''); } catch (e) {}
    return n;
  }
  function nameHas(name, terms) {
    var n = normName(name);
    for (var i = 0; i < terms.length; i++) {
      if (n.indexOf(terms[i]) !== -1) return true;
    }
    return false;
  }
  function isAdultCategoryName(name) { return nameHas(name, ADULT_TERMS); }
  function catIsAdult(cat) { return !!cat && isAdultCategoryName(cat.category_name); }
  function itemIsAdult(item, cats) {
    if (!item) return false;
    if (isAdultCategoryName(item.category_name)) return true;
    if (cats) {
      for (var i = 0; i < cats.length; i++) {
        if (String(cats[i].category_id) === String(item.category_id)) {
          return isAdultCategoryName(cats[i].category_name);
        }
      }
    }
    return false;
  }
  function itemCategoryIds(item) {
    var ids = [];
    if (!item) return ids;
    if (Array.isArray(item.category_ids)) {
      item.category_ids.forEach(function (c) { ids.push(String(c)); });
    }
    if (item.category_id !== null && item.category_id !== undefined &&
        String(item.category_id) !== '' && ids.indexOf(String(item.category_id)) === -1) {
      ids.push(String(item.category_id));
    }
    return ids;
  }
  function itemInCategory(item, categoryId) {
    if (categoryId === null || categoryId === undefined || String(categoryId) === '') return true;
    return itemCategoryIds(item).indexOf(String(categoryId)) !== -1;
  }
  function adultCategoryIdSet(cats) {
    var set = {};
    (cats || []).forEach(function (c) {
      if (catIsAdult(c)) set[String(c.category_id)] = true;
    });
    return set;
  }
  function itemIsAdultFast(item, adultIds) {
    if (!item) return false;
    if (isAdultCategoryName(item.category_name)) return true;
    var ids = itemCategoryIds(item);
    for (var i = 0; i < ids.length; i++) if (adultIds[ids[i]]) return true;
    return false;
  }

  // ---------- Estado ----------
  var S = {
    screen: 'boot',
    booting: true,
    busy: false,
    error: '',
    notice: '',
    username: '',
    password: '',
    creds: null,       // { dns, username, password }
    userInfo: null,
    brand: null,       // { login, appName, themeId, themeColors, logoUrl }
    theme: THEMES[0],  // tema em uso (objeto com colors)
    favs: [],
    profiles: [],
    profile: null,     // perfil local ativo { id, name }
    newProfileName: '',
    liveCats: [], liveItems: [], liveLoaded: false, liveLoading: false,
    liveError: '', liveAllLoaded: false, liveByCat: {}, liveLimit: 80,
    liveCatId: '', liveSearch: '', selected: null, epg: [], epgLoading: false,
    vodCats: [], vodItems: [], vodLoaded: false, vodLoading: false, vodError: '',
    vodAllLoaded: false, vodByCat: {}, vodCatId: '', vodSearch: '', vodLimit: 60,
    seriesCats: [], seriesItems: [], seriesLoaded: false, seriesLoading: false,
    seriesError: '', seriesAllLoaded: false, seriesByCat: {},
    seriesCatId: '', seriesSearch: '', seriesLimit: 60, catLimit: 100, epLimit: 100,
    seriesDetail: null, loadingSeries: false,
    vodDetail: null, loadingVodDetail: false,
    player: null,      // { url, title, streamId, live }
    playerReturn: 'home',
    isTs: false,
    lastSection: 'home',
    nowTick: Date.now()
  };

  // ---------- Utilidades ----------
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function $(sel) { return document.querySelector(sel); }
  function fmtDate(ts) {
    // exp_date do Xtream: timestamp em segundos.
    try {
      var d = new Date((Number(ts) || 0) * 1000);
      if (!d.getTime()) return '';
      return d.toLocaleDateString('pt-BR');
    } catch (e) { return ''; }
  }
  function validityText() {
    if (S.userInfo && S.userInfo.exp_date) {
      return 'Válido até ' + fmtDate(S.userInfo.exp_date);
    }
    return '';
  }
  // Nome FIXO Norte Play; a LOGO pode ser a do revendedor do cliente
  // (logo_url vinda do painel no login, aprovada pelo dono em
  // 19/12/2026). Sem logo do revendedor — ou se ela falhar ao
  // carregar — volta o icon.png padrão do Norte Play.
  function appName() { return 'Norte Play'; }
  // Aceita só data URL png/jpeg (upload do painel) ou http/https
  // (logo antiga por link). Qualquer outra coisa é descartada.
  function validLogoUrl(v) {
    if (typeof v !== 'string') return '';
    var s = v.replace(/^\s+|\s+$/g, '');
    if (/^data:image\/(png|jpeg);base64,[A-Za-z0-9+\/]+={0,2}$/.test(s)) {
      return s.length <= 800000 ? s : '';
    }
    if (/^https?:\/\/[^\s"'<>]+$/i.test(s)) {
      return s.length <= 4096 ? s : '';
    }
    return '';
  }
  function logoHtml(cls) {
    var logo = S.brand ? validLogoUrl(S.brand.logoUrl) : '';
    if (logo) {
      return '<img class="' + cls + '" src="' + esc(logo) + '" alt="Norte Play" ' +
        'onerror="this.onerror=function(){this.style.display=\'none\'};this.src=\'icon.png\'">';
    }
    return '<img class="' + cls + '" src="icon.png" alt="Norte Play" onerror="this.style.display=\'none\'">';
  }

  function applyTheme() {
    var c = S.theme.colors;
    var r = document.documentElement.style;
    r.setProperty('--navy', c.navy);
    r.setProperty('--navy-dark', c.navyDark);
    r.setProperty('--card', c.card);
    r.setProperty('--card-light', c.cardLight);
    r.setProperty('--gold', c.gold);
    r.setProperty('--on-accent', c.onAccent);
    r.setProperty('--text', c.text);
    r.setProperty('--muted', c.muted);
    r.setProperty('--danger', c.danger);
    r.setProperty('--border', c.border);
    r.setProperty('--player-bg', c.playerBg || '#000000');
  }

  // Tema fixo da marca (preto + azul neon); painel não altera cores.
  function resolveTheme() {
    S.theme = THEMES[0];
    applyTheme();
  }

  // ---------- Navegação por controle remoto ----------
  // Elementos focáveis: [data-f]. Setas movem para o vizinho mais
  // próximo naquela direção (geometria); Enter ativa; Voltar volta.
  var Focus = {
    current: null,
    collect: function () {
      var all = document.querySelectorAll('[data-f]');
      var list = [];
      var modalOpen = !!document.querySelector('.modal-overlay');
      for (var i = 0; i < all.length; i++) {
        var el = all[i];
        var inModal = !!el.closest('.modal-overlay');
        if (modalOpen && !inModal) continue;
        if (!modalOpen && inModal) continue;
        if (el.disabled) continue;
        // Visível? getComputedStyle funciona na TV e no teste; o
        // offsetParent é só o fallback (em alguns motores ele é null
        // sem layout, como no jsdom).
        var visible = true;
        try {
          var cs = window.getComputedStyle(el);
          if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) visible = false;
        } catch (e) {
          if (el.offsetParent === null && el.tagName !== 'INPUT') visible = false;
        }
        if (!visible) continue;
        list.push(el);
      }
      return list;
    },
    set: function (el, scroll) {
      if (!el) return;
      if (Focus.current) Focus.current.classList.remove('focused');
      Focus.current = el;
      el.classList.add('focused');
      if (scroll !== false) Focus.scrollIntoView(el);
    },
    first: function () {
      var list = Focus.collect();
      if (list.length) Focus.set(list[0]);
    },
    scrollIntoView: function (el) {
      try {
        var node = el;
        while (node && node !== document.body) {
          var r = el.getBoundingClientRect();
          var pr = node.getBoundingClientRect();
          if (node.scrollHeight > node.clientHeight + 4) {
            if (r.top < pr.top + 8) node.scrollTop -= (pr.top + 8 - r.top);
            else if (r.bottom > pr.bottom - 8) node.scrollTop += (r.bottom - (pr.bottom - 8));
          }
          if (node.scrollWidth > node.clientWidth + 4) {
            if (r.left < pr.left + 8) node.scrollLeft -= (pr.left + 8 - r.left);
            else if (r.right > pr.right - 8) node.scrollLeft += (r.right - (pr.right - 8));
          }
          node = node.parentElement;
        }
      } catch (e) {}
    },
    move: function (dir) {
      var list = Focus.collect();
      if (!list.length) return;
      var cur = Focus.current;
      if (!cur || list.indexOf(cur) === -1) { Focus.set(list[0]); return; }
      function zone(el) { return el.getAttribute && el.getAttribute('data-zone'); }
      function center(el) {
        var r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      }
      var cc = center(cur);
      var z = zone(cur);
      // Menu lateral: cima/baixo anda no menu; direita entra no conteúdo.
      if (z === 'menu') {
        if (dir === 'left') return;
        if (dir === 'right') {
          var content = list.filter(function (el) { return zone(el) !== 'menu'; });
          var auto = content.filter(function (el) {
            return el.hasAttribute && el.hasAttribute('data-autofocus');
          })[0];
          if (auto) { Focus.set(auto); return; }
          var bestC = null, bestCS = Infinity;
          content.forEach(function (el) {
            var c = center(el);
            var score = Math.abs(c.y - cc.y) * 3 + Math.abs(c.x - cc.x);
            if (score < bestCS) { bestCS = score; bestC = el; }
          });
          if (bestC) Focus.set(bestC);
          return;
        }
      }
      var horizontal = dir === 'left' || dir === 'right';
      var best = null, bestScore = Infinity;
      list.forEach(function (el) {
        if (el === cur) return;
        // Seta vertical nunca cai no menu lateral (só a esquerda chega lá).
        if (!horizontal && zone(el) === 'menu') return;
        if (dir === 'right' && zone(el) === 'menu') return;
        var c = center(el);
        var dx = c.x - cc.x, dy = c.y - cc.y;
        var p, sec;
        if (dir === 'right') { if (dx <= 4) return; p = dx; sec = Math.abs(dy); }
        else if (dir === 'left') { if (dx >= -4) return; p = -dx; sec = Math.abs(dy); }
        else if (dir === 'down') { if (dy <= 4) return; p = dy; sec = Math.abs(dx); }
        else { if (dy >= -4) return; p = -dy; sec = Math.abs(dx); }
        // Penalidade forte no eixo cruzado: anda na fileira/coluna certa.
        var score = p + sec * (horizontal ? 4 : 3);
        if (z === 'menu' && zone(el) === 'menu') score -= 100000;
        if (score < bestScore) { bestScore = score; best = el; }
      });
      if (best) Focus.set(best);
    }
  };

  function isTyping() {
    var a = document.activeElement;
    return a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA');
  }

  // Teclas do controle Samsung: setas 37-40, Enter 13, Voltar 10009,
  // mídia: Play 415, Pause 19, Stop 413, FF 417, RW 412.

  // Barra do player: some sozinha apos 4s, volta a qualquer tecla.
  var playerBarTimer = null;
  function showPlayerBar() {
    var bar = document.querySelector('.player-bar');
    if (!bar) return;
    bar.classList.remove('bar-hidden');
    if (playerBarTimer) clearTimeout(playerBarTimer);
    playerBarTimer = setTimeout(function () {
      var b = document.querySelector('.player-bar');
      if (b && S.screen === 'player') b.classList.add('bar-hidden');
    }, 4000);
  }

  document.addEventListener('keydown', function (ev) {
    var k = ev.keyCode;
    if (isTyping()) {
      if (k === 10009 || k === 461 || k === 27) {
        document.activeElement.blur();
        Focus.first();
        ev.preventDefault();
      }
      return;
    }
    if (S.screen === 'player') {
      showPlayerBar();
      if (k === 10009 || k === 461 || k === 27 || k === 8) { goBack(); ev.preventDefault(); return; }
      if (k === 415 || k === 19) { Player.togglePlay(); ev.preventDefault(); return; }
      if (k === 413) { Player.stop(); ev.preventDefault(); return; }
      var onVideo = Focus.current && Focus.current.id === 'video-area';
      if (k === 13) {
        if (onVideo && Player.finished && S.player && S.player.nextEpisode) {
          playEpisode(S.player.nextEpisode);
        }
        else if (onVideo) { Player.togglePlay(); }
        else if (Focus.current) { Focus.current.click(); }
        ev.preventDefault(); return;
      }
      if (k === 37 || k === 39) {
        if (onVideo) { Player.seekBy(k === 39 ? 10 : -10); ev.preventDefault(); return; }
        Focus.move(k === 37 ? 'left' : 'right'); ev.preventDefault(); return;
      }
      if (k === 38) { Focus.move('up'); ev.preventDefault(); return; }
      if (k === 40) { Focus.move('down'); ev.preventDefault(); return; }
      return;
    }
    if (k === 403) { toggleFavFocused(); ev.preventDefault(); return; }
    if (k === 37) { Focus.move('left'); ev.preventDefault(); }
    else if (k === 38) { Focus.move('up'); ev.preventDefault(); }
    else if (k === 39) { Focus.move('right'); ev.preventDefault(); }
    else if (k === 40) { Focus.move('down'); ev.preventDefault(); }
    else if (k === 13) {
      var cur = Focus.current;
      if (cur) {
        ev.preventDefault();
        if (ev.stopPropagation) ev.stopPropagation();
        var act = cur.getAttribute && cur.getAttribute('data-act');
        // OK num canal toca NA HORA (sem detalhe/preview e sem o foco
        // cair no botao Voltar da tela seguinte).
        if (act === 'live-item' || act === 'live-play' || act === 'fav-item') {
          onAction(act, cur);
        } else if (cur.tagName === 'INPUT') { cur.focus(); }
        else { cur.click(); }
      }
    }
    else if (k === 10009 || k === 461 || k === 27 || k === 8) { goBack(); ev.preventDefault(); }
  });

  // Voltar: fecha modal -> sai do player -> volta de tela em tela.
  // Na tela inicial (home) e no login, Voltar SAI do app — é o que a
  // Samsung exige na certificação (na tela principal, Voltar fecha o app).
  function goBack() {
    if (S.screen === 'player') { Player.stop(); setScreen(S.playerReturn || 'home'); return; }
    if (S.screen === 'vod-detail') {
      if (S.vodDetail) S._focusKey = 'vod-' + S.vodDetail.item.stream_id;
      setScreen('vod'); return;
    }
    if (S.screen === 'episodes') {
      if (S.seriesDetail) S._focusKey = 'series-' + S.seriesDetail.series.series_id;
      setScreen('series'); return;
    }
    // Início, perfis e login são telas principais: Voltar sai do app
    // (exigência de certificação Samsung/LG). Das demais seções,
    // Voltar retorna ao Início.
    if (S.screen === 'home' || S.screen === 'login' || S.screen === 'profiles') { exitApp(); return; }
    setScreen('home');
  }

  // Fecha o app (tela principal). Na TV usa a API oficial do Tizen;
  // fora da TV (navegador/teste) tenta window.close() e não faz nada
  // se o navegador bloquear.
  function exitApp() {
    try {
      if (window.tizen && tizen.application) {
        tizen.application.getCurrentApplication().exit();
        return;
      }
    } catch (e) {}
    try { window.close(); } catch (e) {}
  }

  function setScreen(next) {
    S.screen = next;
    S.error = '';
    render();
  }

  // ---------- Login ----------
  // 1) resolve o login no painel (iptv_resolve_login): descobre a DNS +
  //    a marca (nome, tema, logo) e se está bloqueado;
  // 2) autentica no Xtream com a DNS resolvida (a senha é validada ao
  //    vivo contra o Xtream, nunca contra o painel).
  function doLogin(u, p, silent) {
    if (S.busy) return Promise.reject(new Error('Entrando...'));
    S.error = '';
    S.busy = true;
    render();
    return window.NTVSupabase.resolveLogin(u).then(function (res) {
      if (res.status === 'not_configured') {
        throw new Error('O painel do revendedor não está configurado neste app — fale com o revendedor.');
      }
      if (res.status === 'not_found') {
        storeDel(CREDS_KEY);
        storeDel(ACTIVATION_KEY); S.brand = null;
        throw new Error('Login não cadastrado — peça ao revendedor para cadastrar este login no painel.');
      }
      if (res.status === 'blocked') {
        storeDel(CREDS_KEY);
        storeDel(ACTIVATION_KEY); S.brand = null;
        throw new Error('Acesso bloqueado — fale com o revendedor.');
      }
      var d = res.data || {};
      if (!d.dns) {
        throw new Error('O revendedor ainda não cadastrou a DNS do painel.');
      }
      // DNS resolvida pelo painel — guardada para o passo do Xtream.
      S._lastDns = window.NTVXtream.normalizeDns(d.dns);
      // Logo do revendedor deste cliente (valor novo a cada entrada,
      // sem prender versão velha). Fica pendente e só vira a marca
      // da sessão depois que a senha autentica no Xtream — assim a
      // logo de uma conta nunca aparece para outra.
      S._pendingBrand = { login: u, appName: 'Norte Play', logoUrl: validLogoUrl(d.logo_url) };
      return window.NTVXtream.login(d.dns, u, p);
    }).then(function (data) {
      S.brand = S._pendingBrand || { login: u, appName: 'Norte Play', logoUrl: '' };
      S._pendingBrand = null;
      // Persiste junto do brand: reabrir/offline mostra a última logo.
      storeSet(ACTIVATION_KEY, JSON.stringify(S.brand));
      resolveTheme();
      var c = { dns: S._lastDns, username: u, password: p };
      S.creds = c;
      S.userInfo = (data && data.user_info) || null;
      storeSet(CREDS_KEY, JSON.stringify(c));
      S.liveCatId = '';
      S.liveSearch = '';
      S.selected = null;
      S.busy = false;
      loadProfiles();
      // Pré-carrega em segundo plano para o Início já abrir com capas.
      loadLive(); loadVod(); loadSeriesList();
      if (pendingPreviewSection) {
        var _sec = pendingPreviewSection; pendingPreviewSection = null;
        selectProfile(lastProfileId(), true);
        setTimeout(function () { enterSection(_sec); }, 50);
      } else {
        setScreen('profiles');
      }
    }).catch(function (e) {
      S._pendingBrand = null;
      S.busy = false;
      if (!silent) S.error = (e && e.message) || 'Falha ao entrar';
      if (S.screen !== 'login') setScreen('login'); else render();
      throw e;
    });
  }

  // ---------- Carregamento de dados ----------
  // ---------- Carregamento por categoria (v1.1.2) ----------
  // A lista completa de filmes/séries pode ter dezenas de milhares
  // de itens: um JSON único estoura tempo/memória da TV e a tela
  // ficava "sem conteúdo". Agora os itens vêm POR CATEGORIA (pedidos
  // pequenos), com cache; "Todas" carrega categoria por categoria,
  // em sequência, mostrando progresso. Erro não vira lista vazia:
  // aparece a mensagem com botão de tentar de novo.
  function firstNonAdultCat(cats) {
    for (var i = 0; i < (cats || []).length; i++) {
      if (!catIsAdult(cats[i])) return cats[i];
    }
    return (cats || [])[0] || null;
  }
  function mergeItems(existing, incoming, idKey) {
    var seen = {};
    var out = [];
    (existing || []).concat(incoming || []).forEach(function (it) {
      var id = String(it[idKey]);
      if (seen[id]) return;
      seen[id] = true;
      out.push(it);
    });
    return out;
  }
  function renderPreservingFocus() {
    if (Focus.current && Focus.current.getAttribute) {
      var k = Focus.current.getAttribute('data-fkey');
      if (k) S._focusKey = k;
    }
    render();
  }
  function delay(ms) {
    return new Promise(function (r) { setTimeout(r, ms); });
  }

  function loadLive() {
    if (!S.creds) return Promise.resolve(null);
    if (S.liveLoading) return S._livePromise || Promise.resolve(null);
    if (S.liveLoaded) return Promise.resolve({ categories: S.liveCats, items: S.liveItems });
    S.liveLoading = true;
    S.liveError = '';
    var c = S.creds;
    S._livePromise = window.NTVXtream.getLiveCategories(c.dns, c.username, c.password)
      .then(function (cats) {
        S.liveCats = cats || [];
        return window.NTVXtream.getLiveStreams(c.dns, c.username, c.password, null)
          .then(function (items) {
            if (!items || !items.length) throw new Error('lista vazia');
            S.liveItems = items;
            S.liveAllLoaded = true;
            S.liveByCat = {};
            S.liveCats.forEach(function (cat) { S.liveByCat[String(cat.category_id)] = true; });
          })
          .catch(function () {
            // Lista completa falhou (grande demais p/ TV): carrega só
            // as categorias de futebol ou a primeira categoria; as
            // outras vêm ao clicar nelas.
            var priority = [];
            var first = firstNonAdultCat(S.liveCats);
            if (first) priority = [first];
            var chain = Promise.resolve();
            var loadedAny = false;
            priority.forEach(function (cat) {
              chain = chain.then(function () {
                return loadLiveCategory(cat.category_id, true).then(function (n) {
                  if (n > 0) loadedAny = true;
                }).catch(function () {});
              });
            });
            return chain.then(function () {
              if (!loadedAny && !S.liveItems.length) {
                throw new Error('Não foi possível carregar os canais. Confira a internet e tente de novo.');
              }
              if (!S.liveCatId && priority.length === 1) {
                S.liveCatId = String(priority[0].category_id);
              }
            });
          });
      })
      .then(function () {
        S.liveLoaded = true;
        S.liveLoading = false;
        if (S.screen === 'home' || S.screen === 'live' || S.screen === 'fav') renderPreservingFocus();
        return { categories: S.liveCats, items: S.liveItems };
      })
      .catch(function (e) {
        S.liveLoading = false;
        S.liveLoaded = false;
        S.liveError = (e && e.message) || 'Não foi possível carregar os canais.';
        if (S.screen === 'live' || S.screen === 'home') renderPreservingFocus();
        return null;
      });
    return S._livePromise;
  }

  // Busca os canais de UMA categoria (cache) e junta à lista.
  function loadLiveCategory(categoryId, silent) {
    var id = String(categoryId);
    if (S.liveAllLoaded || S.liveByCat[id]) return Promise.resolve(0);
    var c = S.creds;
    return window.NTVXtream.getLiveStreams(c.dns, c.username, c.password, id)
      .then(function (items) {
        S.liveByCat[id] = true;
        S.liveItems = mergeItems(S.liveItems, items || [], 'stream_id');
        if (!silent && S.screen === 'live') renderPreservingFocus();
        return (items || []).length;
      });
  }

  // "Todas" no ao vivo (quando a lista completa falhou): categoria
  // por categoria, em sequência, com progresso.
  function loadLiveAllSequential() {
    if (S.liveAllLoaded || S._liveAllLoading) return Promise.resolve(true);
    S._liveAllLoading = true;
    var pending = S.liveCats.filter(function (cat) { return !S.liveByCat[String(cat.category_id)]; });
    var total = S.liveCats.length;
    var done = total - pending.length;
    var chain = Promise.resolve();
    pending.forEach(function (cat) {
      chain = chain.then(function () {
        return loadLiveCategory(cat.category_id, true).catch(function () { return 0; })
          .then(function () {
            done++;
            if (S.screen === 'live') {
              S.notice = 'Carregando tudo: ' + done + ' de ' + total + ' categorias...';
              renderPreservingFocus();
            }
            return delay(30);
          });
      });
    });
    return chain.then(function () {
      S._liveAllLoading = false;
      S.liveAllLoaded = true;
      S.notice = '';
      if (S.screen === 'live') renderPreservingFocus();
      return true;
    });
  }

  function loadVodCategory(categoryId) {
    return loadGridCategory('vod', categoryId);
  }
  function loadSeriesCategory(categoryId) {
    return loadGridCategory('series', categoryId);
  }

  // kind: 'vod' | 'series' — carrega UMA categoria com cache.
  function loadGridCategory(kind, categoryId) {
    var isVod = kind === 'vod';
    var byCat = isVod ? S.vodByCat : S.seriesByCat;
    var id = String(categoryId);
    if (byCat[id]) return Promise.resolve(0);
    var c = S.creds;
    var fetchFn = isVod ? window.NTVXtream.getVodStreams : window.NTVXtream.getSeries;
    return fetchFn(c.dns, c.username, c.password, id).then(function (items) {
      byCat[id] = true;
      if (isVod) S.vodItems = mergeItems(S.vodItems, items || [], 'stream_id');
      else S.seriesItems = mergeItems(S.seriesItems, items || [], 'series_id');
      return (items || []).length;
    });
  }

  // "Todas": categoria por categoria, em sequência (sem JSON gigante),
  // com progresso na tela. Pula as já carregadas.
  function loadGridAll(kind) {
    var isVod = kind === 'vod';
    var cats = isVod ? S.vodCats : S.seriesCats;
    var byCat = isVod ? S.vodByCat : S.seriesByCat;
    var screen = isVod ? 'vod' : 'series';
    var pending = cats.filter(function (cat) { return !byCat[String(cat.category_id)]; });
    var total = cats.length;
    var done = total - pending.length;
    var chain = Promise.resolve();
    pending.forEach(function (cat) {
      chain = chain.then(function () {
        return loadGridCategory(kind, cat.category_id).catch(function () { return 0; })
          .then(function () {
            done++;
            if (S.screen === screen) {
              S.notice = 'Carregando tudo: ' + done + ' de ' + total + ' categorias...';
              renderPreservingFocus();
            }
            return delay(30);
          });
      });
    });
    return chain.then(function () {
      if (isVod) S.vodAllLoaded = true; else S.seriesAllLoaded = true;
      S.notice = '';
      if (S.screen === screen) renderPreservingFocus();
    });
  }

  function loadVod() { return loadGrid('vod'); }
  function loadSeriesList() { return loadGrid('series'); }

  function loadGrid(kind) {
    var isVod = kind === 'vod';
    var screen = isVod ? 'vod' : 'series';
    if (!S.creds) return Promise.resolve(null);
    if (isVod ? S.vodLoading : S.seriesLoading) {
      return (isVod ? S._vodPromise : S._seriesPromise) || Promise.resolve(null);
    }
    if (isVod ? S.vodLoaded : S.seriesLoaded) {
      // Categorias já vieram: garante os itens da categoria aberta.
      var catId = isVod ? S.vodCatId : S.seriesCatId;
      if (catId) {
        return loadGridCategory(kind, catId).then(function () {
          if (S.screen === screen) renderPreservingFocus();
          return true;
        }).catch(function () { return null; });
      }
      return Promise.resolve(true);
    }
    if (isVod) { S.vodLoading = true; S.vodError = ''; }
    else { S.seriesLoading = true; S.seriesError = ''; }
    var c = S.creds;
    var catsFn = isVod ? window.NTVXtream.getVodCategories : window.NTVXtream.getSeriesCategories;
    var promise = catsFn(c.dns, c.username, c.password)
      .then(function (cats) {
        if (isVod) S.vodCats = cats || []; else S.seriesCats = cats || [];
        var list = isVod ? S.vodCats : S.seriesCats;
        var selected = isVod ? S.vodCatId : S.seriesCatId;
        if (!selected) {
          var first = firstNonAdultCat(list);
          if (first) {
            selected = String(first.category_id);
            if (isVod) S.vodCatId = selected; else S.seriesCatId = selected;
          }
        }
        if (!selected) return true;
        return loadGridCategory(kind, selected).then(function () { return true; });
      })
      .then(function () {
        if (isVod) { S.vodLoaded = true; S.vodLoading = false; }
        else { S.seriesLoaded = true; S.seriesLoading = false; }
        if (S.screen === screen || S.screen === 'home') renderPreservingFocus();
        return true;
      })
      .catch(function (e) {
        var msg = (e && e.message) || 'Não foi possível carregar. Confira a internet e tente de novo.';
        if (isVod) { S.vodLoading = false; S.vodLoaded = false; S.vodError = msg; }
        else { S.seriesLoading = false; S.seriesLoaded = false; S.seriesError = msg; }
        if (S.screen === screen) renderPreservingFocus();
        return null;
      });
    if (isVod) S._vodPromise = promise; else S._seriesPromise = promise;
    return promise;
  }

  function refreshData() {
    S.liveLoaded = false; S.liveAllLoaded = false; S.liveByCat = {};
    S.liveItems = []; S.liveCats = []; S.liveError = '';
    S.vodLoaded = false; S.vodAllLoaded = false; S.vodByCat = {};
    S.vodItems = []; S.vodCats = []; S.vodError = '';
    S.seriesLoaded = false; S.seriesAllLoaded = false; S.seriesByCat = {};
    S.seriesItems = []; S.seriesCats = []; S.seriesError = '';
    S.notice = 'Atualizando conteúdo...';
    loadLive();
    loadVod();
    loadSeriesList();
    renderPreservingFocus();
  }
  // EPG do canal destacado — melhor esforço.
  function loadEpg(streamId) {
    if (!S.creds || !streamId) return;
    S.epgLoading = true;
    var c = S.creds;
    window.NTVXtream.getShortEpg(c.dns, c.username, c.password, streamId, 4).then(function (list) {
      S.epg = list || [];
      S.epgLoading = false;
      if (S.screen === 'live') render();
    });
  }

  // ---------- Listas filtradas (mesmas regras do Android) ----------
  function visibleLiveItems() {
    var q = S.liveSearch.trim().toLowerCase();
    var adultIds = adultCategoryIdSet(S.liveCats);
    return S.liveItems.filter(function (it) {
      if (itemIsAdultFast(it, adultIds)) return false;
      if (!itemInCategory(it, S.liveCatId)) return false;
      if (q && String(it.name || '').toLowerCase().indexOf(q) === -1) return false;
      return true;
    });
  }
  function visibleLiveCats() {
    return S.liveCats.filter(function (cat) {
      if (catIsAdult(cat)) return false;
      return true;
    });
  }
  function visibleVodItems() {
    var q = S.vodSearch.trim().toLowerCase();
    var adultIds = adultCategoryIdSet(S.vodCats);
    return S.vodItems.filter(function (it) {
      if (itemIsAdultFast(it, adultIds)) return false;
      if (!itemInCategory(it, S.vodCatId)) return false;
      if (q && String(it.name || '').toLowerCase().indexOf(q) === -1) return false;
      return true;
    });
  }
  function visibleSeriesItems() {
    var q = S.seriesSearch.trim().toLowerCase();
    var adultIds = adultCategoryIdSet(S.seriesCats);
    return S.seriesItems.filter(function (it) {
      if (itemIsAdultFast(it, adultIds)) return false;
      if (!itemInCategory(it, S.seriesCatId)) return false;
      if (q && String(it.name || '').toLowerCase().indexOf(q) === -1) return false;
      return true;
    });
  }
  // ---------- Perfis locais (sem PIN; adulto continua fora) ----------
  var PROFILE_COLORS = ['#00CFFF', '#0090C8', '#35E0FF', '#0077B6', '#7DEBFF'];
  function profilesMap() {
    try { return JSON.parse(storeGet(PROFILES_KEY) || '{}') || {}; } catch (e) { return {}; }
  }
  function loadProfiles() {
    var user = ((S.creds && S.creds.username) || S.username || '').toLowerCase();
    var map = profilesMap();
    var list = map[user];
    if (!Array.isArray(list) || !list.length) {
      list = [
        { id: 'p1', name: 'Principal' },
        { id: 'p2', name: 'Família' },
        { id: 'p3', name: 'Crianças' }
      ];
      map[user] = list;
      storeSet(PROFILES_KEY, JSON.stringify(map));
    }
    S.profiles = list.slice(0, 5);
    return S.profiles;
  }
  function saveProfiles() {
    var user = ((S.creds && S.creds.username) || S.username || '').toLowerCase();
    var map = profilesMap();
    map[user] = S.profiles;
    storeSet(PROFILES_KEY, JSON.stringify(map));
  }
  function lastProfileId() {
    try {
      var v = JSON.parse(storeGet(PROFILE_KEY) || 'null');
      var user = ((S.creds && S.creds.username) || S.username || '').toLowerCase();
      if (v && v.user === user && v.id) return v.id;
    } catch (e) {}
    return S.profiles.length ? S.profiles[0].id : 'p1';
  }
  function selectProfile(id, silent) {
    var prof = null;
    S.profiles.forEach(function (pr) { if (String(pr.id) === String(id)) prof = pr; });
    if (!prof) prof = S.profiles[0] || { id: 'p1', name: 'Principal' };
    S.profile = prof;
    var user = ((S.creds && S.creds.username) || S.username || '').toLowerCase();
    storeSet(PROFILE_KEY, JSON.stringify({ user: user, id: prof.id }));
    loadFavs();
    if (!silent) setScreen('home');
  }
  function addProfile() {
    var name = (S.newProfileName || '').trim();
    if (!name) { S.error = 'Digite o nome do perfil.'; render(); return; }
    if (S.profiles.length >= 5) { S.error = 'Limite de 5 perfis neste aparelho.'; render(); return; }
    S.profiles.push({ id: 'p' + Date.now(), name: name.slice(0, 24) });
    S.newProfileName = '';
    S.error = '';
    saveProfiles();
    render();
  }

  // ---------- Favoritos locais por perfil ----------
  // Formato novo: [{kind:'live'|'movie'|'series', id, name, cover, ext}].
  // Formato antigo (só ids de canal) é migrado na leitura.
  function favStoreKey() {
    var user = ((S.creds && S.creds.username) || S.username || '').toLowerCase();
    var pid = S.profile ? S.profile.id : 'p1';
    return FAVS_KEY + ':' + user + ':' + pid;
  }
  function loadFavs() {
    var raw = storeGet(favStoreKey());
    if (!raw && S.profile && S.profile.id === 'p1') raw = storeGet(FAVS_KEY); // legado
    var list = [];
    try { list = JSON.parse(raw || '[]') || []; } catch (e) { list = []; }
    S.favs = list.map(function (f) {
      if (f && typeof f === 'object') {
        return { kind: f.kind || 'live', id: String(f.id), name: f.name || '',
          cover: f.cover || '', ext: f.ext || '' };
      }
      return { kind: 'live', id: String(f), name: '', cover: '', ext: '' };
    });
  }
  function saveFavs() { storeSet(favStoreKey(), JSON.stringify(S.favs)); }
  function isFav(kind, id) {
    return S.favs.some(function (f) { return f.kind === kind && String(f.id) === String(id); });
  }
  function toggleFavEntry(entry) {
    var i = -1;
    S.favs.forEach(function (f, idx) {
      if (f.kind === entry.kind && String(f.id) === String(entry.id)) i = idx;
    });
    if (i === -1) S.favs.unshift(entry); else S.favs.splice(i, 1);
    saveFavs();
    renderPreservingFocus();
  }
  function toggleFav(item, kind) {
    kind = kind || 'live';
    var id = kind === 'series' ? item.series_id : item.stream_id;
    toggleFavEntry({ kind: kind, id: String(id), name: item.name || '',
      cover: item.cover || item.stream_icon || '',
      ext: item.container_extension || '' });
  }
  // Botão vermelho do controle: favorita/desfavorita o item focado.
  function toggleFavFocused() {
    var cur = Focus.current;
    if (!cur || !cur.getAttribute) return;
    var act = cur.getAttribute('data-act');
    var id = cur.getAttribute('data-id');
    if (!id) return;
    if (act === 'live-item' || act === 'fav-item') {
      var ch = findItem(S.liveItems, id);
      if (ch) { S._focusKey = cur.getAttribute('data-fkey'); toggleFav(ch, 'live'); }
    } else if (act === 'vod-item') {
      var mv = findItem(S.vodItems, id);
      if (mv) { S._focusKey = cur.getAttribute('data-fkey'); toggleFav(mv, 'movie'); }
    } else if (act === 'series-item') {
      var sr = findItem(S.seriesItems, id, 'series_id');
      if (sr) { S._focusKey = cur.getAttribute('data-fkey'); toggleFav(sr, 'series'); }
    }
  }
  function favChannels() {
    return S.liveItems.filter(function (it) { return isFav('live', it.stream_id); });
  }

  // Categorias restritas: bloqueadas permanentemente (classificação
  // livre), sem PIN e sem desbloqueio.
  function requestAdultUnlock(title, action) {
    S.error = 'Categoria restrita indisponível nesta versão.';
    render();
  }
  function openCategory(cat) {
    function go() {
      S.liveCatId = String(cat.category_id);
      S.liveLimit = 80;
      render();
      loadLiveCategory(cat.category_id).catch(function (e) {
        S.liveError = (e && e.message) || 'Não foi possível carregar esta categoria.';
        if (S.screen === 'live') renderPreservingFocus();
      });
    }
    if (catIsAdult(cat)) {
      requestAdultUnlock('Categoria restrita indisponível nesta versão.', go);
      return;
    }
    go();
  }

  // ---------- Continuar assistindo (posição salva local) ----------
  function progressMap() {
    try { return JSON.parse(storeGet(PROGRESS_KEY) || '{}') || {}; } catch (e) { return {}; }
  }
  function progressKey(kind, id) {
    return ((S.creds && S.creds.username) || S.username || '') + '|' +
      (S.profile ? S.profile.id : 'p1') + '|' + kind + '|' + id;
  }
  function getProgress(kind, id) {
    var v = progressMap()[progressKey(kind, id)];
    return (v && v.pos > 10) ? v : null;
  }
  function saveProgressEntry(entry) {
    if (!entry || !(entry.pos > 10)) return;
    var map = progressMap();
    var k = progressKey(entry.kind, entry.id);
    if (entry.dur > 0 && (entry.pos / entry.dur > 0.95 || entry.dur - entry.pos < 120)) {
      delete map[k]; // terminou: limpa para nao "continuar" no fim
    } else {
      entry.updatedAt = Date.now();
      map[k] = entry;
    }
    // Mantem no maximo 40 itens (mais recentes).
    var keys = Object.keys(map).sort(function (a, b) {
      return (map[b].updatedAt || 0) - (map[a].updatedAt || 0);
    });
    keys.slice(40).forEach(function (kk) { delete map[kk]; });
    storeSet(PROGRESS_KEY, JSON.stringify(map));
  }
  function clearProgress(kind, id) {
    var map = progressMap();
    delete map[progressKey(kind, id)];
    storeSet(PROGRESS_KEY, JSON.stringify(map));
  }
  function continueList() {
    var map = progressMap();
    var prefix = ((S.creds && S.creds.username) || S.username || '') + '|' +
      (S.profile ? S.profile.id : 'p1') + '|';
    return Object.keys(map)
      .filter(function (k) { return k.indexOf(prefix) === 0; })
      .map(function (k) { return map[k]; })
      .sort(function (a, b) { return (b.updatedAt || 0) - (a.updatedAt || 0); })
      .slice(0, 8);
  }
  function fmtPos(sec) {
    sec = Math.max(0, Math.floor(sec || 0));
    var h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), ss = sec % 60;
    var mm = (h && m < 10 ? '0' : '') + m;
    return (h ? h + ':' : '') + mm + ':' + (ss < 10 ? '0' : '') + ss;
  }

  // ---------- Reprodução ----------
  function playLive(item) {
    if (itemIsAdult(item, S.liveCats)) {
      requestAdultUnlock('Categoria restrita indisponível nesta versão.', function () { playLive(item); });
      return;
    }
    S.isTs = false;
    S.selected = item;
    S._focusKey = 'live-' + item.stream_id;
    S.playerReturn = S.screen === 'player' ? S.playerReturn : S.screen;
    S.player = {
      title: item.name,
      streamId: item.stream_id,
      live: true,
      url: window.NTVXtream.liveStreamUrl(S.creds.dns, S.creds.username, S.creds.password, item.stream_id, false)
    };
    setScreen('player');
  }
  function playVod(item, fromStart) {
    if (itemIsAdult(item, S.vodCats)) {
      requestAdultUnlock('Categoria restrita indisponível nesta versão.', function () { playVod(item, fromStart); });
      return;
    }
    if (fromStart) clearProgress('movie', item.stream_id);
    var prog = fromStart ? null : getProgress('movie', item.stream_id);
    S.playerReturn = S.screen === 'player' ? S.playerReturn : S.screen;
    S.player = {
      title: item.name,
      streamId: item.stream_id,
      live: false,
      kind: 'movie',
      resumePos: prog ? prog.pos : 0,
      progressEntry: { kind: 'movie', id: String(item.stream_id), title: item.name,
        cover: item.stream_icon || item.cover || '', ext: item.container_extension || 'mp4' },
      url: window.NTVXtream.vodStreamUrl(S.creds.dns, S.creds.username, S.creds.password, item.stream_id, item.container_extension || 'mp4')
    };
    setScreen('player');
  }
  function playEpisode(ep, fromStart) {
    S.playerReturn = 'episodes';
    var ext = ep.container_extension ||
      (ep.info && ep.info.container_extension) || 'mp4';
    if (fromStart) clearProgress('episode', ep.id);
    var prog = fromStart ? null : getProgress('episode', ep.id);
    var series = S.seriesDetail && S.seriesDetail.series;
    var nextEp = null;
    if (S.seriesDetail) {
      var flat = [];
      S.seriesDetail.episodesBySeason.forEach(function (g) {
        g.list.forEach(function (e) { flat.push(e); });
      });
      for (var i = 0; i < flat.length; i++) {
        if (String(flat[i].id) === String(ep.id) && flat[i + 1]) nextEp = flat[i + 1];
      }
    }
    S.player = {
      title: (series ? series.name + ' — ' : '') + (ep.title || ('Episódio ' + ep.episode_num)),
      streamId: ep.id,
      live: false,
      kind: 'episode',
      resumePos: prog ? prog.pos : 0,
      nextEpisode: nextEp,
      progressEntry: { kind: 'episode', id: String(ep.id),
        title: ep.title || ('Episódio ' + ep.episode_num),
        seriesId: series ? String(series.series_id) : (ep.seriesId || ''),
        seriesName: series ? series.name : (ep.seriesName || ''),
        cover: series ? (series.cover || '') : (ep.cover || ''), ext: ext },
      url: window.NTVXtream.seriesEpisodeUrl(S.creds.dns, S.creds.username, S.creds.password, ep.id, ext)
    };
    setScreen('player');
  }
  // Filme: clique abre a SINOPSE primeiro (canal continua direto).
  // Assistir vem focado; sinopse faltando nao bloqueia o play.
  function openVodDetail(item) {
    if (itemIsAdult(item, S.vodCats)) {
      requestAdultUnlock('Categoria restrita indisponível nesta versão.', function () { openVodDetail(item); });
      return;
    }
    S.vodDetail = { item: item, info: {} };
    S.loadingVodDetail = true;
    S._focusKey = 'vod-assistir';
    setScreen('vod-detail');
    var c = S.creds;
    window.NTVXtream.getVodInfo(c.dns, c.username, c.password, item.stream_id).then(function (detail) {
      var info = (detail && detail.info) || {};
      var md = (detail && detail.movie_data) || {};
      if (md.container_extension && !item.container_extension) {
        item.container_extension = md.container_extension;
      }
      if (S.vodDetail && String(S.vodDetail.item.stream_id) === String(item.stream_id)) {
        S.vodDetail.info = info;
      }
      S.loadingVodDetail = false;
      if (S.screen === 'vod-detail') { S._focusKey = 'vod-assistir'; render(); }
    }).catch(function () {
      S.loadingVodDetail = false;
      if (S.screen === 'vod-detail') { S._focusKey = 'vod-assistir'; render(); }
    });
  }
  function openSeriesDetail(series) {
    if (itemIsAdult(series, S.seriesCats)) {
      requestAdultUnlock('Categoria restrita indisponível nesta versão.', function () { openSeriesDetail(series); });
      return;
    }
    S.epLimit = 100;
    S.seriesDetail = { series: series, info: { info: {} }, episodesBySeason: [] };
    S.loadingSeries = true;
    setScreen('episodes');
    var c = S.creds;
    window.NTVXtream.getSeriesInfo(c.dns, c.username, c.password, series.series_id).then(function (detail) {
      var info = (detail && detail.info) || {};
      var episodes = (detail && detail.episodes) || {};
      var bySeason = [];
      var seasons = Object.keys(episodes).sort(function (a, b) { return Number(a) - Number(b); });
      seasons.forEach(function (sn) {
        var list = (episodes[sn] || []).slice().sort(function (a, b) {
          return Number(a.episode_num) - Number(b.episode_num);
        });
        bySeason.push({ season: sn, list: list });
      });
      S.seriesDetail = { series: series, info: info, episodesBySeason: bySeason };
      S.loadingSeries = false;
      if (S.screen === 'episodes') {
        var firstEp = bySeason.length && bySeason[0].list.length ? bySeason[0].list[0] : null;
        if (seriesContinueEntry(series)) S._focusKey = 'series-continuar';
        else if (firstEp) S._focusKey = 'ep-' + firstEp.id;
        render();
      }
    }).catch(function () {
      S.loadingSeries = false;
      if (S.screen === 'episodes') render();
    });
  }

  // ---------- Seções (menu lateral) ----------
  function enterSection(next) {
    S.error = '';
    S.notice = '';
    if (next === 'sports' || next === 'football' || next === 'other') next = 'live';
    // Foco fica no item do menu da seção aberta (direita entra no conteúdo).
    if (MENU.some(function (m) { return m.id === next; })) S._focusKey = 'menu-' + next;
    if (next === 'home') {
      S.lastSection = 'home';
      setScreen('home');
      loadLive(); loadVod(); loadSeriesList();
      return;
    }
    if (next === 'live') {
      S.lastSection = 'live';
      S.liveCatId = ''; S.liveSearch = ''; S.selected = null;
      S.liveLimit = 80; S.catLimit = 100;
      setScreen('live');
      loadLive().then(function () {
        if (S.liveLoaded && !S.liveAllLoaded && S.screen === 'live') loadLiveAllSequential();
      });
      return;
    }
    if (next === 'vod' || next === 'series') {
      S.lastSection = next;
      S.catLimit = 100;
      if (next === 'vod') S.vodLimit = 60; else S.seriesLimit = 60;
      setScreen(next);
      if (next === 'vod') loadVod(); else loadSeriesList();
      return;
    }
    if (next === 'fav') { S.lastSection = 'fav'; setScreen('fav'); loadLive(); return; }
    if (next === 'settings') { S.lastSection = 'settings'; setScreen('settings'); return; }
    if (next === 'profiles') { setScreen('profiles'); return; }
    if (next === 'change') { changePlaylist(); return; }
    setScreen(next);
  }

  function changePlaylist() {
    storeDel(CREDS_KEY);
    storeDel(ACTIVATION_KEY);
    S.creds = null; S.userInfo = null; S.brand = null; S._pendingBrand = null;
    S.liveItems = []; S.liveCats = []; S.liveLoaded = false;
    S.liveAllLoaded = false; S.liveByCat = {}; S.liveError = ''; S.liveCatId = '';
    S.vodItems = []; S.vodCats = []; S.vodLoaded = false;
    S.vodAllLoaded = false; S.vodByCat = {}; S.vodError = ''; S.vodCatId = '';
    S.seriesItems = []; S.seriesCats = []; S.seriesLoaded = false;
    S.seriesAllLoaded = false; S.seriesByCat = {}; S.seriesError = ''; S.seriesCatId = '';
    S.selected = null; S.password = '';
    S.profile = null; S.profiles = []; S.favs = [];
    resolveTheme();
    setScreen('login');
  }

  function logout() { changePlaylist(); }

  // ---------- Renderização ----------
  var appEl = document.getElementById('app');
  var modalRoot = document.getElementById('modal-root');

  function render() {
    Player.stopIfLeaving();
    try { document.body.classList.toggle('player-on', S.screen === 'player'); } catch (e) {}
    var html = '';
    if (S.screen === 'boot') html = renderBoot();
    else if (S.screen === 'login') html = renderLogin();
    else if (S.screen === 'profiles') html = renderProfiles();
    else if (S.screen === 'home') html = renderHome();
    else if (S.screen === 'settings') html = renderSettings();
    else if (S.screen === 'live') html = renderLive();
    else if (S.screen === 'vod') html = renderVod();
    else if (S.screen === 'vod-detail') html = renderVodDetail();
    else if (S.screen === 'series') html = renderSeries();
    else if (S.screen === 'episodes') html = renderEpisodes();
    else if (S.screen === 'fav') html = renderFav();
    else if (S.screen === 'player') html = renderPlayer();
    else html = '<div class="screen"><div class="center"><p class="empty">Tela não encontrada.</p></div></div>';
    appEl.innerHTML = html;
    renderModals();
    // Foco inicial: elemento marcado, senão o primeiro focável.
    // Ações de lista podem pedir para voltar o foco ao mesmo item.
    var auto = document.querySelector('[data-autofocus]');
    if (S._focusKey) {
      var t = document.querySelector('[data-fkey="' + S._focusKey + '"]');
      if (t) { Focus.set(t); S._focusKey = null; }
      else if (auto) Focus.set(auto);
      else Focus.first();
    }
    else if (auto) Focus.set(auto);
    else Focus.first();
    if (S.screen === 'player') { Player.setup(); showPlayerBar(); }
    // Valores dos campos de busca/login sobrevivem ao render.
    syncInputs();
  }

  function syncInputs() {
    var u = document.getElementById('login-user');
    if (u && u.value !== S.username) u.value = S.username;
    var p = document.getElementById('login-pass');
    if (p && p.value !== S.password) p.value = S.password;
    var pn = document.getElementById('profile-name');
    if (pn && pn.value !== S.newProfileName) pn.value = S.newProfileName;
    var s = document.getElementById('search-input');
    if (s) {
      var v = S.screen === 'live' ? S.liveSearch : S.screen === 'vod' ? S.vodSearch : S.seriesSearch;
      if (s.value !== v) s.value = v;
    }
  }

  function renderBoot() {
    return '<div class="screen"><div class="login-wrap">' +
      '<div class="login-brand">NORTE <span class="fut">PLAY</span></div>' +
      '<div class="boot-text">CARREGANDO...</div>' +
      '</div></div>';
  }

  function renderLogin() {
    var err = S.error ? '<p class="error">' + esc(S.error) + '</p>' : '';
    var busy = S.busy ? '<p class="empty">Entrando...</p>' : '';
    return '<div class="screen"><div class="login-wrap">' +
      '<div class="login-card">' +
      logoHtml('login-logo') +
      '<div class="login-brand">NORTE <span class="fut">PLAY</span></div>' +
      '<div class="login-sub">Canais • Filmes • Séries</div>' +
      '<div class="field"><label>Usuário</label>' +
      '<input id="login-user" data-f data-fkey="login-user" type="text" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="Seu usuário" data-login-field="user"></div>' +
      '<div class="field"><label>Senha</label>' +
      '<input id="login-pass" data-f data-fkey="login-pass" type="password" autocomplete="current-password" autocapitalize="none" autocorrect="off" placeholder="Sua senha" data-login-field="pass"></div>' +
      err + busy +
      '<button class="btn" data-f data-fkey="login-submit" data-act="login-submit" style="width:100%">ENTRAR</button>' +
      '<p class="login-hint">Use o usuário e a senha fornecidos pelo seu provedor.<br>Não tem lista de reprodução? Contate seu revendedor.</p>' +
      '<p class="login-hint">Norte Play — © 2026 Norte Coders<br>Versão ' + APP_VERSION + ' (v7)</p>' +
      '</div></div></div>';
  }

  // ---------- Casca com menu lateral (estilo streaming) ----------
  var MENU = [
    { id: 'home', icon: '⌂', label: 'Início' },
    { id: 'live', icon: '▶', label: 'Canais' },
    { id: 'vod', icon: '🎬', label: 'Filmes' },
    { id: 'series', icon: '▤', label: 'Séries' },
    { id: 'fav', icon: '★', label: 'Favoritos' },
    { id: 'settings', icon: '⚙', label: 'Configuração' }
  ];
  function profileAvatarHtml(prof, cls) {
    var idx = 0;
    S.profiles.forEach(function (pr, i) { if (pr.id === prof.id) idx = i; });
    var color = PROFILE_COLORS[idx % PROFILE_COLORS.length];
    return '<span class="' + cls + '" style="background:' + color + '">' +
      esc((prof.name || '?').slice(0, 1).toUpperCase()) + '</span>';
  }
  function menuHtml(active) {
    var h = '<aside class="side-menu">' +
      '<div class="menu-brand">' + logoHtml('menu-logo') +
      '<div class="menu-brand-name">NORTE <span>PLAY</span></div></div>' +
      '<nav class="menu-nav">';
    MENU.forEach(function (m) {
      h += '<div class="menu-item' + (active === m.id ? ' active' : '') +
        '" data-f data-zone="menu" data-fkey="menu-' + m.id + '" data-act="nav-' + m.id + '">' +
        '<span class="menu-ic">' + m.icon + '</span><span>' + m.label + '</span></div>';
    });
    h += '</nav><div class="menu-foot">';
    if (S.profile) {
      h += '<div class="menu-profile" data-f data-zone="menu" data-fkey="menu-profile" data-act="nav-profiles">' +
        profileAvatarHtml(S.profile, 'menu-avatar') +
        '<span class="menu-profile-name">' + esc(S.profile.name) + '</span></div>';
    }
    h += '<div class="menu-copy">© 2026 Norte Coders</div></div></aside>';
    return h;
  }
  // topHtml: faixa fixa (categorias); contentHtml: área rolável focável.
  function shellHtml(active, title, searchKind, topHtml, contentHtml) {
    var h = '<div class="screen shell-screen">' + menuHtml(active) +
      '<main class="shell-main"><div class="shell-head"><h1>' + esc(title) + '</h1>' +
      '<span class="spacer"></span>' +
      (searchKind ? searchInputHtml(searchKind) : '') +
      (validityText() ? '<span class="shell-validity">' + esc(validityText()) + '</span>' : '') +
      '</div>';
    if (S.error) h += '<p class="error shell-msg">' + esc(S.error) + '</p>';
    if (S.notice) h += '<div class="notice shell-msg">' + esc(S.notice) + '</div>';
    if (topHtml) h += topHtml;
    h += '<div class="shell-content" id="items-col">' + contentHtml + '</div>' +
      '</main></div>';
    return h;
  }

  // ---------- Tela de perfis ----------
  function renderProfiles() {
    var last = lastProfileId();
    var h = '<div class="screen profiles-screen">' +
      '<div class="profiles-brand">' + logoHtml('profiles-logo') +
      '<div class="login-brand">NORTE <span class="fut">PLAY</span></div></div>' +
      '<h1 class="profiles-title">Quem está assistindo?</h1>' +
      '<p class="profiles-sub">Conta: ' + esc((S.creds && S.creds.username) || S.username) +
      (validityText() ? ' • ' + esc(validityText()) : '') + '</p>';
    if (S.error) h += '<p class="error">' + esc(S.error) + '</p>';
    h += '<div class="profiles-row">';
    S.profiles.forEach(function (prof) {
      h += '<div class="profile-card" data-f data-zone="items" data-fkey="profile-' + esc(prof.id) +
        '" data-act="profile-pick" data-id="' + esc(prof.id) + '"' +
        (String(prof.id) === String(last) ? ' data-autofocus' : '') + '>' +
        profileAvatarHtml(prof, 'profile-avatar') +
        '<div class="profile-name">' + esc(prof.name) + '</div></div>';
    });
    h += '</div>';
    if (S.profiles.length < 5) {
      h += '<div class="profile-add">' +
        '<input id="profile-name" data-f data-zone="items" data-fkey="profile-name" type="text" ' +
        'placeholder="Nome do novo perfil" autocomplete="off">' +
        '<button class="btn ghost" data-f data-zone="items" data-fkey="profile-add" data-act="profile-add">+ Adicionar perfil</button>' +
        '</div>';
    }
    h += '<div class="profiles-actions">' +
      '<button class="btn ghost" data-f data-zone="items" data-fkey="profile-change" data-act="home-change">Trocar conta</button>' +
      '</div>' +
      '<p class="login-hint">Perfis ficam salvos neste aparelho (favoritos e continuar assistindo são de cada perfil).<br>Norte Play — © 2026 Norte Coders</p>' +
      '</div>';
    return h;
  }

  // ---------- Cartões (capas/canais/categorias) ----------
  function posterCardHtml(kind, it, fkeyPrefix) {
    var isSeries = kind === 'series';
    var id = isSeries ? it.series_id : it.stream_id;
    var cover = isSeries ? (it.cover || it.stream_icon) : (it.stream_icon || it.cover);
    var fav = isFav(isSeries ? 'series' : 'movie', id);
    return '<div class="poster-card" data-f data-zone="items" data-fkey="' + fkeyPrefix + id +
      '" data-act="' + (isSeries ? 'series-item' : 'vod-item') + '" data-id="' + id + '">' +
      (cover ? '<img loading="lazy" decoding="async" src="' + esc(cover) + '" alt="" onerror="this.style.display=\'none\'">'
             : '<div class="poster-fallback">' + (isSeries ? '▤' : '🎬') + '</div>') +
      (fav ? '<span class="fav-badge">★</span>' : '') +
      '<div class="poster-name">' + esc(it.name) + '</div>' +
      '<div class="poster-meta">' + esc(it.rating ? '★ ' + it.rating : '') +
      (it.year ? ' • ' + esc(it.year) : '') + '</div></div>';
  }
  function channelCardHtml(it, fkeyPrefix) {
    var fav = isFav('live', it.stream_id);
    return '<div class="channel-card" data-f data-zone="items" data-fkey="' + fkeyPrefix + it.stream_id +
      '" data-act="live-item" data-id="' + it.stream_id + '">' +
      '<div class="channel-logo">' +
      (it.stream_icon ? '<img loading="lazy" decoding="async" src="' + esc(it.stream_icon) + '" alt="" onerror="this.style.display=\'none\'">'
                      : '<span class="channel-fallback">' + esc((it.name || '▶').slice(0, 1).toUpperCase()) + '</span>') +
      '</div>' + (fav ? '<span class="fav-badge">★</span>' : '') +
      '<div class="channel-name">' + esc(it.name) + '</div></div>';
  }
  function categoryCardHtml(act, cat) {
    return '<div class="category-card" data-f data-zone="items" data-fkey="' + act + '-' + esc(cat.category_id) +
      '" data-act="' + act + '" data-id="' + esc(cat.category_id) + '">' +
      '<div class="category-name">' + esc(cat.category_name) + '</div>' +
      '<div class="category-sub">Ver tudo ›</div></div>';
  }
  function rowHtml(title, cardsHtml) {
    if (!cardsHtml) return '';
    return '<section class="home-row"><h2 class="row-title">' + esc(title) + '</h2>' +
      '<div class="row-scroll">' + cardsHtml + '</div></section>';
  }
  function cleanItems(items, cats) {
    var adultIds = adultCategoryIdSet(cats);
    return (items || []).filter(function (it) { return !itemIsAdultFast(it, adultIds); });
  }
  function cleanCats(cats) {
    return (cats || []).filter(function (cat) { return !catIsAdult(cat); });
  }

  // ---------- Início (grade estilo streaming) ----------
  function renderHome() {
    var movies = cleanItems(S.vodItems, S.vodCats);
    var series = cleanItems(S.seriesItems, S.seriesCats);
    var channels = cleanItems(S.liveItems, S.liveCats);
    var content = '';

    // Destaque: primeiro filme/série com capa, senão canal ao vivo.
    var hero = null, heroKind = '';
    if (movies.length) { hero = movies[0]; heroKind = 'movie'; }
    else if (series.length) { hero = series[0]; heroKind = 'series'; }
    else if (channels.length) { hero = channels[0]; heroKind = 'live'; }
    if (hero) {
      var heroImg = hero.backdrop || hero.cover || hero.stream_icon || '';
      var heroId = heroKind === 'series' ? hero.series_id : hero.stream_id;
      content += '<div class="hero" data-f data-zone="items" data-fkey="hero" data-autofocus ' +
        'data-act="hero-item" data-kind="' + heroKind + '" data-id="' + heroId + '">' +
        (heroImg ? '<img class="hero-img" src="' + esc(heroImg) + '" alt="" onerror="this.style.display=\'none\'">' : '') +
        '<div class="hero-shade"></div><div class="hero-info">' +
        '<div class="hero-badge">' + (heroKind === 'live' ? '● AO VIVO' : 'DESTAQUE') + '</div>' +
        '<div class="hero-title">' + esc(hero.name) + '</div>' +
        '<div class="hero-meta">' + esc(detailMetaLine(hero, {})) + '</div>' +
        '<div class="hero-cta">▶ ' + (heroKind === 'live' ? 'Assistir agora' : 'Ver detalhes') + '</div>' +
        '</div></div>';
    } else {
      content += '<div class="hero hero-empty" data-f data-zone="items" data-fkey="hero" data-autofocus data-act="nav-live">' +
        '<div class="hero-info"><div class="hero-badge">NORTE PLAY</div>' +
        '<div class="hero-title">Carregando seu conteúdo...</div>' +
        '<div class="hero-meta">Canais, filmes e séries do seu provedor</div></div></div>';
    }

    var cont = continueList();
    if (cont.length) {
      content += rowHtml('Continuar assistindo', cont.map(function (e) {
        var pct = e.dur > 0 ? Math.min(100, Math.round(e.pos / e.dur * 100)) : 0;
        return '<div class="continue-card" data-f data-zone="items" data-fkey="cont-' + e.kind + '-' + e.id +
          '" data-act="continue-item" data-id="' + e.kind + ':' + e.id + '">' +
          (e.cover ? '<img loading="lazy" decoding="async" src="' + esc(e.cover) + '" alt="" onerror="this.style.display=\'none\'">' : '') +
          '<div class="continue-name">' + esc(e.seriesName ? e.seriesName + ' — ' + e.title : e.title) + '</div>' +
          '<div class="continue-sub">▶ Continuar de ' + fmtPos(e.pos) + (pct ? ' • ' + pct + '%' : '') + '</div>' +
          '<div class="continue-bar"><span style="width:' + pct + '%"></span></div></div>';
      }).join(''));
    }
    if (S.favs.length) {
      content += rowHtml('Meus favoritos', S.favs.slice(0, 12).map(function (f) {
        return favCardHtml(f, false, 'home-fav-');
      }).join(''));
    }
    content += rowHtml('Filmes em destaque',
      movies.slice(0, 12).map(function (it) { return posterCardHtml('movie', it, 'home-vod-'); }).join(''));
    content += rowHtml('Séries em destaque',
      series.slice(0, 12).map(function (it) { return posterCardHtml('series', it, 'home-series-'); }).join(''));
    content += rowHtml('Canais ao vivo',
      channels.slice(0, 12).map(function (it) { return channelCardHtml(it, 'home-live-'); }).join(''));
    content += rowHtml('Categorias de filmes',
      cleanCats(S.vodCats).slice(0, 10).map(function (cat) { return categoryCardHtml('home-vod-cat', cat); }).join(''));
    content += rowHtml('Categorias de canais',
      cleanCats(S.liveCats).slice(0, 10).map(function (cat) { return categoryCardHtml('home-live-cat', cat); }).join(''));
    if (!movies.length && !series.length && !channels.length) {
      content += '<p class="empty">Buscando canais, filmes e séries da sua conta...</p>';
    }
    content += '<div class="home-footer"><span>Norte Play — © 2026 Norte Coders • Versão ' + APP_VERSION + '</span>' +
      '<span>Botão vermelho: favoritar</span></div>';
    var title = S.profile ? 'Olá, ' + S.profile.name : 'Início';
    return shellHtml('home', title, null, '', content);
  }

  function favCardHtml(f, removable, fkeyPrefix) {
    var act = f.kind === 'live' ? 'fav-item' : f.kind === 'movie' ? 'fav-movie' : 'fav-series';
    var name = f.name || '';
    if (!name && f.kind === 'live') {
      var ch = findItem(S.liveItems, f.id);
      name = ch ? ch.name : 'Canal ' + f.id;
      if (ch && !f.cover) f = { kind: f.kind, id: f.id, name: name, cover: ch.stream_icon || '', ext: f.ext };
    }
    var inner;
    if (f.kind === 'live') {
      inner = '<div class="channel-logo">' +
        (f.cover ? '<img loading="lazy" decoding="async" src="' + esc(f.cover) + '" alt="" onerror="this.style.display=\'none\'">'
                 : '<span class="channel-fallback">' + esc((name || '▶').slice(0, 1).toUpperCase()) + '</span>') +
        '</div><div class="channel-name">' + esc(name) + '</div>';
    } else {
      inner = (f.cover ? '<img loading="lazy" decoding="async" src="' + esc(f.cover) + '" alt="" onerror="this.style.display=\'none\'">'
                       : '<div class="poster-fallback">' + (f.kind === 'series' ? '▤' : '🎬') + '</div>') +
        '<div class="poster-name">' + esc(name) + '</div>';
    }
    var cls = f.kind === 'live' ? 'channel-card' : 'poster-card';
    return '<div class="fav-wrap"><div class="' + cls + '" data-f data-zone="items" data-fkey="' +
      fkeyPrefix + f.kind + '-' + f.id + '" data-act="' + act + '" data-id="' + f.id + '">' + inner + '</div>' +
      (removable ? '<div class="fav-remove" data-f data-zone="items" data-fkey="fav-remove-' + f.kind + '-' + f.id +
        '" data-act="fav-remove" data-id="' + f.kind + ':' + f.id + '" title="Remover dos favoritos">✕</div>' : '') +
      '</div>';
  }

  // ---------- Configuração ----------
  function renderSettings() {
    var login = (S.userInfo && S.userInfo.username) || (S.creds && S.creds.username) || S.username || '';
    function infoRow(label, value) {
      return '<div class="settings-info"><span>' + esc(label) + '</span><strong>' + esc(value || '—') + '</strong></div>';
    }
    function actRow(act, icon, label, sub, autofocus) {
      return '<div class="settings-row" data-f data-zone="items" data-fkey="' + act + '" data-act="' + act + '"' +
        (autofocus ? ' data-autofocus' : '') + '><span class="settings-ic">' + icon + '</span>' +
        '<span class="settings-text"><span class="settings-label">' + esc(label) + '</span>' +
        '<span class="settings-sub">' + esc(sub) + '</span></span><span class="row-arrow">›</span></div>';
    }
    var content = '<div class="settings-box">' +
      infoRow('Conta', login) +
      infoRow('Vencimento', S.userInfo && S.userInfo.exp_date ? fmtDate(S.userInfo.exp_date) : '') +
      infoRow('Perfil', S.profile ? S.profile.name : '') +
      infoRow('Versão do app', APP_VERSION) +
      '</div><div class="settings-box">' +
      actRow('nav-profiles', '👤', 'Trocar perfil', 'Voltar para "Quem está assistindo?"', true) +
      actRow('home-refresh', '↻', 'Atualizar conteúdo', 'Recarregar canais, filmes e séries') +
      actRow('home-change', '⇄', 'Trocar conta', 'Entrar com outro usuário e senha') +
      actRow('home-logout', '⏻', 'Sair', 'Sair desta conta neste aparelho') +
      '</div>' +
      '<p class="empty">Norte Play — © 2026 Norte Coders<br>Reprodutor de mídia independente: o app não fornece canais nem conteúdo.</p>';
    return shellHtml('settings', 'Configuração', null, '', content);
  }

  function thumbHtml(uri, label) {
    if (uri) {
      return '<img class="thumb" loading="lazy" decoding="async" src="' + esc(uri) + '" alt="" onerror="this.style.display=\'none\'">';
    }
    return '<span class="thumb thumb-fallback">' + esc((label || '▶').slice(0, 1).toUpperCase()) + '</span>';
  }

  function liveTitle() { return 'Canais'; }

  // ---------- Telas de lista ----------
  function searchInputHtml(kind) {
    return '<span class="search-box"><input id="search-input" data-f data-zone="header" data-fkey="search" type="text" ' +
      'placeholder="Buscar..." data-search="' + kind + '" autocomplete="off"></span>';
  }

  function headerBarHtml(title, showSearch, searchKind) {
    return '<div class="header-bar">' +
      '<button class="btn ghost" data-f data-zone="header" data-fkey="back" data-act="go-home">‹ Voltar</button>' +
      '<h1>' + esc(title) + '</h1><span class="spacer"></span>' +
      (showSearch ? searchInputHtml(searchKind) : '') +
      '</div>';
  }

  // Listas paginadas (v1.1.2): nunca renderizar milhares de itens de
  // uma vez — isso travava a TV (DOM + pôsteres + foco do controle).
  // Mostra uma página e o botão "Mostrar mais".
  function moreButtonHtml(act, shown, total) {
    if (shown >= total) return '';
    return '<button class="btn ghost" data-f data-zone="items" data-fkey="' + act + '" data-act="' + act +
      '" style="margin:16px 0;width:100%">Mostrar mais (' + shown + ' de ' + total + ')</button>';
  }
  function errorRetryHtml(msg, act) {
    return '<p class="error">' + esc(msg) + '</p>' +
      '<button class="btn" data-f data-fkey="' + act + '" data-act="' + act + '">Tentar de novo</button>';
  }
  function catsHtml(cats, act, selectedId) {
    var h = '<div class="chips-row"><div class="chip' + (selectedId === '' ? ' active' : '') +
      '" data-f data-zone="cats" data-fkey="cat-all" data-act="' + act + '" data-id="">Todas</div>';
    cats.slice(0, S.catLimit).forEach(function (cat) {
      h += '<div class="chip' + (String(selectedId) === String(cat.category_id) ? ' active' : '') +
        '" data-f data-zone="cats" data-fkey="cat-' + esc(cat.category_id) + '" data-act="' + act +
        '" data-id="' + esc(cat.category_id) + '">' + esc(cat.category_name) + '</div>';
    });
    if (cats.length > S.catLimit) {
      h += '<div class="chip" data-f data-zone="cats" data-fkey="more-cats" data-act="more-cats">Mais categorias (' +
        S.catLimit + ' de ' + cats.length + ')</div>';
    }
    return h + '</div>';
  }

  function renderLive() {
    var cats = visibleLiveCats();
    var items = visibleLiveItems();
    return shellHtml('live', 'Canais', 'live',
      liveCatsHtml(cats, items.length), liveItemsHtml(items));
  }

  function liveCatsHtml(cats, visibleCount) {
    var counts = {};
    var adultIds = adultCategoryIdSet(S.liveCats);
    S.liveItems.forEach(function (it) {
      if (itemIsAdultFast(it, adultIds)) return;
      itemCategoryIds(it).forEach(function (id) { counts[id] = (counts[id] || 0) + 1; });
    });
    var h = '<div class="chips-row"><div class="chip' + (S.liveCatId === '' ? ' active' : '') +
      '" data-f data-zone="cats" data-fkey="cat-all" data-act="live-cat" data-id="">Todas <span class="count">' +
      visibleCount + '</span></div>';
    cats.slice(0, S.catLimit).forEach(function (cat) {
      var n = counts[String(cat.category_id)];
      h += '<div class="chip' + (String(S.liveCatId) === String(cat.category_id) ? ' active' : '') +
        '" data-f data-zone="cats" data-fkey="cat-' + esc(cat.category_id) + '" data-act="live-cat" data-id="' +
        esc(cat.category_id) + '">' + esc(cat.category_name) +
        (n !== undefined ? ' <span class="count">' + n + '</span>' : '') + '</div>';
    });
    if (cats.length > S.catLimit) {
      h += '<div class="chip" data-f data-zone="cats" data-fkey="more-cats" data-act="more-cats">Mais categorias (' +
        S.catLimit + ' de ' + cats.length + ')</div>';
    }
    return h + '</div>';
  }

  function liveItemsHtml(items) {
    if (S.liveLoading && !items.length) return '<p class="empty">Carregando canais...</p>';
    if (S.liveError && !items.length) return errorRetryHtml(S.liveError, 'retry-live');
    if (!S.liveLoaded) return '<p class="empty">Carregando canais...</p>';
    if (!items.length) return '<p class="empty">Nenhum canal encontrado.</p>';
    var shown = items.slice(0, S.liveLimit);
    var h = '';
    shown.forEach(function (it) {
      var sel = S.selected && String(S.selected.stream_id) === String(it.stream_id);
      var fav = isFav('live', it.stream_id);
      h += '<div class="row-item' + (sel ? ' selected' : '') + '" data-f data-zone="items" data-fkey="live-' + it.stream_id +
        '" data-act="live-item" data-id="' + it.stream_id + '">' +
        thumbHtml(it.stream_icon, it.name) +
        '<div class="row-text"><div class="row-name">' + esc(it.name) + '</div>' +
        '<div class="row-sub">' + esc(it.category_name || '') + '</div></div>' +
        '<span class="star-btn' + (fav ? ' on' : '') + '" data-act="live-fav" data-id="' + it.stream_id + '">★</span>' +
        '<span class="row-arrow">›</span></div>';
    });
    return h + moreButtonHtml('more-live', shown.length, items.length) +
      '<p class="empty">Enter assiste • botão vermelho (ou ★) favorita o canal</p>';
  }

  function renderVod() {
    var cats = cleanCats(S.vodCats);
    var items = visibleVodItems();
    return shellHtml('vod', 'Filmes', 'vod',
      catsHtml(cats, 'vod-cat', S.vodCatId), vodGridHtml(items));
  }

  function vodGridHtml(items) {
    if (S.vodLoading) return '<p class="empty">Carregando filmes...</p>';
    if (S.vodError && !items.length) return errorRetryHtml(S.vodError, 'retry-vod');
    if (!S.vodLoaded) return '<p class="empty">Carregando filmes...</p>';
    if (!items.length) return '<p class="empty">Nenhum filme encontrado nesta categoria.</p>';
    var shown = items.slice(0, S.vodLimit);
    var h = '<div class="grid">';
    shown.forEach(function (it) { h += posterCardHtml('movie', it, 'vod-'); });
    h += '</div>' + moreButtonHtml('more-vod', shown.length, items.length);
    if (!S.vodAllLoaded && S.vodCatId) {
      h += '<p class="empty">Mostrando a categoria aberta. Escolha outra categoria ou "Todas" para carregar tudo.</p>';
    }
    return h;
  }

  function renderSeries() {
    var cats = cleanCats(S.seriesCats);
    var items = visibleSeriesItems();
    return shellHtml('series', 'Séries', 'series',
      catsHtml(cats, 'series-cat', S.seriesCatId), seriesGridHtml(items));
  }

  function seriesGridHtml(items) {
    if (S.seriesLoading) return '<p class="empty">Carregando séries...</p>';
    if (S.seriesError && !items.length) return errorRetryHtml(S.seriesError, 'retry-series');
    if (!S.seriesLoaded) return '<p class="empty">Carregando séries...</p>';
    if (!items.length) return '<p class="empty">Nenhuma série encontrada nesta categoria.</p>';
    var shown = items.slice(0, S.seriesLimit);
    var h = '<div class="grid">';
    shown.forEach(function (it) { h += posterCardHtml('series', it, 'series-'); });
    h += '</div>' + moreButtonHtml('more-series', shown.length, items.length);
    if (!S.seriesAllLoaded && S.seriesCatId) {
      h += '<p class="empty">Mostrando a categoria aberta. Escolha outra categoria ou "Todas" para carregar tudo.</p>';
    }
    return h;
  }

  function detailMetaLine(item, info) {
    var parts = [];
    var year = item.year || String(info.releasedate || info.releaseDate || item.releaseDate || '').slice(0, 4);
    var rating = info.rating || item.rating;
    var duration = info.duration || item.duration;
    var genre = info.genre || item.genre;
    if (year) parts.push(year);
    if (rating) parts.push('★ ' + rating);
    if (duration) parts.push(duration);
    if (genre) parts.push(genre);
    return parts.join(' • ');
  }
  function renderVodDetail() {
    var d = S.vodDetail;
    var h = '<div class="screen detail-screen">' + headerBarHtml('Filmes', false);
    if (!d) { h += '<p class="empty">Filme não encontrado.</p></div>'; return h; }
    var it = d.item;
    var info = d.info || {};
    var poster = info.movie_image || it.stream_icon || it.cover || '';
    var backdrop = (Array.isArray(info.backdrop_path) && info.backdrop_path[0]) || it.backdrop || '';
    var plot = info.plot || info.description || it.plot || '';
    h += '<div class="ep-layout"><div class="ep-left">' +
      (poster ? '<img loading="lazy" decoding="async" src="' + esc(poster) + '" alt="" onerror="this.style.display=\'none\'">' : '<div class="poster-fallback">🎬</div>') +
      '</div><div class="ep-right detail-info">' +
      (backdrop ? '<img class="detail-backdrop" loading="lazy" decoding="async" src="' + esc(backdrop) + '" alt="" onerror="this.style.display=\'none\'">' : '') +
      '<h2>' + esc(it.name) + '</h2>' +
      '<p class="meta">' + esc(detailMetaLine(it, info)) + '</p>' +
      (S.loadingVodDetail && !plot ? '<p class="plot">Carregando sinopse...</p>'
        : '<p class="plot">' + esc(plot || 'Sinopse não disponível para este filme.') + '</p>') +
      ((info.director || it.director) ? '<p class="meta">Direção: ' + esc(info.director || it.director) + '</p>' : '') +
      ((info.cast || it.cast) ? '<p class="meta">Elenco: ' + esc(info.cast || it.cast) + '</p>' : '') +
      '<div class="detail-actions">' +
      '<button class="btn" data-f data-autofocus data-fkey="vod-assistir" data-act="vod-play" data-id="' + it.stream_id + '">' +
      (getProgress('movie', it.stream_id)
        ? '▶ CONTINUAR de ' + fmtPos(getProgress('movie', it.stream_id).pos)
        : '▶ ASSISTIR') + '</button>' +
      (getProgress('movie', it.stream_id)
        ? '<button class="btn ghost" data-f data-fkey="vod-inicio" data-act="vod-play-start" data-id="' + it.stream_id + '">Assistir do início</button>'
        : '') +
      '<button class="btn ghost" data-f data-fkey="vod-fav" data-act="vod-fav" data-id="' + it.stream_id + '">' +
      (isFav('movie', it.stream_id) ? '★ Nos favoritos' : '☆ Favoritar') + '</button>' +
      '</div>' +
      '<p class="meta" style="margin-top:16px">Voltar retorna para a lista de filmes.</p>' +
      '</div></div></div>';
    return h;
  }

  function seriesContinueEntry(series) {
    var list = continueList().filter(function (e) {
      return e.kind === 'episode' && String(e.seriesId) === String(series.series_id);
    });
    return list.length ? list[0] : null;
  }
  function seriesContinueHtml(series) {
    var e = seriesContinueEntry(series);
    if (!e) return '';
    return '<div class="detail-actions"><button class="btn" data-f data-fkey="series-continuar" ' +
      'data-act="ep-continue" data-id="' + esc(e.id) + '">▶ CONTINUAR ' +
      esc(e.title || '') + ' de ' + fmtPos(e.pos) + '</button></div>';
  }
  function renderEpisodes() {
    var d = S.seriesDetail;
    var h = '<div class="screen detail-screen">' + headerBarHtml('Séries', false);
    if (!d) { h += '<p class="empty">Série não encontrada.</p></div>'; return h; }
    var s = d.series;
    var info = (d.info && d.info.info) || d.info || {};
    var sPlot = info.plot || info.description || s.plot || '';
    h += '<div class="ep-layout"><div class="ep-left">' +
      (s.cover ? '<img loading="lazy" decoding="async" src="' + esc(s.cover) + '" alt="" onerror="this.style.display=\'none\'">' : '') +
      '<h2>' + esc(s.name) + '</h2>' +
      '<p class="meta">' + esc(detailMetaLine(s, info)) + '</p>' +
      (S.loadingSeries && !sPlot ? '<p class="plot">Carregando sinopse...</p>'
        : '<p class="plot">' + esc(sPlot || 'Sinopse não disponível para esta série.') + '</p>') +
      ((info.director || s.director) ? '<p class="meta">Direção: ' + esc(info.director || s.director) + '</p>' : '') +
      ((info.cast || s.cast) ? '<p class="meta">Elenco: ' + esc(info.cast || s.cast) + '</p>' : '') +
      seriesContinueHtml(s) +
      '<div class="detail-actions"><button class="btn ghost" data-f data-fkey="series-fav" data-act="series-fav" data-id="' + s.series_id + '">' +
      (isFav('series', s.series_id) ? '★ Nos favoritos' : '☆ Favoritar') + '</button></div>' +
      '</div><div class="ep-right" id="ep-list">';
    if (S.loadingSeries) h += '<p class="empty">Carregando episódios...</p>';
    else if (!d.episodesBySeason.length) h += '<p class="empty">Nenhum episódio encontrado.</p>';
    else {
      var epShown = 0;
      var epTotal = 0;
      d.episodesBySeason.forEach(function (grp) { epTotal += grp.list.length; });
      d.episodesBySeason.forEach(function (grp) {
        if (epShown >= S.epLimit) return;
        h += '<div class="season-title">Temporada ' + esc(grp.season) + '</div>';
        grp.list.forEach(function (ep) {
          if (epShown >= S.epLimit) return;
          epShown++;
          h += '<div class="ep-row" data-f data-zone="items" data-fkey="ep-' + ep.id + '" data-act="ep-item" data-id="' + ep.id + '">' +
            '<span class="ep-play">▶</span><div class="row-text"><div class="row-name">' +
            esc(ep.title || ('Episódio ' + ep.episode_num)) + '</div>' +
            '<div class="row-sub">Episódio ' + esc(ep.episode_num) + '</div></div></div>';
        });
      });
      h += moreButtonHtml('more-episodes', epShown, epTotal);
    }
    h += '</div></div></div>';
    return h;
  }

  function renderFav() {
    var content;
    if (!S.favs.length) {
      content = '<div class="center"><div style="font-size:72px;color:var(--gold)">★</div>' +
        '<p class="empty">Você ainda não tem favoritos neste perfil.</p>' +
        '<p class="empty">Em Canais, Filmes ou Séries, aperte o botão vermelho do controle<br>no item focado para favoritar.</p></div>';
    } else {
      content = '';
      [['live', 'Canais favoritos'], ['movie', 'Filmes favoritos'], ['series', 'Séries favoritas']]
        .forEach(function (pair) {
          var list = S.favs.filter(function (f) { return f.kind === pair[0]; });
          if (!list.length) return;
          content += '<section class="home-row"><h2 class="row-title">' + pair[1] + '</h2>' +
            '<div class="fav-grid">' + list.map(function (f) {
              return favCardHtml(f, true, 'fav-');
            }).join('') + '</div></section>';
        });
      content += '<p class="empty">✕ remove dos favoritos</p>';
    }
    return shellHtml('fav', 'Favoritos', null, '', content);
  }

  // ---------- Player ----------
  // v1.1.3 (tela azul na Samsung): a causa era que o index.html NÃO
  // carregava a Samsung WebAPI ($WEBAPIS/webapis/webapis.js), então
  // window.webapis.avplay não existia na TV e o player nativo nunca
  // era usado; sobrava o <video> HTML5 com HLS, que na TV ficava
  // parado numa tela azul/vazia, sem erro e sem tentar outro formato
  // (o "Tentar TS" manual também caía no mesmo <video>, que não toca
  // MPEG-TS puro). Agora:
  //  - AVPlay é o caminho principal (TS direto, sem CORS), com o
  //    <object type="application/avplayer"> que a Samsung exige;
  //  - cadeia AUTOMÁTICA de tentativas com timeout por tentativa:
  //    AVPlay .ts -> AVPlay .m3u8 -> HTML5 HLS -> hls.js -> HTML5 .ts;
  //  - sucesso só com imagem tocando (buffering completo no AVPlay;
  //    playing + largura/currentTime no HTML5) — tela azul sem
  //    progresso estoura o timeout e cai para a próxima tentativa;
  //  - fundo do player é preto fixo (tema da marca não pinta o player)
  //    e no modo AVPlay a página fica transparente sobre o plano de
  //    vídeo; status/erro sempre visíveis por cima.
  function renderPlayer() {
    var p = S.player || { title: '', live: true };
    return '<div class="player-screen">' +
      '<div class="player-video-wrap" id="player-wrap">' +
      '<object id="av-player" type="application/avplayer"></object>' +
      '<video id="tv-video" playsinline webkit-playsinline x-webkit-airplay="allow" preload="auto"></video>' +
      '<div id="video-area" data-f data-fkey="video-area" data-act="player-toggle"></div>' +
      '<button id="tap-play" class="tap-play" data-act="player-tap-play" style="display:none">▶<span>Toque para assistir</span></button>' +
      '<div id="player-status" class="player-loading">Carregando...</div>' +
      '<div id="paused-badge" class="paused-badge" style="display:none"><div class="big">❚❚&nbsp; Pausado</div>' +
      '<div class="sub">Enter para continuar • Voltar para sair</div></div>' +
      '</div>' +
      '<div class="player-bar">' +
      '<button class="btn ghost" data-f data-fkey="player-back" data-act="player-back">‹ Voltar</button>' +
      '<div class="player-title">' + esc(p.title) + '</div>' +
      '<button class="btn" data-f data-fkey="player-next" data-act="player-next" style="display:none">Próximo episódio ▶</button>' +
      '<button class="btn ghost" data-f data-fkey="player-retry" data-act="player-retry">Tentar de novo</button>' +
      '</div></div>';
  }

  var Player = {
    video: null,
    hls: null,
    avplay: false,
    attempts: [],
    attemptIdx: -1,
    generation: 0,
    timer: null,
    saveTimer: null,
    finished: false,
    playing: false,
    lastUrl: '',

    stopIfLeaving: function () {
      if (S.screen !== 'player') Player.stop();
    },
    clearTimer: function () {
      if (Player.timer) { clearTimeout(Player.timer); Player.timer = null; }
    },
    cleanupEngines: function () {
      try { if (Player.hls) { Player.hls.destroy(); Player.hls = null; } } catch (e) {}
      try {
        if (Player.video) {
          Player.video.pause();
          Player.video.removeAttribute('src');
          Player.video.load();
        }
      } catch (e) {}
      try {
        if (window.webapis && window.webapis.avplay) {
          try { window.webapis.avplay.stop(); } catch (e) {}
          try { window.webapis.avplay.close(); } catch (e) {}
        }
      } catch (e) {}
      Player.avplay = false;
      try { document.body.classList.remove('avplay-on'); document.documentElement.classList.remove('avplay-on'); } catch (e) {}
    },
    currentPosDur: function () {
      try {
        if (Player.avplay && Player.hasAvplay()) {
          return { pos: (window.webapis.avplay.getCurrentTime() || 0) / 1000,
                   dur: (window.webapis.avplay.getDuration() || 0) / 1000 };
        }
      } catch (e) {}
      var v = Player.video;
      if (v) return { pos: v.currentTime || 0, dur: isFinite(v.duration) ? v.duration : 0 };
      return { pos: 0, dur: 0 };
    },
    saveProgress: function () {
      var p = S.player;
      if (!p || p.live || !p.progressEntry || Player.finished) return;
      var pd = Player.currentPosDur();
      if (!(pd.pos > 10)) return;
      var entry = {};
      for (var k in p.progressEntry) entry[k] = p.progressEntry[k];
      entry.pos = pd.pos;
      entry.dur = pd.dur;
      saveProgressEntry(entry);
    },
    onFinished: function () {
      var p = S.player;
      Player.finished = true;
      Player.clearTimer();
      if (p && p.progressEntry) clearProgress(p.progressEntry.kind, p.progressEntry.id);
      if (p && p.nextEpisode) {
        Player.status('Terminou. Próximo episódio: ' +
          (p.nextEpisode.title || ('Episódio ' + p.nextEpisode.episode_num)) +
          ' — aperte Enter para assistir.');
        var nb = document.querySelector('[data-fkey="player-next"]');
        if (nb) { nb.style.display = ''; Focus.set(nb); }
      } else {
        Player.status('Terminou. Aperte Voltar para escolher outro conteúdo.');
      }
    },
    stop: function () {
      Player.saveProgress();
      if (Player.saveTimer) { clearInterval(Player.saveTimer); Player.saveTimer = null; }
      Player.generation++;
      Player.clearTimer();
      Player.playing = false;
      Player.attempts = [];
      Player.attemptIdx = -1;
      Player.cleanupEngines();
      Player.video = null;
    },
    safePlay: function (v, gen) {
      try {
        var pr = v.play();
        if (pr && pr.catch) pr.catch(function (err) {
          if (gen !== Player.generation || Player.playing) return;
          // iPhone/Safari: vídeo com som só toca depois de um toque
          // da pessoa. Em vez de desistir/trocar de formato, mostra
          // o botão grande "Toque para assistir".
          if (err && err.name === 'NotAllowedError') {
            Player.clearTimer();
            Player.status('');
            var b = document.getElementById('tap-play');
            if (b) b.style.display = 'flex';
            return;
          }
          Player.nextAttempt('play-rejected');
        });
      } catch (e) {
        if (gen === Player.generation && !Player.playing) Player.nextAttempt('play-error');
      }
    },
    status: function (msg) {
      var el = document.getElementById('player-status');
      if (el) { el.textContent = msg || ''; el.style.display = msg ? 'block' : 'none'; }
    },
    pausedBadge: function (show) {
      var el = document.getElementById('paused-badge');
      if (el) el.style.display = show ? 'block' : 'none';
    },
    hasAvplay: function () {
      return !!(window.webapis && window.webapis.avplay &&
        typeof window.webapis.avplay.open === 'function');
    },
    isIOS: function () {
      var ua = navigator.userAgent || '';
      return /iphone|ipad|ipod/i.test(ua) ||
        (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1);
    },
    // Troca a extensão do vídeo mesmo quando a URL passa pela ponte
    // (proxy): lá o endereço real vai codificado no parâmetro stream=.
    swapExt: function (url, ext) {
      var s = String(url || '');
      var m = s.match(/([?&]stream=)([^&]+)/);
      if (m) {
        try {
          var inner = decodeURIComponent(m[2]).replace(/\.[a-z0-9]+(\?|$)/i, '.' + ext + '$1');
          return s.replace(m[0], m[1] + encodeURIComponent(inner));
        } catch (e) { return s; }
      }
      return s.replace(/\.[a-z0-9]+(\?|$)/i, '.' + ext + '$1');
    },
    urlExt: function (url) {
      var s = String(url || '');
      var m = s.match(/([?&]stream=)([^&]+)/);
      if (m) { try { s = decodeURIComponent(m[2]); } catch (e) {} }
      var e2 = s.match(/\.([a-z0-9]+)(\?|$)/i);
      return e2 ? e2[1].toLowerCase() : 'mp4';
    },
    swapLiveExt: function (url, ext) {
      return Player.swapExt(url, ext);
    },
    // URL direta em https a partir da URL da ponte: o vídeo sai do
    // IP do celular igual aos outros aplicativos. Servidor de lista
    // costuma travar vídeo que vem de IP de servidor (ponte) mesmo
    // com login certo — foi o que aconteceu: login entrou direto,
    // mas nenhum conteúdo reproduzia pela ponte.
    directHttps: function (url) {
      var s = String(url || '');
      var m = s.match(/([?&]stream=)([^&]+)/);
      if (m) {
        try { return decodeURIComponent(m[2]).replace(/^http:\/\//i, 'https://'); }
        catch (e) { return s; }
      }
      return s;
    },
    // Variantes de uma URL de vídeo: direta https primeiro, ponte
    // como reserva (se o servidor não responder https ou o
    // navegador bloquear por CORS no HLS).
    urlVariants: function (url) {
      // Ponte PRIMEIRO: a DNS da lista é http e o servidor não
      // responde em https (provado: https://zoomtec.online dá
      // timeout), então direto https só fazia esperar e falhar.
      // A ponte entrega manifest+segmentos assinados em https.
      var direct = Player.directHttps(url);
      return direct !== url ? [url, direct] : [url];
    },
    buildAttempts: function (p) {
      var list = [];
      var av = Player.hasAvplay();
      if (p.live) {
        var tsUrl = p.url, hlsUrl = p.url;
        if (S.creds && p.streamId !== undefined && window.NTVXtream) {
          tsUrl = window.NTVXtream.liveStreamUrl(S.creds.dns, S.creds.username, S.creds.password, p.streamId, true);
          hlsUrl = window.NTVXtream.liveStreamUrl(S.creds.dns, S.creds.username, S.creds.password, p.streamId, false);
        } else {
          tsUrl = Player.swapLiveExt(p.url, 'ts');
          hlsUrl = Player.swapLiveExt(p.url, 'm3u8');
        }
        if (av) {
          list.push({ kind: 'avplay', url: tsUrl, label: 'TS' });
          list.push({ kind: 'avplay', url: hlsUrl, label: 'HLS' });
        }
        // Web: HLS direto https (hls.js no Android/Chrome, nativo no
        // iPhone) primeiro; ponte como reserva. TS só no fim.
        var hlsVars = Player.urlVariants(hlsUrl);
        var hlsOk = window.Hls && window.Hls.isSupported && window.Hls.isSupported();
        hlsVars.forEach(function (u) {
          if (Player.isIOS()) list.push({ kind: 'native', url: u, label: 'HLS' });
          else if (hlsOk) list.push({ kind: 'hlsjs', url: u, label: 'HLS' });
          else list.push({ kind: 'native', url: u, label: 'HLS' });
        });
        // Sem TS nativo: navegador não toca MPEG-TS puro e cada
        // tentativa morta só atrasava a mensagem de erro.
      } else {
        // Filme/episodio: AVPlay toca mp4/mkv/avi direto (HTML5 da TV
        // engasga em mkv/avi = tela azul). Cadeia: AVPlay extensao
        // original -> AVPlay extensao alternativa (mp4<->mkv, alguns
        // paineis servem o mesmo arquivo nas duas) -> HTML5 original
        // -> HTML5 alternativa. Erro/timeout cai para a proxima.
        var ext = Player.urlExt(p.url);
        var altExt = ext === 'mp4' ? 'mkv' : 'mp4';
        var altUrl = Player.swapExt(p.url, altExt);
        if (av) {
          list.push({ kind: 'avplay', url: p.url, label: ext.toUpperCase() });
          if (altUrl !== p.url) list.push({ kind: 'avplay', url: altUrl, label: altExt.toUpperCase() });
        }
        // iPhone só toca mp4/m4v/mov/m3u8: se o filme é mkv/avi,
        // pede a versão mp4 primeiro em vez de esperar o erro.
        var iosOk = /^(mp4|m4v|mov|m3u8)$/.test(ext);
        var pushNative = function (u, label) {
          Player.urlVariants(u).forEach(function (v) {
            list.push({ kind: 'native', url: v, label: label });
          });
        };
        if (ext === 'm3u8' && !Player.isIOS() && window.Hls &&
            window.Hls.isSupported && window.Hls.isSupported()) {
          Player.urlVariants(p.url).forEach(function (v) {
            list.push({ kind: 'hlsjs', url: v, label: 'HLS' });
          });
        }
        if (Player.isIOS() && !iosOk && altUrl !== p.url) {
          pushNative(altUrl, altExt.toUpperCase());
          pushNative(p.url, ext.toUpperCase());
        } else {
          pushNative(p.url, ext.toUpperCase());
          if (altUrl !== p.url && !Player.isIOS()) {
            pushNative(altUrl, altExt.toUpperCase());
          }
        }
      }
      return list;
    },
    setup: function () {
      var p = S.player;
      if (!p) return;
      Player.stop();
      var gen = Player.generation;
      Player.video = document.getElementById('tv-video');
      Player.finished = false;
      if (Player.saveTimer) clearInterval(Player.saveTimer);
      Player.saveTimer = setInterval(function () { Player.saveProgress(); }, 5000);
      Player.attempts = Player.buildAttempts(p);
      Player.attemptIdx = -1;
      Player.lastUrl = p.url;
      Player.pausedBadge(false);
      // Foco inicial NUNCA no Voltar: fica na área de vídeo (Enter
      // pausa/continua; a tecla Voltar do controle sai do player).
      var area = document.getElementById('video-area');
      if (area) Focus.set(area);
      if (gen === Player.generation) Player.nextAttempt('start');
    },
    armTimeout: function (gen) {
      Player.clearTimer();
      var ms = (S.player && S.player.live) ? 18000 : 25000;
      Player.timer = setTimeout(function () {
        if (gen === Player.generation && !Player.playing) Player.nextAttempt('timeout');
      }, ms);
    },
    succeed: function (gen) {
      if (gen !== Player.generation || Player.playing) return;
      Player.playing = true;
      Player.clearTimer();
      Player.status('');
      var b = document.getElementById('tap-play');
      if (b) b.style.display = 'none';
      Player.pausedBadge(false);
    },
    nextAttempt: function (reason) {
      var gen = Player.generation;
      Player.clearTimer();
      Player.playing = false;
      Player.cleanupEngines();
      // cleanupEngines mexe no <video>; recupera a referência viva.
      Player.video = document.getElementById('tv-video');
      Player.attemptIdx++;
      var att = Player.attempts[Player.attemptIdx];
      if (!att) {
        Player.status('Não foi possível reproduzir este conteúdo. ' +
          'Confira a conexão, aperte "Tentar de novo" ou Voltar e escolha outro canal.');
        var retry = document.querySelector('[data-fkey="player-retry"]');
        if (retry) Focus.set(retry);
        return;
      }
      Player.lastUrl = att.url;
      var total = Player.attempts.length;
      Player.status('Carregando' + (S.player && S.player.live ? ' canal' : '') +
        (att.label ? ' (' + att.label + ')' : '') +
        (total > 1 ? ' — tentativa ' + (Player.attemptIdx + 1) + ' de ' + total : '') + '...');
      Player.armTimeout(gen);
      if (att.kind === 'avplay') Player.tryAvplay(att.url, gen);
      else if (att.kind === 'hlsjs') Player.tryHlsJs(att.url, gen);
      else Player.tryNative(att.url, gen);
    },
    tryNative: function (url, gen) {
      var v = Player.video;
      if (!v) { Player.nextAttempt('no-video'); return; }
      v.onplaying = function () {
        // Só conta como sucesso com imagem/progresso de verdade —
        // "playing" sem quadro era a tela azul.
        if (v.videoWidth > 0 || v.currentTime > 0.5) Player.succeed(gen);
      };
      v.ontimeupdate = function () {
        if (v.currentTime > 0.5) Player.succeed(gen);
      };
      v.onwaiting = function () {
        if (gen === Player.generation && !Player.playing) Player.status('Carregando...');
      };
      v.onpause = function () {
        Player.saveProgress();
        if (!v.ended && Player.playing) Player.pausedBadge(true);
      };
      v.onended = function () { if (gen === Player.generation) Player.onFinished(); };
      v.onloadedmetadata = function () {
        var rp = S.player && S.player.resumePos;
        if (rp > 10 && v.currentTime < rp - 2) {
          try { v.currentTime = rp; } catch (e) {}
        }
      };
      v.onerror = function () {
        if (gen === Player.generation && !Player.playing) Player.nextAttempt('video-error');
      };
      try {
        v.src = url;
        v.load();
      } catch (e) {
        Player.nextAttempt('src-error');
        return;
      }
      Player.safePlay(v, gen);
    },
    tryHlsJs: function (url, gen) {
      var v = Player.video;
      if (!v || !window.Hls) { Player.nextAttempt('no-hlsjs'); return; }
      try {
        var hls = new window.Hls({
          enableWorker: false,
          maxBufferLength: 30,
          backBufferLength: 30,
          manifestLoadingTimeOut: 10000,
          levelLoadingTimeOut: 10000,
          fragLoadingTimeOut: 20000
        });
        Player.hls = hls;
        v.onplaying = function () {
          if (v.videoWidth > 0 || v.currentTime > 0.5) Player.succeed(gen);
        };
        v.ontimeupdate = function () {
          if (v.currentTime > 0.5) Player.succeed(gen);
        };
        v.onpause = function () {
          Player.saveProgress();
          if (!v.ended && Player.playing) Player.pausedBadge(true);
        };
        v.onended = function () { if (gen === Player.generation) Player.onFinished(); };
        v.onloadedmetadata = function () {
          var rp = S.player && S.player.resumePos;
          if (rp > 10 && v.currentTime < rp - 2) {
            try { v.currentTime = rp; } catch (e) {}
          }
        };
        v.onerror = function () {
          if (gen === Player.generation && !Player.playing) Player.nextAttempt('video-error');
        };
        hls.loadSource(url);
        hls.attachMedia(v);
        hls.on(window.Hls.Events.MANIFEST_PARSED, function () {
          if (gen === Player.generation) Player.safePlay(v, gen);
        });
        hls.on(window.Hls.Events.ERROR, function (ev, data) {
          if (data && data.fatal && gen === Player.generation && !Player.playing) {
            Player.nextAttempt('hlsjs-fatal');
          }
        });
      } catch (e) {
        Player.nextAttempt('hlsjs-error');
      }
    },
    tryAvplay: function (url, gen) {
      if (!Player.hasAvplay()) { Player.nextAttempt('no-avplay'); return; }
      try {
        var av = window.webapis.avplay;
        try { av.close(); } catch (e) {}
        av.open(url);
        av.setListener({
          onbufferingstart: function () {
            if (gen === Player.generation && !Player.playing) Player.status('Carregando...');
          },
          onbufferingprogress: function () {},
          onbufferingcomplete: function () { Player.succeed(gen); },
          oncurrentplaytime: function (ms) {
            if (ms > 500) Player.succeed(gen);
          },
          onstreamcompleted: function () {
            if (gen !== Player.generation) return;
            if (Player.playing) Player.onFinished();
            else Player.nextAttempt('avplay-completed');
          },
          onerror: function () {
            if (gen === Player.generation && !Player.playing) Player.nextAttempt('avplay-error');
          },
          onevent: function () {}
        });
        // Retângulo do plano de vídeo na base 1920x1080 da Samsung,
        // calculado da área real da tela do player.
        var wrap = document.getElementById('player-wrap');
        var r = wrap && wrap.getBoundingClientRect ? wrap.getBoundingClientRect() : null;
        var iw = window.innerWidth || 1920;
        var ih = window.innerHeight || 1080;
        var sx = 1920 / iw, sy = 1080 / ih;
        var x = r ? Math.max(0, Math.round(r.left * sx)) : 0;
        var y = r ? Math.max(0, Math.round(r.top * sy)) : 0;
        var w = r ? Math.min(1920 - x, Math.round(r.width * sx)) : 1920;
        var h = r ? Math.min(1080 - y, Math.round(r.height * sy)) : 960;
        if (!(w > 0)) { x = 0; w = 1920; }
        if (!(h > 0)) { y = 0; h = 960; }
        av.setDisplayRect(x, y, w, h);
        try { av.setDisplayMethod('PLAYER_DISPLAY_MODE_LETTER_BOX'); } catch (e) {}
        document.body.classList.add('avplay-on');
        document.documentElement.classList.add('avplay-on');
        Player.avplay = true;
        av.prepareAsync(function () {
          if (gen !== Player.generation) return;
          var rp = S.player && S.player.resumePos;
          var doPlay = function () {
            if (gen !== Player.generation) return;
            try { av.play(); } catch (e) { Player.nextAttempt('avplay-play-error'); }
          };
          if (rp > 10 && typeof av.seekTo === 'function') {
            try { av.seekTo(Math.floor(rp * 1000), doPlay, doPlay); }
            catch (e) { doPlay(); }
          } else doPlay();
        }, function () {
          if (gen === Player.generation && !Player.playing) Player.nextAttempt('avplay-prepare-error');
        });
      } catch (e) {
        Player.nextAttempt('avplay-exception');
      }
    },
    togglePlay: function () {
      if (Player.avplay && Player.hasAvplay()) {
        try {
          var st = window.webapis.avplay.getState();
          if (st === 'PLAYING') { window.webapis.avplay.pause(); Player.saveProgress(); Player.pausedBadge(true); }
          else { window.webapis.avplay.play(); Player.pausedBadge(false); }
        } catch (e) {}
        return;
      }
      var v = Player.video;
      if (!v) return;
      if (v.paused) { Player.safePlay(v, Player.generation); Player.pausedBadge(false); }
      else { v.pause(); }
    },
    seekBy: function (sec) {
      if (Player.avplay && Player.hasAvplay()) {
        try {
          if (sec > 0) window.webapis.avplay.jumpForward(sec * 1000);
          else window.webapis.avplay.jumpBackward(-sec * 1000);
        } catch (e) {}
        return;
      }
      var v = Player.video;
      if (!v) return;
      try {
        if (isFinite(v.duration)) {
          v.currentTime = Math.max(0, Math.min(v.duration, v.currentTime + sec));
        }
      } catch (e) {}
    }
  };


  // ---------- Modais ----------
  function renderModals() { modalRoot.innerHTML = ''; }

  // ---------- Ações (clique / Enter) ----------
  function findItem(list, id, key) {
    key = key || 'stream_id';
    for (var i = 0; i < list.length; i++) {
      if (String(list[i][key]) === String(id)) return list[i];
    }
    return null;
  }

  function onAction(act, el) {
    var id = el.getAttribute('data-id');
    switch (act) {
      case 'login-submit': {
        var u = document.getElementById('login-user');
        var p = document.getElementById('login-pass');
        S.username = u ? u.value.trim() : '';
        S.password = p ? p.value.trim() : '';
        if (!S.username || !S.password) { S.error = 'Digite o login e a senha.'; render(); return; }
        doLogin(S.username, S.password, false).catch(function () {});
        return;
      }
      case 'go-home': enterSection('home'); return;
      case 'nav-home': enterSection('home'); return;
      case 'nav-live': enterSection('live'); return;
      case 'nav-vod': enterSection('vod'); return;
      case 'nav-series': enterSection('series'); return;
      case 'nav-fav': enterSection('fav'); return;
      case 'nav-settings': enterSection('settings'); return;
      case 'nav-profiles': enterSection('profiles'); return;
      case 'profile-pick': selectProfile(id); return;
      case 'profile-add': {
        var pn = document.getElementById('profile-name');
        S.newProfileName = pn ? pn.value : S.newProfileName;
        addProfile();
        return;
      }
      case 'hero-item': {
        var hkind = el.getAttribute('data-kind');
        if (hkind === 'live') { var hit = findItem(S.liveItems, id); if (hit) playLive(hit); }
        else if (hkind === 'series') { var hsr = findItem(S.seriesItems, id, 'series_id'); if (hsr) openSeriesDetail(hsr); }
        else { var hmv = findItem(S.vodItems, id); if (hmv) openVodDetail(hmv); }
        return;
      }
      case 'home-vod-cat': enterSection('vod'); S.vodCatId = String(id); S.vodLimit = 60; S._focusKey = 'cat-' + id; render();
        loadVodCategory(id).then(function () { if (S.screen === 'vod') renderPreservingFocus(); }).catch(function () {});
        return;
      case 'home-series-cat': enterSection('series'); S.seriesCatId = String(id); S.seriesLimit = 60; S._focusKey = 'cat-' + id; render();
        loadSeriesCategory(id).then(function () { if (S.screen === 'series') renderPreservingFocus(); }).catch(function () {});
        return;
      case 'home-live-cat': {
        var lcat = findItem(S.liveCats, id, 'category_id');
        enterSection('live');
        if (lcat) openCategory(lcat);
        return;
      }
      case 'vod-fav': {
        var vfit = (S.vodDetail && String(S.vodDetail.item.stream_id) === String(id))
          ? S.vodDetail.item : findItem(S.vodItems, id);
        if (vfit) { S._focusKey = 'vod-fav'; toggleFav(vfit, 'movie'); }
        return;
      }
      case 'series-fav': {
        var sfit = (S.seriesDetail && String(S.seriesDetail.series.series_id) === String(id))
          ? S.seriesDetail.series : findItem(S.seriesItems, id, 'series_id');
        if (sfit) { S._focusKey = 'series-fav'; toggleFav(sfit, 'series'); }
        return;
      }
      case 'fav-remove': {
        var parts = String(id).split(':');
        S.favs = S.favs.filter(function (f) {
          return !(f.kind === parts[0] && String(f.id) === parts[1]);
        });
        saveFavs();
        renderPreservingFocus();
        return;
      }
      case 'fav-movie': {
        var fmv = findItem(S.vodItems, id);
        if (fmv) { openVodDetail(fmv); return; }
        var fentry = S.favs.filter(function (f) { return f.kind === 'movie' && String(f.id) === String(id); })[0];
        if (fentry) openVodDetail({ stream_id: fentry.id, name: fentry.name,
          stream_icon: fentry.cover, container_extension: fentry.ext || 'mp4' });
        return;
      }
      case 'fav-series': {
        var fsr = findItem(S.seriesItems, id, 'series_id');
        if (fsr) { openSeriesDetail(fsr); return; }
        var fsentry = S.favs.filter(function (f) { return f.kind === 'series' && String(f.id) === String(id); })[0];
        if (fsentry) openSeriesDetail({ series_id: fsentry.id, name: fsentry.name, cover: fsentry.cover });
        return;
      }
      case 'home-live-all': enterSection('live'); return;
      case 'home-vod': enterSection('vod'); return;
      case 'home-series': enterSection('series'); return;
      case 'home-refresh': refreshData(); return;
      case 'home-fav': enterSection('fav'); return;
      case 'home-change': changePlaylist(); return;
      case 'home-logout': S.username = ''; logout(); return;
      case 'live-cat': {
        var cat = id === '' ? null : findItem(S.liveCats, id, 'category_id');
        S._focusKey = 'cat-' + (id || 'all');
        if (cat) openCategory(cat);
        else {
          S.liveCatId = ''; S.liveLimit = 80; render();
          if (!S.liveAllLoaded && S.liveLoaded) loadLiveAllSequential();
        }
        return;
      }
      case 'more-live': S.liveLimit += 80; S._focusKey = 'more-live'; render(); return;
      case 'more-vod': S.vodLimit += 60; S._focusKey = 'more-vod'; render(); return;
      case 'more-series': S.seriesLimit += 60; S._focusKey = 'more-series'; render(); return;
      case 'more-cats': S.catLimit += 100; S._focusKey = 'more-cats'; render(); return;
      case 'more-episodes': S.epLimit += 100; S._focusKey = 'more-episodes'; render(); return;
      case 'retry-live': S.liveError = ''; S.liveLoaded = false; render(); loadLive(); return;
      case 'retry-vod': S.vodError = ''; S.vodLoaded = false; render(); loadVod(); return;
      case 'retry-series': S.seriesError = ''; S.seriesLoaded = false; render(); loadSeriesList(); return;
      case 'live-item': {
        // Clique/OK no canal: toca direto, sem tela de detalhe.
        var it = findItem(S.liveItems, id);
        if (it) playLive(it);
        return;
      }
      case 'live-play': {
        var pit = findItem(S.liveItems, id);
        if (pit) playLive(pit);
        return;
      }
      case 'live-fav': {
        var fit = findItem(S.liveItems, id);
        if (fit) { S._focusKey = S.screen === 'fav' ? 'fav-live-' + id : 'live-' + id; toggleFav(fit, 'live'); }
        return;
      }
      case 'vod-cat': {
        S._focusKey = 'cat-' + (id || 'all');
        S.vodLimit = 60;
        if (!id) {
          S.vodCatId = ''; render();
          if (!S.vodAllLoaded && S.vodLoaded && !S._vodAllLoading) {
            S._vodAllLoading = true;
            loadGridAll('vod').then(function () { S._vodAllLoading = false; });
          }
          return;
        }
        var vcat = findItem(S.vodCats, id, 'category_id');
        var openVod = function () {
          S.vodCatId = String(id); S.vodError = ''; render();
          loadVodCategory(id).then(function () {
            if (S.screen === 'vod') renderPreservingFocus();
          }).catch(function (e) {
            S.vodError = (e && e.message) || 'Não foi possível carregar esta categoria.';
            if (S.screen === 'vod') renderPreservingFocus();
          });
        };
        if (vcat && catIsAdult(vcat)) {
          requestAdultUnlock('Categoria restrita indisponível nesta versão.', openVod);
        } else openVod();
        return;
      }
      case 'vod-item': {
        var vit = findItem(S.vodItems, id);
        if (vit) openVodDetail(vit);
        return;
      }
      case 'vod-play-start': {
        var vsit = (S.vodDetail && String(S.vodDetail.item.stream_id) === String(id))
          ? S.vodDetail.item : findItem(S.vodItems, id);
        if (vsit) playVod(vsit, true);
        return;
      }
      case 'ep-continue': {
        var cep = null;
        if (S.seriesDetail) {
          S.seriesDetail.episodesBySeason.forEach(function (grp) {
            grp.list.forEach(function (e) { if (String(e.id) === String(id)) cep = e; });
          });
        }
        if (cep) playEpisode(cep);
        return;
      }
      case 'continue-item': {
        var centry = continueList().filter(function (e) {
          return String(e.kind + ':' + e.id) === String(id);
        })[0];
        if (centry && centry.kind === 'movie') {
          var citem = findItem(S.vodItems, centry.id) || {
            stream_id: centry.id, name: centry.title,
            stream_icon: centry.cover, container_extension: centry.ext || 'mp4'
          };
          S.playerReturn = 'home';
          playVod(citem);
          S.playerReturn = 'home';
        } else if (centry) {
          playEpisode({ id: centry.id, title: centry.title,
            container_extension: centry.ext || 'mp4',
            seriesId: centry.seriesId, seriesName: centry.seriesName, cover: centry.cover });
          S.playerReturn = 'home';
        }
        return;
      }
      case 'player-next': {
        if (S.player && S.player.nextEpisode) playEpisode(S.player.nextEpisode);
        return;
      }
      case 'vod-play': {
        var vpit = (S.vodDetail && String(S.vodDetail.item.stream_id) === String(id))
          ? S.vodDetail.item : findItem(S.vodItems, id);
        if (vpit) playVod(vpit);
        return;
      }
      case 'series-cat': {
        S._focusKey = 'cat-' + (id || 'all');
        S.seriesLimit = 60;
        if (!id) {
          S.seriesCatId = ''; render();
          if (!S.seriesAllLoaded && S.seriesLoaded && !S._seriesAllLoading) {
            S._seriesAllLoading = true;
            loadGridAll('series').then(function () { S._seriesAllLoading = false; });
          }
          return;
        }
        var scat = findItem(S.seriesCats, id, 'category_id');
        var openSeries = function () {
          S.seriesCatId = String(id); S.seriesError = ''; render();
          loadSeriesCategory(id).then(function () {
            if (S.screen === 'series') renderPreservingFocus();
          }).catch(function (e) {
            S.seriesError = (e && e.message) || 'Não foi possível carregar esta categoria.';
            if (S.screen === 'series') renderPreservingFocus();
          });
        };
        if (scat && catIsAdult(scat)) {
          requestAdultUnlock('Categoria restrita indisponível nesta versão.', openSeries);
        } else openSeries();
        return;
      }
      case 'series-item': {
        var sit = findItem(S.seriesItems, id, 'series_id');
        if (sit) openSeriesDetail(sit);
        return;
      }
      case 'ep-item': {
        var ep = null;
        if (S.seriesDetail) {
          S.seriesDetail.episodesBySeason.forEach(function (grp) {
            grp.list.forEach(function (e) { if (String(e.id) === String(id)) ep = e; });
          });
        }
        if (ep) playEpisode(ep);
        return;
      }
      case 'fav-item': {
        var favIt = findItem(S.liveItems, id);
        if (!favIt) {
          var fch = S.favs.filter(function (f) { return f.kind === 'live' && String(f.id) === String(id); })[0];
          if (fch) favIt = { stream_id: fch.id, name: fch.name || 'Canal', stream_icon: fch.cover };
        }
        if (favIt) playLive(favIt);
        return;
      }
      case 'player-back': goBack(); return;
      case 'player-toggle': Player.togglePlay(); return;
      case 'player-tap-play': {
        var tb = document.getElementById('tap-play');
        if (tb) tb.style.display = 'none';
        var tv = document.getElementById('tv-video');
        if (tv) {
          Player.video = tv;
          Player.armTimeout(Player.generation);
          Player.safePlay(tv, Player.generation);
        }
        return;
      }
      case 'player-retry':
      case 'player-toggle-ts': {
        if (!S.player) return;
        render(); // recomeca a cadeia automatica de formatos
        return;
      }
    }
  }

  document.addEventListener('click', function (ev) {
    var el = ev.target;
    while (el && el !== document) {
      var act = el.getAttribute && el.getAttribute('data-act');
      if (act) {
        if (act === 'live-item' || act === 'live-play' || act === 'fav-item') {
          ev.preventDefault();
          if (ev.stopPropagation) ev.stopPropagation();
        }
        onAction(act, el); return;
      }
      el = el.parentElement;
    }
  });

  // Busca: filtra só a coluna de itens (sem perder o foco/teclado).
  document.addEventListener('input', function (ev) {
    var el = ev.target;
    if (el.id === 'login-user') { S.username = el.value; return; }
    if (el.id === 'login-pass') { S.password = el.value; return; }
    if (el.id === 'profile-name') { S.newProfileName = el.value; return; }
    if (el.id === 'search-input') {
      var kind = el.getAttribute('data-search');
      var value = el.value;
      // Espera parar de digitar: filtrar/renderizar a cada tecla
      // travava a TV com listas grandes.
      if (S._searchTimer) clearTimeout(S._searchTimer);
      S._searchTimer = setTimeout(function () {
        var itemsCol = document.getElementById('items-col');
        if (!itemsCol) return;
        if (kind === 'live') {
          S.liveSearch = value; S.liveLimit = 80;
          itemsCol.innerHTML = liveItemsHtml(visibleLiveItems());
        } else if (kind === 'vod') {
          S.vodSearch = value; S.vodLimit = 60;
          itemsCol.innerHTML = vodGridHtml(visibleVodItems());
        } else if (kind === 'series') {
          S.seriesSearch = value; S.seriesLimit = 60;
          itemsCol.innerHTML = seriesGridHtml(visibleSeriesItems());
        }
      }, 300);
    }
  });


  // ---------- Smart Hub Preview (deep link) ----------
  function previewSectionFromActionData(raw) {
    try {
      var data = raw;
      if (typeof data === 'string') data = JSON.parse(data);
      if (data && typeof data.values === 'string') data = JSON.parse(data.values);
      else if (data && data.values) data = data.values;
      var sec = data && (data.section || data.screen || data.target);
      var map = { home: 'home', inicio: 'home', live: 'live', canais: 'live', 'ao-vivo': 'live', aovivo: 'live', football: 'live', futebol: 'live', sports: 'live', esportes: 'live', vod: 'vod', filmes: 'vod', series: 'series', fav: 'fav', favoritos: 'fav', settings: 'settings' };
      return map[String(sec || '').toLowerCase()] || null;
    } catch (e) { return null; }
  }
  function handlePreviewDeepLink() {
    try {
      if (!window.tizen || !tizen.application) return;
      var req = tizen.application.getCurrentApplication().getRequestedAppControl();
      if (!req || !req.appControl || !req.appControl.data) return;
      for (var i = 0; i < req.appControl.data.length; i++) {
        var item = req.appControl.data[i];
        if (item.key !== 'PAYLOAD' || !item.value || !item.value.length) continue;
        var sec = previewSectionFromActionData(item.value[0]);
        if (!sec) continue;
        if (S.creds && S.screen !== 'login' && S.screen !== 'boot') {
          if (S.screen === 'player') { try { Player.stop(); } catch (e) {} }
          enterSection(sec);
        } else {
          pendingPreviewSection = sec; // abre apos o login, sem quebrar o fluxo
        }
      }
    } catch (e) {}
  }
  try { window.addEventListener('appcontrol', handlePreviewDeepLink); } catch (e) {}

  // ---------- Inicialização ----------
  function init() {
    // Samsung: registrar a tecla Voltar para o app receber o evento.
    // Sem o registro, a TV consome o Voltar e o app nunca vê a tecla
    // (o comportamento de voltar/sair não funcionaria na TV de verdade).
    try {
      if (window.tizen && tizen.tvinputdevice) {
        tizen.tvinputdevice.registerKey('Back');
        try { tizen.tvinputdevice.registerKey('ColorF0Red'); } catch (e2) {}
      }
    } catch (e) {}
    // Configurações salvas no aparelho.
    S.favs = []; // favoritos carregam ao escolher o perfil
    var rawBrand = storeGet(ACTIVATION_KEY);
    if (rawBrand) {
      try {
        S.brand = JSON.parse(rawBrand);
        if (!S.brand || typeof S.brand !== 'object') S.brand = null;
        else {
          S.brand.appName = 'Norte Play';
          S.brand.logoUrl = validLogoUrl(S.brand.logoUrl);
        }
      } catch (e) { S.brand = null; }
    }
    resolveTheme();
    render();
    handlePreviewDeepLink();
    // Auto-login com as credenciais salvas (igual ao Android).
    var raw = storeGet(CREDS_KEY);
    if (raw) {
      try {
        var c = JSON.parse(raw);
        if (c.username && c.password) {
          S.username = c.username || '';
          S.password = c.password || '';
          doLogin(c.username, c.password, true).catch(function () {});
          return;
        }
      } catch (e) {}
    }
    S.booting = false;
    setScreen('login');
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
