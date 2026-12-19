// Norte Vision — reprodutor de mídia independente (Samsung/LG).
// Estilo Max Player com marca própria: fundo preto + azul neon (sem
// laranja), barra lateral (Busca, Início, Canais de TV, Filmes,
// Séries, Favoritos, Configuração), início AO VIVO + pôsteres, canais
// numerados por categoria com guia de programação, busca global,
// perfis locais ("Quem está assistindo?") e segurar o OK abre opções.
// Ativação por MAC (sem login): tela inicial com o MAC da TV e o
// site nortecoders.com.br/norte-vision; os 7 dias grátis começam ao
// apertar CONTINUAR; sem lista entra na demonstração; ao vencer,
// tela de bloqueio pedindo o plano anual de R$ 12,99.
// Sem conteúdo adulto: categorias restritas são filtradas
// permanentemente, sem PIN, classificação livre.
//
// JS puro, sem módulos: roda no WebKit/Chromium das TVs Samsung
// (Tizen 4.0+) e LG (webOS). Navegação 100% pelo controle remoto
// (setas + Enter + Voltar); sem toque.

(function () {
  'use strict';

  var CFG = window.NTV_CONFIG || {};
  var APP_VERSION = CFG.APP_VERSION || '1.0.0';
  var pendingPreviewSection = null; // Smart Hub Preview deep link

  // ---------- Armazenamento (localStorage, prefixo igual ao Android) ----------
  var CREDS_KEY = '@nortevision:creds';
  var FAVS_KEY = '@nortevision:favs';
  var ACTIVATION_KEY = '@nortevision:activation';
  var PROGRESS_KEY = '@nortevision:progress';
  var PROFILES_KEY = '@nortevision:profiles';
  var PROFILE_KEY = '@nortevision:profile';
  // Último estado conhecido da ativação (para não travar quem está
  // dentro do teste/plano quando a internet ou o backend falhar).
  var VISION_CACHE_KEY = '@nortevision:state';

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
    { id: 'norte-vision', name: 'Norte Vision', appName: 'Norte Vision', colors: {
      navy: '#05070D', navyDark: '#000000', card: '#0B101C', cardLight: '#12233D',
      gold: '#00CFFF', onAccent: '#000000', text: '#FFFFFF', muted: '#9FC7E8',
      danger: '#FF6B6B', border: '#0E4D73', playerBg: '#000000' } }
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
    nowTick: Date.now(),
    globalSearch: '',
    mac: '',           // MAC desta TV (ou identificador do aparelho)
    macSource: '',     // 'tv' | 'cache' | 'aparelho'
    vision: null,      // estado do backend (new/trial/active/demo/blocked)
    visionOffline: false, // entrou com o estado salvo (sem backend)
    demoMode: false,   // sem lista: conta de demonstração
    options: null,     // modal de opções (segurar OK)
    guideItem: null,   // canal mostrado no guia
    epgFor: null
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
  function fmtDateMs(ms) {
    try {
      var d = new Date(Number(ms) || 0);
      if (!d.getTime()) return '';
      return d.toLocaleDateString('pt-BR');
    } catch (e) { return ''; }
  }
  function validityText() {
    var v = S.vision;
    if (v && v.expires_at) {
      var ate = fmtDateMs(v.expires_at);
      if (S.demoMode) return 'Demonstração • até ' + ate;
      if (v.status === 'trial') return 'Teste grátis até ' + ate;
      return 'Válido até ' + ate;
    }
    if (S.userInfo && S.userInfo.exp_date) {
      return 'Válido até ' + fmtDate(S.userInfo.exp_date);
    }
    return '';
  }
  function visionSite() { return CFG.VISION_SITE || 'nortecoders.com.br/norte-vision'; }
  function visionPrice() { return CFG.PRICE_YEAR || 'R$ 12,99'; }
  // Nome fixo Norte Vision. A logo principal é a do aplicativo
  // (icon.png); cliente ativado por revendedor que subiu a logo dele
  // no painel vê a logo do revendedor (vem em logo_url do backend).
  // Sem logo do revendedor, erro ou offline: logo principal.
  function appName() { return 'Norte Vision'; }
  var LOGO_KEY = '@nortevision:logo-revendedor';
  function logoAtual() {
    if (S.logoUrl) return S.logoUrl;
    try { return storeGet(LOGO_KEY) || 'icon.png'; } catch (e) { return 'icon.png'; }
  }
  function aplicarLogoRevendedor(url) {
    S.logoUrl = url || null;
    try {
      if (url) storeSet(LOGO_KEY, url);
      else if (typeof localStorage !== 'undefined') localStorage.removeItem(LOGO_KEY);
    } catch (e) {}
    var imgs = document.querySelectorAll('img[data-vision-logo]');
    for (var i = 0; i < imgs.length; i++) imgs[i].src = logoAtual();
  }
  function logoHtml(cls) {
    return '<img class="' + cls + '" data-vision-logo="1" src="' + logoAtual() +
      '" alt="Norte Vision" onerror="if(this.src.indexOf(\'icon.png\')<0){this.src=\'icon.png\';}else{this.style.display=\'none\';}">';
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
      try { onFocusChanged(el); } catch (e) {}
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
        if (dir === 'up' || dir === 'down') {
          // Cima/baixo percorre TODOS os itens da barra lateral, na
          // ordem da tela, sem cair no conteudo (defeito relatado na
          // Samsung: de Configuracao nao subia para Series/Filmes,
          // porque a regra geometrica excluia o menu das setas
          // verticais mesmo com o foco ja no menu).
          var menuItems = list.filter(function (el) { return zone(el) === 'menu'; });
          var mi = menuItems.indexOf(cur);
          var ni = dir === 'down' ? Math.min(menuItems.length - 1, mi + 1)
                                  : Math.max(0, mi - 1);
          if (menuItems[ni]) Focus.set(menuItems[ni]);
          return;
        }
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
      if (dir === 'left' && (!best || zone(best) === 'menu')) {
        // Esquerda na borda do conteudo volta para o item da barra
        // lateral da secao aberta (nao para o item mais perto na
        // vertical, que podia ser Busca/Configuracao).
        var activeMenu = document.querySelector('.menu-item.active');
        if (activeMenu) { Focus.set(activeMenu); return; }
      }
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

  // Barrinha de progresso do player: aparece ao avancar/voltar
  // (direita/esquerda ou FF/RW do controle) com o salto (+10s/-10s)
  // e tempo atual/total; some sozinha depois de 4s. Canal ao vivo
  // mostra a barra com "AO VIVO", sem travar.
  var playerProgressTimer = null;
  function showSeekProgress(sec) {
    var box = document.getElementById('player-progress');
    if (!box) return;
    var pd = { pos: 0, dur: 0 };
    try { pd = Player.currentPosDur(); } catch (e) {}
    var live = !S.player || S.player.live || !(pd.dur > 0) || !isFinite(pd.dur);
    var target = pd.pos + (sec || 0);
    if (target < 0) target = 0;
    if (!live && target > pd.dur) target = pd.dur;
    var seekEl = document.getElementById('pp-seek');
    var timeEl = document.getElementById('pp-time');
    var fillEl = document.getElementById('pp-fill');
    if (seekEl) seekEl.textContent = sec ? (sec > 0 ? '+' + sec + 's' : sec + 's') : '';
    if (timeEl) timeEl.textContent = live
      ? ((S.player && S.player.title) ? S.player.title + '  •  ' : '') + 'AO VIVO'
      : fmtPos(target) + ' / ' + fmtPos(pd.dur);
    if (fillEl) fillEl.style.width = (live ? 100 : Math.round(target / pd.dur * 100)) + '%';
    box.style.display = '';
    showPlayerBar();
    if (playerProgressTimer) clearTimeout(playerProgressTimer);
    playerProgressTimer = setTimeout(function () {
      var b = document.getElementById('player-progress');
      if (b) b.style.display = 'none';
    }, 4000);
    // AVPlay salta de forma assincrona: relê a posicao real logo
    // depois e atualiza tempo/barra mantendo o rotulo do salto.
    if (sec) setTimeout(function () {
      var b2 = document.getElementById('player-progress');
      if (!b2 || b2.style.display === 'none' || S.screen !== 'player') return;
      var pd2 = { pos: 0, dur: 0 };
      try { pd2 = Player.currentPosDur(); } catch (e) {}
      if (!(pd2.dur > 0) || !isFinite(pd2.dur)) return;
      var t2 = document.getElementById('pp-time');
      var f2 = document.getElementById('pp-fill');
      if (t2) t2.textContent = fmtPos(pd2.pos) + ' / ' + fmtPos(pd2.dur);
      if (f2) f2.style.width = Math.round(pd2.pos / pd2.dur * 100) + '%';
    }, 700);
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
      if (k === 417) { Player.seekBy(10); ev.preventDefault(); return; }
      if (k === 412) { Player.seekBy(-10); ev.preventDefault(); return; }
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
    if (S.screen === 'live' && !S.options && k >= 48 && k <= 57) {
      // Digitar o número vai direto ao canal (estilo Max Player).
      S._numBuf = (S._numBuf || '') + String(k - 48);
      if (S._numTimer) clearTimeout(S._numTimer);
      S._numTimer = setTimeout(function () {
        var n = Number(S._numBuf); S._numBuf = '';
        if (!n) return;
        var items = visibleLiveItems();
        var idx = -1;
        for (var i = 0; i < items.length; i++) {
          if (channelNumber(items[i], i) === n) { idx = i; break; }
        }
        if (idx === -1 && items[n - 1]) idx = n - 1;
        if (idx === -1) return;
        if (idx >= S.liveLimit) { S.liveLimit = idx + 80; render(); }
        var t = document.querySelector('[data-fkey="live-' + items[idx].stream_id + '"]');
        if (t) Focus.set(t);
      }, 1200);
      ev.preventDefault(); return;
    }
    if (k === 37) { Focus.move('left'); ev.preventDefault(); }
    else if (k === 38) { Focus.move('up'); ev.preventDefault(); }
    else if (k === 39) { Focus.move('right'); ev.preventDefault(); }
    else if (k === 40) { Focus.move('down'); ev.preventDefault(); }
    else if (k === 13) {
      var cur = Focus.current;
      if (cur) {
        ev.preventDefault();
        if (ev.stopPropagation) ev.stopPropagation();
        if (ev.repeat) return;
        // Segurar o OK num canal/filme/série abre as opções; OK curto
        // age ao soltar a tecla (canal toca direto, sem detalhe).
        if (!S.options && isOptionsTarget(cur)) {
          okPending = { el: cur, fired: false, timer: setTimeout(function () {
            if (okPending) { okPending.fired = true; openOptionsFor(cur); }
          }, 600) };
        } else {
          performOk(cur);
        }
      }
    }
    else if (k === 10009 || k === 461 || k === 27 || k === 8) { goBack(); ev.preventDefault(); }
  });

  var okPending = null;
  function isOptionsTarget(el) {
    var act = el.getAttribute && el.getAttribute('data-act');
    return ['live-item', 'fav-item', 'vod-item', 'fav-movie',
      'series-item', 'fav-series', 'hero-item'].indexOf(act) !== -1;
  }
  function performOk(cur) {
    var act = cur.getAttribute && cur.getAttribute('data-act');
    if (act === 'live-item' || act === 'live-play' || act === 'fav-item') {
      onAction(act, cur);
    } else if (cur.tagName === 'INPUT') { cur.focus(); }
    else { cur.click(); }
  }
  document.addEventListener('keyup', function (ev) {
    if (ev.keyCode !== 13 || !okPending) return;
    var pending = okPending;
    okPending = null;
    clearTimeout(pending.timer);
    if (!pending.fired) performOk(pending.el);
  });

  // Voltar: fecha modal -> sai do player -> volta de tela em tela.
  // Na tela inicial (home) e no login, Voltar SAI do app — é o que a
  // Samsung exige na certificação (na tela principal, Voltar fecha o app).
  function goBack() {
    if (S.options && S.options.catOpen) {
      S.options.catOpen = false; S._focusKey = 'opt-category'; render(); return;
    }
    if (S.options) { closeOptions(); return; }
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
    if (S.screen === 'home' || S.screen === 'mac' || S.screen === 'blocked' || S.screen === 'profiles') { exitApp(); return; }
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
    if (next !== 'live' && next !== 'player') cancelWarmNeighbors();
    S.screen = next;
    S.error = '';
    render();
  }

  // ---------- Ativação por MAC ----------
  // Ao abrir: mostra o MAC + site e consulta o estado SEM começar o
  // teste (device_status). Ao apertar CONTINUAR: avisa o backend
  // (app_continue) — é aí que começam os 7 dias grátis, com ou sem
  // lista. Sem lista, entra na demonstração. Vencido: bloqueio.
  // Sem internet/backend fora: quem já está dentro do teste/plano
  // entra com o estado salvo neste aparelho; quem nunca continuou
  // vê a mensagem e o teste NÃO começa sem o backend confirmar.
  function visionCache() {
    try {
      var raw = storeGet(VISION_CACHE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (e) { return null; }
  }
  function saveVisionCache(state, list, demo) {
    try {
      storeSet(VISION_CACHE_KEY, JSON.stringify({
        mac: S.mac,
        status: state.status,
        expires_at: state.expires_at || null,
        days_left: state.days_left,
        has_list: !!state.has_list,
        access_code: state.access_code || null,
        demo: !!demo,
        logo_url: state.logo_url || null,
        list: list || null,
        savedAt: Date.now()
      }));
    } catch (e) {}
  }
  function cacheStillValid(cache) {
    return !!(cache && cache.mac === S.mac && cache.expires_at &&
      Number(cache.expires_at) > Date.now() &&
      cache.status !== 'blocked' && cache.status !== 'new');
  }

  // Consulta o estado ao abrir/atualizar. Não começa o teste.
  function refreshVisionStatus() {
    if (!S.mac) return Promise.resolve();
    return window.NTVVision.deviceStatus(S.mac).then(function (res) {
      S.vision = res;
      aplicarLogoRevendedor(res.logo_url);
      S.visionOffline = false;
      if (res.status === 'blocked') {
        saveVisionCache(res, null, false);
        if (S.screen === 'mac' || S.screen === 'boot') setScreen('blocked');
        else render();
      } else if (S.screen === 'blocked') {
        setScreen('mac');
      } else {
        render();
      }
    }).catch(function () {
      // Backend fora/sem internet: usa o estado salvo, se houver.
      var cache = visionCache();
      S.visionOffline = true;
      if (cache && cache.mac === S.mac && cache.status) {
        S.vision = cache;
        if (!cacheStillValid(cache) && cache.status !== 'new' &&
            (S.screen === 'mac' || S.screen === 'boot')) {
          S.error = 'Sem conexão para confirmar sua ativação. Confira a internet e aperte em verificar.';
          setScreen('blocked');
          return;
        }
      }
      render();
    });
  }

  // Entra com uma lista { server, username, password } já resolvida.
  function enterWithList(list, demo) {
    var server = list && list.server;
    var user = list && list.username;
    var pass = list && list.password;
    if (!server || !user || !pass) {
      return Promise.reject(new Error(
        'A lista cadastrada para este MAC não tem servidor, usuário e senha completos. ' +
        'Confira a lista no site ' + visionSite() + ' ou fale com seu revendedor.'));
    }
    S._lastDns = window.NTVXtream.normalizeDns(server);
    S.brand = { login: user, appName: 'Norte Vision', slug: CFG.APP_SLUG || 'norte-vision' };
    storeSet(ACTIVATION_KEY, JSON.stringify(S.brand));
    resolveTheme();
    return window.NTVXtream.login(server, user, pass).then(function (data) {
      var c = { dns: S._lastDns, username: user, password: pass };
      S.creds = c;
      S.username = user;
      S.demoMode = !!demo;
      S.userInfo = (data && data.user_info) || null;
      storeSet(CREDS_KEY, JSON.stringify(c));
      S.liveCatId = '';
      S.liveSearch = '';
      S.selected = null;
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
    });
  }

  // Sem lista: conta de demonstração (conteúdo livre/legal). Se o
  // backend entregar a lista de demonstração, ela é usada direto;
  // senão resolve o servidor da conta demo no painel (config.js).
  function enterDemo(listFromBackend) {
    if (listFromBackend && listFromBackend.server && listFromBackend.username) {
      return enterWithList(listFromBackend, true);
    }
    var user = CFG.DEMO_USERNAME, pass = CFG.DEMO_PASSWORD;
    if (!user || !pass) {
      return Promise.reject(new Error('Demonstração indisponível neste aplicativo. Cadastre sua lista no site ' + visionSite() + '.'));
    }
    return window.NTVSupabase.resolveLogin(user).then(function (res) {
      if (res.status !== 'ok' || !res.data || !res.data.dns) {
        throw new Error('Não foi possível abrir a demonstração agora. Cadastre sua lista no site ' + visionSite() + ' ou tente de novo.');
      }
      return enterWithList({ server: res.data.dns, username: user, password: pass }, true);
    });
  }

  function handleVisionState(res) {
    S.vision = res;
    aplicarLogoRevendedor(res.logo_url);
    S.visionOffline = false;
    if (res.status === 'blocked') {
      saveVisionCache(res, null, false);
      setScreen('blocked');
      return Promise.resolve();
    }
    var demo = res.status === 'demo' || !res.has_list;
    var list = res.list || null;
    saveVisionCache(res, demo ? list : list, demo);
    if (demo) return enterDemo(list);
    return enterWithList(list, false);
  }

  // Botão CONTINUAR (e "verificar" na tela de bloqueio): avisa o
  // backend — na primeira vez, é aqui que começam os 7 dias grátis.
  function visionContinue() {
    if (S.busy) return Promise.resolve();
    if (!S.mac) {
      S.error = 'Ainda estamos buscando o MAC desta TV. Aguarde um instante e tente de novo.';
      render();
      return Promise.resolve();
    }
    S.error = '';
    S.notice = '';
    S.busy = true;
    render();
    return window.NTVVision.appContinue(S.mac).then(function (res) {
      return handleVisionState(res);
    }).then(function () {
      S.busy = false;
      render();
    }).catch(function (e) {
      S.busy = false;
      var cache = visionCache();
      var isNetwork = e && /conexão|internet|Tempo esgotado/i.test(e.message || '');
      if (isNetwork && cacheStillValid(cache)) {
        // Dentro do teste/plano e sem backend: entra com o salvo.
        S.vision = cache;
        S.visionOffline = true;
        S.notice = 'Sem conexão com o servidor de ativação. Entrando com os dados salvos neste aparelho.';
        var enter = cache.demo ? enterDemo(cache.list) : enterWithList(cache.list, false);
        return enter.then(function () { render(); }).catch(function (e2) {
          S.error = (e2 && e2.message) || 'Falha ao entrar';
          if (S.screen !== 'mac') setScreen('mac'); else render();
        });
      }
      S.error = (e && e.message) || 'Falha ao continuar';
      if (S.screen !== 'mac' && S.screen !== 'blocked') setScreen('mac');
      else render();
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
    if (window.NTVXtream && window.NTVXtream.preconnect) window.NTVXtream.preconnect(S.creds.dns);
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
        if (S.screen === 'search') refreshSearchResults();
        else if (S.screen === 'home' || S.screen === 'live' || S.screen === 'fav') renderPreservingFocus();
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
        if (S.screen === 'search') refreshSearchResults();
        else if (S.screen === screen || S.screen === 'home') renderPreservingFocus();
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
    if (window.NTVXtream && window.NTVXtream.clearCache) window.NTVXtream.clearCache();
    S.epg = []; S.epgFor = null; S.epgLoading = false;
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
    if (String(S.epgFor) === String(streamId)) { updateGuidePanel(); return; }
    S.epgLoading = true;
    S.epgFor = streamId;
    var c = S.creds;
    window.NTVXtream.getShortEpg(c.dns, c.username, c.password, streamId, 6).then(function (list) {
      if (String(S.epgFor) !== String(streamId)) return;
      S.epg = list || [];
      S.epgLoading = false;
      updateGuidePanel();
    });
  }
  function epgTitle(t) {
    t = String(t || '');
    // Muitos painéis Xtream mandam título/descrição do EPG em base64.
    try {
      if (t.length >= 8 && t.length % 4 === 0 && /^[A-Za-z0-9+/=]+$/.test(t)) {
        var d = atob(t);
        if (d && /[\u0020-\u007E\u00C0-\u00FF]/.test(d)) {
          try { return decodeURIComponent(escape(d)); } catch (e2) { return d; }
        }
      }
    } catch (e) {}
    return t;
  }
  function epgTime(v) {
    var n = Number(v);
    if (n > 0) {
      var d = new Date(n * 1000);
      return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
    }
    var m = String(v || '').match(/(\d{2}:\d{2})/);
    return m ? m[1] : '';
  }
  function guideHtml(item) {
    if (!item) {
      return '<div class="guide-title">Guia de programação</div>' +
        '<p class="empty">Passe pelos canais para ver o que está passando.</p>';
    }
    var h = '<div class="guide-badge">● AO VIVO</div>' +
      '<div class="guide-channel">' + esc(item.name) + '</div>' +
      (item.category_name ? '<div class="guide-cat">' + esc(item.category_name) + '</div>' : '') +
      '<div class="guide-title">Guia de programação</div>';
    if (S.epgLoading && String(S.epgFor) === String(item.stream_id)) {
      h += '<p class="empty">Carregando guia...</p>';
    } else if (String(S.epgFor) === String(item.stream_id) && S.epg.length) {
      S.epg.slice(0, 6).forEach(function (e) {
        var ini = epgTime(e.start_timestamp || e.start);
        var fim = epgTime(e.stop_timestamp || e.end_timestamp || e.end);
        h += '<div class="epg-row' + (e.now_playing ? ' now' : '') + '">' +
          '<span class="t">' + esc(ini + (fim ? '–' + fim : '')) + '</span>' +
          esc(epgTitle(e.title) || 'Programa') +
          (e.now_playing ? ' <span class="guide-now">AGORA</span>' : '') + '</div>';
      });
    } else {
      h += '<p class="empty">Guia não disponível para este canal.</p>';
    }
    h += '<p class="guide-hint">OK assiste • segure o OK para opções<br>Digite o número para ir direto ao canal</p>';
    return h;
  }
  function updateGuidePanel() {
    var el = document.getElementById('guide-panel');
    if (el) el.innerHTML = guideHtml(S.guideItem);
  }
  // Foco num canal atualiza o guia (com espera curta p/ não martelar o painel).
  function onFocusChanged(el) {
    if (!el || !el.getAttribute) return;
    if (S.screen !== 'live' || S.options) return;
    if (el.getAttribute('data-act') !== 'live-item') return;
    var it = findItem(S.liveItems, el.getAttribute('data-id'));
    if (!it) return;
    S.guideItem = it;
    updateGuidePanel();
    if (S._guideTimer) clearTimeout(S._guideTimer);
    S._guideTimer = setTimeout(function () { loadEpg(it.stream_id); }, 350);
    scheduleWarmNeighbors(it, 700);
  }


  // ---------- Abertura rápida de canal ----------
  // Parado num canal da lista (ou assistindo), aquece os vizinhos
  // (anterior/próximo) de forma leve: só o manifesto .m3u8 com
  // cancelamento + a logo na memória. Sem baixar vídeo, no máximo
  // 2 manifestos, e cancela ao trocar de foco/canal/tela. Assim o
  // próximo clique já encontra conexão e servidor aquecidos.
  var _logoWarm = {};
  function warmLogo(url) {
    if (!url || _logoWarm[url]) return;
    _logoWarm[url] = true;
    try { var im = new Image(); im.src = url; } catch (e) {}
  }
  function warmNeighbors(item) {
    if (!item || !S.creds || !window.NTVXtream) return;
    var items = visibleLiveItems();
    var idx = -1;
    for (var i = 0; i < items.length; i++) {
      if (String(items[i].stream_id) === String(item.stream_id)) { idx = i; break; }
    }
    if (idx === -1) return;
    [items[idx - 1], items[idx + 1]].forEach(function (nb) {
      if (!nb) return;
      warmLogo(nb.stream_icon || nb.cover || '');
      if (window.NTVXtream.warmManifest) {
        window.NTVXtream.warmManifest(window.NTVXtream.liveStreamUrl(
          S.creds.dns, S.creds.username, S.creds.password, nb.stream_id, false));
      }
    });
  }
  function scheduleWarmNeighbors(item, delayMs) {
    if (S._warmTimer) clearTimeout(S._warmTimer);
    S._warmTimer = setTimeout(function () {
      S._warmTimer = null;
      warmNeighbors(item);
    }, delayMs || 700);
  }
  function cancelWarmNeighbors() {
    if (S._warmTimer) { clearTimeout(S._warmTimer); S._warmTimer = null; }
  }

  // ---------- Listas filtradas (mesmas regras do Android) ----------
  var _visMemo = {};
  function visMemo(kind, items, cats, catId, search, compute) {
    var m = _visMemo[kind];
    if (m && m.items === items && m.cats === cats && m.catId === catId && m.search === search) {
      return m.out;
    }
    var out = compute();
    _visMemo[kind] = { items: items, cats: cats, catId: catId, search: search, out: out };
    return out;
  }
  function visibleLiveItems() {
    return visMemo('live', S.liveItems, S.liveCats, S.liveCatId, S.liveSearch, function () {
    var q = S.liveSearch.trim().toLowerCase();
    var adultIds = adultCategoryIdSet(S.liveCats);
    return S.liveItems.filter(function (it) {
      if (itemIsAdultFast(it, adultIds)) return false;
      if (!itemInCategory(it, S.liveCatId)) return false;
      if (q && String(it.name || '').toLowerCase().indexOf(q) === -1) return false;
      return true;
    });
    });
  }
  function visibleLiveCats() {
    return S.liveCats.filter(function (cat) {
      if (catIsAdult(cat)) return false;
      return true;
    });
  }
  function visibleVodItems() {
    return visMemo('vod', S.vodItems, S.vodCats, S.vodCatId, S.vodSearch, function () {
    var q = S.vodSearch.trim().toLowerCase();
    var adultIds = adultCategoryIdSet(S.vodCats);
    return S.vodItems.filter(function (it) {
      if (itemIsAdultFast(it, adultIds)) return false;
      if (!itemInCategory(it, S.vodCatId)) return false;
      if (q && String(it.name || '').toLowerCase().indexOf(q) === -1) return false;
      return true;
    });
    });
  }
  function visibleSeriesItems() {
    return visMemo('series', S.seriesItems, S.seriesCats, S.seriesCatId, S.seriesSearch, function () {
    var q = S.seriesSearch.trim().toLowerCase();
    var adultIds = adultCategoryIdSet(S.seriesCats);
    return S.seriesItems.filter(function (it) {
      if (itemIsAdultFast(it, adultIds)) return false;
      if (!itemInCategory(it, S.seriesCatId)) return false;
      if (q && String(it.name || '').toLowerCase().indexOf(q) === -1) return false;
      return true;
    });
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
    if (S.screen === 'player' && S.player && S.player.live &&
        String(S.player.streamId) === String(item.stream_id)) return;
    var nowMs = Date.now();
    if (S._lastPlayId === String(item.stream_id) && nowMs - (S._lastPlayAt || 0) < 300) return;
    S._lastPlayId = String(item.stream_id); S._lastPlayAt = nowMs;
    cancelWarmNeighbors();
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
    if (next === 'search') {
      S.lastSection = 'search';
      setScreen('search');
      loadLive(); loadVod(); loadSeriesList();
      return;
    }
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
    // Volta para a tela do MAC (ver MAC, atualizar a lista cadastrada
    // no site). Perfis/favoritos e o estado da ativação ficam salvos.
    S.creds = null; S.userInfo = null; S.brand = null; S.demoMode = false;
    S.liveItems = []; S.liveCats = []; S.liveLoaded = false;
    S.liveAllLoaded = false; S.liveByCat = {}; S.liveError = ''; S.liveCatId = '';
    S.vodItems = []; S.vodCats = []; S.vodLoaded = false;
    S.vodAllLoaded = false; S.vodByCat = {}; S.vodError = ''; S.vodCatId = '';
    S.seriesItems = []; S.seriesCats = []; S.seriesLoaded = false;
    S.seriesAllLoaded = false; S.seriesByCat = {}; S.seriesError = ''; S.seriesCatId = '';
    S.selected = null; S.password = '';
    S.profile = null; S.profiles = []; S.favs = [];
    resolveTheme();
    setScreen('mac');
    refreshVisionStatus();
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
    else if (S.screen === 'mac') html = renderMac();
    else if (S.screen === 'blocked') html = renderBlocked();
    else if (S.screen === 'profiles') html = renderProfiles();
    else if (S.screen === 'home') html = renderHome();
    else if (S.screen === 'search') html = renderSearch();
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
    var pn = document.getElementById('profile-name');
    if (pn && pn.value !== S.newProfileName) pn.value = S.newProfileName;
    var gs = document.getElementById('global-search');
    if (gs && gs.value !== S.globalSearch) gs.value = S.globalSearch;
    var s = document.getElementById('search-input');
    if (s) {
      var v = S.screen === 'live' ? S.liveSearch : S.screen === 'vod' ? S.vodSearch : S.seriesSearch;
      if (s.value !== v) s.value = v;
    }
  }

  function renderBoot() {
    return '<div class="screen"><div class="login-wrap">' +
      '<div class="login-brand">NORTE <span class="fut">VISION</span></div>' +
      '<div class="boot-text">CARREGANDO...</div>' +
      '</div></div>';
  }

  // Dias/horas restantes do teste, vindos do servidor (expires_at/
  // days_left pelo MAC): "faltam 5 dias", "falta 1 dia" ou
  // "vence hoje (faltam 3 horas)".
  function trialLeftText(v) {
    var exp = v && v.expires_at ? Number(v.expires_at) : 0;
    if (exp) {
      var ms = exp - Date.now();
      if (ms <= 0) return '';
      if (ms < 24 * 3600 * 1000) {
        var h = Math.max(1, Math.ceil(ms / 3600000));
        return 'vence hoje (faltam ' + h + (h === 1 ? ' hora' : ' horas') + ')';
      }
    }
    var d = v && v.days_left != null ? Number(v.days_left)
      : exp ? Math.ceil((exp - Date.now()) / 86400000) : null;
    if (d == null || !(d > 0)) return '';
    return d === 1 ? 'falta 1 dia' : 'faltam ' + d + ' dias';
  }

  function visionStatusLine() {
    var v = S.vision;
    if (!S.mac) return 'Buscando o MAC desta TV...';
    if (!v) return S.visionOffline
      ? 'Sem conexão com o servidor de ativação no momento.'
      : 'Consultando sua ativação...';
    if (v.status === 'new') {
      return 'Você tem 7 dias grátis: eles começam quando você apertar em CONTINUAR.';
    }
    if (v.status === 'demo' || v.status === 'trial') {
      var left = trialLeftText(v);
      var base = 'Teste grátis' + (left ? ': ' + left : ' ativo') +
        (v.expires_at ? ' (até ' + fmtDateMs(v.expires_at) + ')' : '') + '.';
      if (v.status === 'demo') base += ' Sem lista cadastrada: ao continuar, você entra na demonstração.';
      return base;
    }
    if (v.status === 'active') {
      return 'Plano ativo' + (v.expires_at ? ' até ' + fmtDateMs(v.expires_at) : '') + '.';
    }
    if (v.status === 'blocked') return 'Seu período terminou.';
    return '';
  }

  // Código-chave (XXXX-XXXX) que o servidor entrega só a este
  // aparelho: com MAC + código, o cliente gerencia a TV no site
  // (trocar/apagar lista e renovar). Não compartilhar.
  function accessCodeHtml() {
    var v = S.vision || {};
    if (v.access_code) {
      return '<p class="mac-label">Código-chave</p>' +
        '<p class="codigo-big">' + esc(v.access_code) + '</p>' +
        '<p class="mac-site-label">Guarde e não compartilhe: com o MAC e este código você gerencia sua TV no site (trocar a lista e renovar).</p>';
    }
    if (v.access_code_locked) {
      return '<p class="mac-site-label">Código-chave já gerado em outro aparelho. Fale com seu revendedor ou com a Norte Coders para resetar.</p>';
    }
    return '';
  }

  function renderMac() {
    var err = S.error ? '<p class="error">' + esc(S.error) + '</p>' : '';
    var notice = S.notice ? '<div class="notice">' + esc(S.notice) + '</div>' : '';
    var busy = S.busy ? '<p class="empty">Continuando...</p>' : '';
    return '<div class="screen"><div class="login-wrap">' +
      '<div class="login-card mac-card">' +
      logoHtml('login-logo') +
      '<div class="login-brand">NORTE <span class="fut">VISION</span></div>' +
      '<div class="login-sub">Canais • Filmes • Séries</div>' +
      '<div class="lista-aviso" role="note">Não vendemos lista de reprodução. Somos apenas o aplicativo reprodutor de mídia. A lista é do seu provedor/revendedor.</div>' +
      '<p class="mac-label">MAC desta TV</p>' +
      '<p class="mac-big">' + esc(S.mac || '...') + '</p>' +
      accessCodeHtml() +
      '<p class="mac-site-label">Para adicionar ou gerenciar sua lista, acesse:</p>' +
      '<p class="mac-site">' + esc(visionSite()) + '</p>' +
      '<p class="mac-status">' + esc(visionStatusLine()) + '</p>' +
      err + notice + busy +
      '<button class="btn" data-f data-autofocus data-fkey="vision-continue" data-act="vision-continue" style="width:100%">CONTINUAR</button>' +
      '<button class="btn ghost" data-f data-fkey="vision-refresh" data-act="vision-refresh" style="width:100%;margin-top:14px">Atualizar</button>' +
      '<p class="login-hint">Sem lista cadastrada? Ao continuar, você entra na demonstração.<br>' +
      'Depois do teste, o plano anual é ' + esc(visionPrice()) + ' no site acima.<br>' +
      'Norte Vision — © 2026 Norte Coders</p>' +
      '</div></div></div>';
  }

  function renderBlocked() {
    var err = S.error ? '<p class="error">' + esc(S.error) + '</p>' : '';
    var busy = S.busy ? '<p class="empty">Verificando...</p>' : '';
    return '<div class="screen"><div class="login-wrap">' +
      '<div class="login-card mac-card">' +
      logoHtml('login-logo') +
      '<div class="login-brand">NORTE <span class="fut">VISION</span></div>' +
      '<div class="login-sub">Seu período terminou</div>' +
      '<div class="lista-aviso" role="note">Não vendemos lista de reprodução. Somos apenas o aplicativo reprodutor de mídia. A lista é do seu provedor/revendedor.</div>' +
      '<p class="mac-label">MAC desta TV</p>' +
      '<p class="mac-big">' + esc(S.mac || '...') + '</p>' +
      accessCodeHtml() +
      '<p class="mac-status">Para continuar assistindo, renove o plano anual de <strong>' +
      esc(visionPrice()) + '</strong> no site abaixo, em Gerenciar minha TV com o MAC e o código-chave:</p>' +
      '<p class="mac-site">' + esc(visionSite()) + '</p>' +
      err + busy +
      '<button class="btn" data-f data-autofocus data-fkey="vision-continue" data-act="vision-continue" style="width:100%">JÁ PAGUEI — VERIFICAR</button>' +
      '<p class="login-hint">Também pode renovar com seu revendedor, informando o MAC acima.<br>' +
      'Norte Vision — © 2026 Norte Coders</p>' +
      '</div></div></div>';
  }

  // ---------- Casca com menu lateral (estilo streaming) ----------
  var MENU = [
    { id: 'search', icon: '⌕', label: 'Busca' },
    { id: 'home', icon: '⌂', label: 'Início' },
    { id: 'live', icon: '▶', label: 'Canais de TV' },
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
      '<div class="menu-brand-name">NORTE <span>VISION</span></div></div>' +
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
      '<div class="login-brand">NORTE <span class="fut">VISION</span></div></div>' +
      '<h1 class="profiles-title">Quem está assistindo?</h1>' +
      '<p class="profiles-sub">MAC: ' + esc(S.mac || '') +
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
      '<button class="btn ghost" data-f data-zone="items" data-fkey="profile-change" data-act="home-change">Ver MAC / minha lista</button>' +
      '</div>' +
      '<p class="login-hint">Perfis ficam salvos neste aparelho (favoritos e continuar assistindo são de cada perfil).<br>Norte Vision — © 2026 Norte Coders</p>' +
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

    // Destaque AO VIVO (estilo Max Player): canal ao vivo primeiro;
    // filme/série só se ainda não houver canal carregado.
    var hero = null, heroKind = '';
    if (channels.length) { hero = channels[0]; heroKind = 'live'; }
    else if (movies.length) { hero = movies[0]; heroKind = 'movie'; }
    else if (series.length) { hero = series[0]; heroKind = 'series'; }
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
        '<div class="hero-info"><div class="hero-badge">NORTE VISION</div>' +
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
    content += rowHtml('Canais ao vivo',
      channels.slice(0, 12).map(function (it) { return channelCardHtml(it, 'home-live-'); }).join(''));
    content += rowHtml('Filmes em destaque',
      movies.slice(0, 12).map(function (it) { return posterCardHtml('movie', it, 'home-vod-'); }).join(''));
    content += rowHtml('Séries em destaque',
      series.slice(0, 12).map(function (it) { return posterCardHtml('series', it, 'home-series-'); }).join(''));
    content += rowHtml('Categorias de filmes',
      cleanCats(S.vodCats).slice(0, 10).map(function (cat) { return categoryCardHtml('home-vod-cat', cat); }).join(''));
    content += rowHtml('Categorias de canais',
      cleanCats(S.liveCats).slice(0, 10).map(function (cat) { return categoryCardHtml('home-live-cat', cat); }).join(''));
    if (!movies.length && !series.length && !channels.length) {
      content += '<p class="empty">Buscando canais, filmes e séries da sua conta...</p>';
    }
    content += '<div class="home-footer"><span>Norte Vision — © 2026 Norte Coders • Versão ' + APP_VERSION + '</span>' +
      '<span>Segure o OK para opções • botão vermelho: favoritar</span></div>';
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
    var v = S.vision || {};
    var plano = S.demoMode ? 'Demonstração'
      : v.status === 'trial' ? 'Teste grátis'
      : v.status === 'active' ? 'Plano anual ativo'
      : v.status === 'demo' ? 'Demonstração' : '';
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
      infoRow('MAC desta TV', S.mac) +
      infoRow('Plano', plano) +
      infoRow('Vencimento', v.expires_at ? fmtDateMs(v.expires_at)
        : (S.userInfo && S.userInfo.exp_date ? fmtDate(S.userInfo.exp_date) : '')) +
      infoRow('Site da lista', visionSite()) +
      infoRow('Perfil', S.profile ? S.profile.name : '') +
      infoRow('Aplicativo', 'Norte Vision') +
      infoRow('Versão do app', APP_VERSION) +
      '</div><div class="settings-box">' +
      actRow('nav-profiles', '👤', 'Trocar perfil', 'Voltar para "Quem está assistindo?"', true) +
      actRow('home-refresh', '↻', 'Atualizar conteúdo', 'Recarregar canais, filmes e séries') +
      actRow('home-change', '⇄', 'Minha lista / MAC', 'Ver o MAC e atualizar a lista cadastrada no site') +
      actRow('home-logout', '⏻', 'Sair', 'Fechar o aplicativo') +
      '</div>' +
      '<p class="empty">Norte Vision — © 2026 Norte Coders<br>Reprodutor de mídia independente: o app não fornece canais nem conteúdo.</p>';
    return shellHtml('settings', 'Configuração', null, '', content);
  }

  function thumbHtml(uri, label) {
    if (uri) {
      return '<img class="thumb" loading="lazy" decoding="async" src="' + esc(uri) + '" alt="" onerror="this.style.display=\'none\'">';
    }
    return '<span class="thumb thumb-fallback">' + esc((label || '▶').slice(0, 1).toUpperCase()) + '</span>';
  }

  function liveTitle() { return 'Canais de TV'; }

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
    if (!S.guideItem || !findItem(items, S.guideItem.stream_id)) {
      S.guideItem = items.length ? items[0] : null;
    }
    if (S.guideItem && String(S.epgFor) !== String(S.guideItem.stream_id)) {
      var gid = S.guideItem.stream_id;
      setTimeout(function () { if (S.screen === 'live') loadEpg(gid); }, 60);
    }
    var content = '<div class="live-layout">' +
      '<aside class="live-cats">' + liveCatsHtml(cats, items.length) + '</aside>' +
      '<div class="live-channels" id="live-channels">' + liveItemsHtml(items) + '</div>' +
      '<aside class="guide-panel" id="guide-panel">' + guideHtml(S.guideItem) + '</aside>' +
      '</div>';
    return shellHtml('live', 'Canais de TV', 'live', '', content);
  }

  function liveCatsHtml(cats, visibleCount) {
    var counts = {};
    var adultIds = adultCategoryIdSet(S.liveCats);
    S.liveItems.forEach(function (it) {
      if (itemIsAdultFast(it, adultIds)) return;
      itemCategoryIds(it).forEach(function (id) { counts[id] = (counts[id] || 0) + 1; });
    });
    var h = '<div class="cat-col-list"><div class="cat-item' + (S.liveCatId === '' ? ' active' : '') +
      '" data-f data-zone="cats" data-fkey="cat-all" data-act="live-cat" data-id=""><span>Todas</span><span class="count">' +
      visibleCount + '</span></div>';
    cats.slice(0, S.catLimit).forEach(function (cat) {
      var n = counts[String(cat.category_id)];
      h += '<div class="cat-item' + (String(S.liveCatId) === String(cat.category_id) ? ' active' : '') +
        '" data-f data-zone="cats" data-fkey="cat-' + esc(cat.category_id) + '" data-act="live-cat" data-id="' +
        esc(cat.category_id) + '"><span>' + esc(cat.category_name) + '</span>' +
        (n !== undefined ? '<span class="count">' + n + '</span>' : '') + '</div>';
    });
    if (cats.length > S.catLimit) {
      h += '<div class="cat-item" data-f data-zone="cats" data-fkey="more-cats" data-act="more-cats"><span>Mais categorias (' +
        S.catLimit + ' de ' + cats.length + ')</span></div>';
    }
    return h + '</div>';
  }

  function channelNumber(it, idx) {
    var n = Number(it && it.num);
    return n > 0 ? n : idx + 1;
  }
  function liveItemsHtml(items) {
    if (S.liveLoading && !items.length) return '<p class="empty">Carregando canais...</p>';
    if (S.liveError && !items.length) return errorRetryHtml(S.liveError, 'retry-live');
    if (!S.liveLoaded) return '<p class="empty">Carregando canais...</p>';
    if (!items.length) return '<p class="empty">Nenhum canal encontrado.</p>';
    var shown = items.slice(0, S.liveLimit);
    var h = '';
    shown.forEach(function (it, idx) {
      var sel = S.selected && String(S.selected.stream_id) === String(it.stream_id);
      var fav = isFav('live', it.stream_id);
      var num = channelNumber(it, idx);
      h += '<div class="row-item' + (sel ? ' selected' : '') + '" data-f data-zone="items" data-fkey="live-' + it.stream_id +
        '" data-act="live-item" data-id="' + it.stream_id + '" data-ch-num="' + num + '">' +
        '<span class="ch-num">' + num + '</span>' +
        thumbHtml(it.stream_icon, it.name) +
        '<div class="row-text"><div class="row-name">' + esc(it.name) + '</div>' +
        '<div class="row-sub">' + esc(it.category_name || '') + '</div></div>' +
        '<span class="star-btn' + (fav ? ' on' : '') + '" data-act="live-fav" data-id="' + it.stream_id + '">★</span>' +
        '<span class="row-arrow">›</span></div>';
    });
    return h + moreButtonHtml('more-live', shown.length, items.length) +
      '<p class="empty">OK assiste • segure o OK para opções • botão vermelho favorita</p>';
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

  // ---------- Busca global (canais + filmes + séries) ----------
  function ensureSearchData(loadAll) {
    loadLive(); loadVod(); loadSeriesList();
    if (!loadAll || S._searchAllKicked) return;
    S._searchAllKicked = true;
    // Buscar em tudo: carrega categoria por categoria, em sequência
    // (sem JSON gigante), e atualiza os resultados quando terminar.
    if (S.liveLoaded && !S.liveAllLoaded) {
      loadLiveAllSequential().then(refreshSearchResults);
    }
    if (S.vodLoaded && !S.vodAllLoaded && !S._vodAllLoading) {
      S._vodAllLoading = true;
      loadGridAll('vod').then(function () { S._vodAllLoading = false; refreshSearchResults(); });
    }
    if (S.seriesLoaded && !S.seriesAllLoaded && !S._seriesAllLoading) {
      S._seriesAllLoading = true;
      loadGridAll('series').then(function () { S._seriesAllLoading = false; refreshSearchResults(); });
    }
  }
  function searchResultsHtml() {
    var q = S.globalSearch.trim().toLowerCase();
    if (!q) {
      return '<p class="empty">Digite o nome de um canal, filme ou série.<br>' +
        'Na TV, aperte Enter no campo para abrir o teclado.</p>';
    }
    function match(it) { return String(it.name || '').toLowerCase().indexOf(q) !== -1; }
    var channels = cleanItems(S.liveItems, S.liveCats).filter(match).slice(0, 30);
    var movies = cleanItems(S.vodItems, S.vodCats).filter(match).slice(0, 24);
    var series = cleanItems(S.seriesItems, S.seriesCats).filter(match).slice(0, 24);
    var loading = S.liveLoading || S.vodLoading || S.seriesLoading ||
      S._liveAllLoading || S._vodAllLoading || S._seriesAllLoading;
    if (!channels.length && !movies.length && !series.length) {
      return '<p class="empty">' + (loading
        ? 'Buscando em canais, filmes e séries...'
        : 'Nada encontrado para "' + esc(S.globalSearch.trim()) + '".') + '</p>';
    }
    var h = '';
    if (channels.length) {
      h += '<section class="home-row"><h2 class="row-title">Canais de TV</h2>' +
        channels.map(function (it, idx) {
          return '<div class="row-item" data-f data-zone="items" data-fkey="search-live-' + it.stream_id +
            '" data-act="live-item" data-id="' + it.stream_id + '">' +
            '<span class="ch-num">' + channelNumber(it, idx) + '</span>' +
            thumbHtml(it.stream_icon, it.name) +
            '<div class="row-text"><div class="row-name">' + esc(it.name) + '</div>' +
            '<div class="row-sub">' + esc(it.category_name || '') + '</div></div>' +
            '<span class="star-btn' + (isFav('live', it.stream_id) ? ' on' : '') + '">★</span></div>';
        }).join('') + '</section>';
    }
    if (movies.length) {
      h += rowHtml('Filmes', movies.map(function (it) {
        return posterCardHtml('movie', it, 'search-vod-');
      }).join(''));
    }
    if (series.length) {
      h += rowHtml('Séries', series.map(function (it) {
        return posterCardHtml('series', it, 'search-series-');
      }).join(''));
    }
    if (loading) h += '<p class="empty">Ainda carregando o restante do catálogo...</p>';
    return h;
  }
  function refreshSearchResults() {
    var el = document.getElementById('search-results');
    if (el && S.screen === 'search') el.innerHTML = searchResultsHtml();
  }
  function renderSearch() {
    var content = '<div class="global-search-box">' +
      '<input id="global-search" data-f data-zone="items" data-fkey="global-search" data-autofocus ' +
      'type="text" placeholder="Buscar canal, filme ou série..." autocomplete="off"></div>' +
      '<div id="search-results">' + searchResultsHtml() + '</div>';
    return shellHtml('search', 'Busca', null, '', content);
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
      '<video id="tv-video" playsinline></video>' +
      '<div id="video-area" data-f data-fkey="video-area"></div>' +
      '<div id="player-status" class="player-loading">Carregando...</div>' +
      '<div id="paused-badge" class="paused-badge" style="display:none"><div class="big">❚❚&nbsp; Pausado</div>' +
      '<div class="sub">Enter para continuar • Voltar para sair</div></div>' +
      '</div>' +
      '<div id="player-progress" class="player-progress" style="display:none">' +
      '<div class="pp-head"><span id="pp-seek" class="pp-seek"></span>' +
      '<span id="pp-time" class="pp-time"></span></div>' +
      '<div class="pp-track"><div id="pp-fill" class="pp-fill"></div></div></div>' +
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
      cancelWarmNeighbors();
      Player._setupKey = null;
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
        if (pr && pr.catch) pr.catch(function () {
          if (gen === Player.generation && !Player.playing) Player.nextAttempt('play-rejected');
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
    swapLiveExt: function (url, ext) {
      return String(url || '').replace(/\.(m3u8|ts)(\?|$)/i, '.' + ext + '$2');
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
        list.push({ kind: 'native', url: hlsUrl, label: 'HLS' });
        if (window.Hls && window.Hls.isSupported && window.Hls.isSupported()) {
          list.push({ kind: 'hlsjs', url: hlsUrl, label: 'HLS' });
        }
        list.push({ kind: 'native', url: tsUrl, label: 'TS' });
      } else {
        // Filme/episodio: AVPlay toca mp4/mkv/avi direto (HTML5 da TV
        // engasga em mkv/avi = tela azul). Cadeia: AVPlay extensao
        // original -> AVPlay extensao alternativa (mp4<->mkv, alguns
        // paineis servem o mesmo arquivo nas duas) -> HTML5 original
        // -> HTML5 alternativa. Erro/timeout cai para a proxima.
        var m = String(p.url).match(/\.([a-z0-9]+)(\?|$)/i);
        var ext = m ? m[1].toLowerCase() : 'mp4';
        var altExt = ext === 'mp4' ? 'mkv' : 'mp4';
        var altUrl = String(p.url).replace(/\.[a-z0-9]+(\?|$)/i, '.' + altExt + '$1');
        if (av) {
          list.push({ kind: 'avplay', url: p.url, label: ext.toUpperCase() });
          if (altUrl !== p.url) list.push({ kind: 'avplay', url: altUrl, label: altExt.toUpperCase() });
        }
        list.push({ kind: 'native', url: p.url, label: ext.toUpperCase() });
        if (altUrl !== p.url) list.push({ kind: 'native', url: altUrl, label: altExt.toUpperCase() });
        if (/\.m3u8(\?|$)/i.test(p.url) && window.Hls && window.Hls.isSupported && window.Hls.isSupported()) {
          list.push({ kind: 'hlsjs', url: p.url, label: 'HLS' });
        }
      }
      return list;
    },
    setup: function (force) {
      var p = S.player;
      if (!p) return;
      // Render repetido (ex.: barra do player) não pode reiniciar o
      // canal que já está abrindo/tocando: só recomeça com force
      // ("Tentar de novo") ou se o conteúdo mudou.
      var setupKey = (p.live ? 'live:' : 'vod:') + p.streamId + '|' + p.url;
      if (!force && Player._setupKey === setupKey && S.screen === 'player' &&
          Player.video && Player.video === document.getElementById('tv-video')) return;
      Player.stop();
      Player._setupKey = setupKey;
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
      Player.pausedBadge(false);
      // Tocando: aquece anterior/próximo p/ a troca ser rápida.
      if (S.player && S.player.live && S.selected) {
        scheduleWarmNeighbors(S.selected, 2500);
      }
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
        v.preload = 'auto';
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
        var aoVivo = !!(S.player && S.player.live);
        var hls = new window.Hls({
          enableWorker: false,
          // Ao vivo: buffer inicial pequeno p/ a imagem aparecer
          // rápido e encher depois; filme mantém buffer maior.
          maxBufferLength: aoVivo ? 12 : 30,
          maxMaxBufferLength: aoVivo ? 30 : 60,
          backBufferLength: aoVivo ? 10 : 30,
          liveSyncDurationCount: 2,
          liveMaxLatencyDurationCount: 6,
          startFragPrefetch: true,
          capLevelToPlayerSize: true,
          abrEwmaDefaultEstimate: 1000000,
          manifestLoadingTimeOut: 8000,
          manifestLoadingMaxRetry: 1,
          levelLoadingTimeOut: 8000,
          levelLoadingMaxRetry: 2,
          fragLoadingTimeOut: 15000,
          fragLoadingMaxRetry: 3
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
        // AVPlay já decodifica por hardware (player nativo Samsung);
        // só limitamos a espera de buffering p/ cair logo p/ a
        // próxima tentativa se o servidor travar.
        try {
          if (typeof av.setTimeoutForBuffering === 'function') av.setTimeoutForBuffering(10);
        } catch (e) {}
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
      showSeekProgress(0);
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
      showSeekProgress(sec);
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


  // ---------- Modais (opções ao segurar o OK) ----------
  function optionsCats(kind) {
    var cats = kind === 'live' ? S.liveCats
      : kind === 'series' ? S.seriesCats : S.vodCats;
    return (cats || []).filter(function (c) { return !catIsAdult(c); });
  }
  function renderModals() {
    if (!S.options) { modalRoot.innerHTML = ''; return; }
    var o = S.options;
    function optBtn(act, label, autofocus, id) {
      return '<button class="btn ghost opt-btn" data-f data-fkey="' + act +
        (id !== undefined ? '-' + esc(id) : '') + '" data-act="' + act + '"' +
        (id !== undefined ? ' data-id="' + esc(id) + '"' : '') +
        (autofocus ? ' data-autofocus' : '') + '>' + label + '</button>';
    }
    if (o.catOpen) {
      // Sub-janelinha de categorias: escolher vai direto para a
      // secao ja na categoria; Voltar fecha so esta sub-janelinha.
      var cats = optionsCats(o.kind);
      var curId = o.categoryId === null || o.categoryId === undefined
        ? '' : String(o.categoryId);
      var list = optBtn('opt-cat-pick', 'Todas as categorias', curId === '', '');
      cats.forEach(function (c) {
        var cid = String(c.category_id);
        list += optBtn('opt-cat-pick',
          (cid === curId ? '● ' : '') + esc(c.category_name), cid === curId, cid);
      });
      modalRoot.innerHTML = '<div class="modal-overlay"><div class="modal-card options-card">' +
        '<h2>Categoria</h2>' +
        '<div class="options-list">' + list +
        optBtn('opt-cat-back', '‹ Voltar') +
        '</div><p class="muted">Escolha a categoria para ir direto. Voltar fecha esta janelinha.</p></div></div>';
      return;
    }
    var primary = o.kind === 'live' ? '▶ Assistir agora'
      : o.kind === 'series' ? '▤ Abrir episódios' : '▶ Ver detalhes';
    var favLabel = isFav(o.kind, o.id) ? '★ Remover dos favoritos' : '☆ Adicionar aos favoritos';
    modalRoot.innerHTML = '<div class="modal-overlay"><div class="modal-card options-card">' +
      '<h2>' + esc(o.title) + '</h2>' +
      '<div class="options-list">' +
      optBtn('opt-primary', primary, true) +
      optBtn('opt-fav', favLabel) +
      optBtn('opt-category', '▤ Categoria') +
      (o.kind === 'live' ? optBtn('opt-guide', '▦ Ver no guia de canais') : '') +
      optBtn('opt-close', 'Fechar') +
      '</div><p class="muted">Voltar fecha as opções.</p></div></div>';
  }
  function closeOptions() { S.options = null; render(); }
  function openOptionsFor(el) {
    var act = el.getAttribute('data-act');
    var id = el.getAttribute('data-id');
    var kind = null, item = null;
    if (act === 'live-item' || act === 'fav-item') { kind = 'live'; item = findItem(S.liveItems, id); }
    else if (act === 'vod-item' || act === 'fav-movie') { kind = 'movie'; item = findItem(S.vodItems, id); }
    else if (act === 'series-item' || act === 'fav-series') { kind = 'series'; item = findItem(S.seriesItems, id, 'series_id'); }
    else if (act === 'hero-item') {
      var hk = el.getAttribute('data-kind');
      kind = hk === 'live' ? 'live' : hk === 'series' ? 'series' : 'movie';
      item = kind === 'series' ? findItem(S.seriesItems, id, 'series_id')
        : kind === 'live' ? findItem(S.liveItems, id) : findItem(S.vodItems, id);
    }
    if (!kind || id === null || id === undefined) return false;
    var title = (item && item.name) || '';
    if (!title) {
      var f = S.favs.filter(function (x) { return x.kind === kind && String(x.id) === String(id); })[0];
      title = (f && f.name) || 'Opções';
    }
    S.options = { kind: kind, id: String(id), title: title, targetAct: act,
      catOpen: false,
      categoryId: item && item.category_id !== undefined ? item.category_id : null };
    render();
    return true;
  }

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
      case 'vision-continue': visionContinue(); return;
      case 'vision-refresh': {
        S.error = ''; S.notice = ''; render();
        refreshVisionStatus();
        return;
      }
      case 'go-home': enterSection('home'); return;
      case 'nav-search': enterSection('search'); return;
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
      case 'home-logout': exitApp(); return;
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
      case 'opt-category': {
        if (S.options) { S.options.catOpen = true; render(); }
        return;
      }
      case 'opt-cat-back': {
        if (S.options) { S.options.catOpen = false; S._focusKey = 'opt-category'; render(); }
        return;
      }
      case 'opt-cat-pick': {
        var oc = S.options; S.options = null;
        if (!oc) { render(); return; }
        var sec = oc.kind === 'live' ? 'live' : oc.kind === 'series' ? 'series' : 'vod';
        enterSection(sec);
        onAction(sec + '-cat', { getAttribute: function (n) {
          return n === 'data-id' ? (id || '') : null;
        } });
        return;
      }
      case 'opt-close': closeOptions(); return;
      case 'opt-primary': {
        var o1 = S.options; S.options = null;
        if (!o1) { render(); return; }
        onAction(o1.targetAct, { getAttribute: function (n) {
          return n === 'data-id' ? o1.id : n === 'data-kind' ? o1.kind : null;
        } });
        return;
      }
      case 'opt-fav': {
        var o2 = S.options; S.options = null;
        if (!o2) { render(); return; }
        var fit2 = o2.kind === 'series' ? findItem(S.seriesItems, o2.id, 'series_id')
          : o2.kind === 'live' ? findItem(S.liveItems, o2.id) : findItem(S.vodItems, o2.id);
        if (fit2) toggleFav(fit2, o2.kind);
        else {
          var fe = S.favs.filter(function (x) { return x.kind === o2.kind && String(x.id) === o2.id; })[0];
          if (fe) toggleFavEntry(fe);
          else render();
        }
        return;
      }
      case 'opt-guide': {
        var o3 = S.options; S.options = null;
        if (!o3) { render(); return; }
        var git = findItem(S.liveItems, o3.id);
        enterSection('live');
        if (git) {
          S.guideItem = git;
          S._focusKey = 'live-' + git.stream_id;
          render();
          loadEpg(git.stream_id);
        }
        return;
      }
      case 'player-back': goBack(); return;
      case 'player-retry':
      case 'player-toggle-ts': {
        if (!S.player) return;
        Player._setupKey = null;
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
    if (el.id === 'profile-name') { S.newProfileName = el.value; return; }
    if (el.id === 'global-search') {
      S.globalSearch = el.value;
      if (S._searchTimer) clearTimeout(S._searchTimer);
      S._searchTimer = setTimeout(function () {
        ensureSearchData(!!S.globalSearch.trim());
        refreshSearchResults();
      }, 300);
      return;
    }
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
          var lc = document.getElementById('live-channels');
          if (lc) lc.innerHTML = liveItemsHtml(visibleLiveItems());
          else itemsCol.innerHTML = liveItemsHtml(visibleLiveItems());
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
      var map = { search: 'search', busca: 'search', home: 'home', inicio: 'home', live: 'live', canais: 'live', 'ao-vivo': 'live', aovivo: 'live', football: 'live', futebol: 'live', sports: 'live', esportes: 'live', vod: 'vod', filmes: 'vod', series: 'series', fav: 'fav', favoritos: 'fav', settings: 'settings' };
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
        if (S.creds && S.screen !== 'mac' && S.screen !== 'blocked' && S.screen !== 'boot') {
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
        try {
          tizen.tvinputdevice.registerKeyBatch(['0', '1', '2', '3', '4', '5', '6', '7', '8', '9']);
        } catch (e3) {}
      }
    } catch (e) {}
    // Configurações salvas no aparelho.
    S.favs = []; // favoritos carregam ao escolher o perfil
    var rawBrand = storeGet(ACTIVATION_KEY);
    if (rawBrand) {
      try { S.brand = JSON.parse(rawBrand); } catch (e) { S.brand = null; }
    }
    resolveTheme();
    render();
    handlePreviewDeepLink();
    // Tela inicial: MAC + site. Consultar o estado NÃO começa os
    // 7 dias grátis — só o botão CONTINUAR começa (visionContinue).
    S.booting = false;
    setScreen('mac');
    window.NTVVision.getMac().then(function (res) {
      S.mac = res.mac;
      S.macSource = res.source;
      var cache = visionCache();
      if (cache && cache.mac === S.mac && cache.status) S.vision = cache;
      render();
      return refreshVisionStatus();
    }).catch(function () { render(); });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
