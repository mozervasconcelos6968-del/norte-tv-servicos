// Registro do PWA + aviso de instalação (Android e iPhone).
(function () {
  'use strict';
  if ('serviceWorker' in navigator) {
    // Atualização forçada: o sw.js era registrado como ?v=3 e o
    // servidor cacheava o arquivo por 4h, então o PWA instalado
    // ficava preso na versão velha. Agora registra a versão nova
    // sem cache HTTP, pede update ao abrir/voltar para o app e
    // recarrega uma vez quando o service worker novo assume.
    var reloading = false;
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (reloading) return;
      reloading = true;
      window.location.reload();
    });
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('sw.js?v=6', { updateViaCache: 'none' })
        .then(function (reg) {
          reg.update().catch(function () {});
          document.addEventListener('visibilitychange', function () {
            if (!document.hidden) reg.update().catch(function () {});
          });
        }).catch(function () {});
    });
  }

  var standalone = window.matchMedia('(display-mode: standalone)').matches ||
    window.navigator.standalone === true;
  if (standalone) return;
  if (localStorage.getItem('@norteplay:install-hint-off')) return;

  var hint = document.getElementById('install-hint');
  if (!hint) return;
  var isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
  var deferred = null;

  function show(html) {
    hint.innerHTML = html +
      '<button id="install-close" aria-label="Fechar">✕</button>';
    hint.hidden = false;
    document.getElementById('install-close').addEventListener('click', function () {
      hint.hidden = true;
      try { localStorage.setItem('@norteplay:install-hint-off', '1'); } catch (e) {}
    });
  }

  window.addEventListener('beforeinstallprompt', function (ev) {
    ev.preventDefault();
    deferred = ev;
    show('<span>Instale o <b>Norte Play</b> na tela de início:</span>' +
      '<button id="install-btn">Instalar</button>');
    document.getElementById('install-btn').addEventListener('click', function () {
      hint.hidden = true;
      deferred.prompt();
    });
  });

  if (isIOS) {
    setTimeout(function () {
      if (hint.hidden) {
        show('<span>Para instalar: toque em <b>Compartilhar</b> e depois em ' +
          '<b>Adicionar à Tela de Início</b>.</span>');
      }
    }, 2500);
  }
})();
