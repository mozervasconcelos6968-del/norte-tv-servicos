// Norte Vision — ativação por MAC (Samsung/LG).
//
// Fluxo combinado com o dono (18/12/2026):
//   1) Ao abrir, o app mostra o MAC da TV e o site
//      nortecoders.com.br/norte-vision para adicionar a lista.
//      Só mostrar o MAC NÃO começa o teste (device_status).
//   2) Ao apertar CONTINUAR (com ou sem lista, demonstração
//      inclusive), o app avisa o backend (app_continue) e é nesse
//      momento que começam os 7 dias grátis.
//   3) Sem lista cadastrada, entra na conta de demonstração
//      (conteúdo livre/legal). Com lista, entra na lista do cliente.
//   4) Teste/plano vencido: tela de bloqueio pedindo o plano anual
//      de R$ 12,99 no site, mostrando o MAC.
//
// Contrato do backend (Edge Function norte-vision, POST JSON):
//   { action: 'device_status', mac }            -> estado, sem
//                                                  começar o teste
//   { action: 'app_continue', mac }             -> registra o início
//                                                  do teste (1ª vez)
//                                                  e devolve a lista
//   Resposta: { ok, mac, status, trial_started, trial_until,
//               active_until, expires_at (ms), days_left, has_list,
//               demo, price_year, message,
//               list?: { server, username, password, m3u_url } }
//   status: 'new' (nunca apertou continuar) | 'trial' | 'active' |
//           'demo' (dentro do teste/ativo, sem lista) | 'blocked'
// A URL do backend fica num arquivo só: js/config.js (VISION_API_URL).

(function (global) {
  'use strict';

  var MAC_CACHE_KEY = '@nortevision:mac';
  var DEVICE_ID_KEY = '@nortevision:device-id';
  var DEVICE_SECRET_KEY = '@nortevision:device-secret';

  function storeGet(k) {
    try { return global.localStorage.getItem(k); } catch (e) { return null; }
  }
  function storeSet(k, v) {
    try { global.localStorage.setItem(k, v); } catch (e) {}
  }

  // Normaliza para AA:BB:CC:DD:EE:FF; devolve '' se não for um MAC.
  function normMac(v) {
    var h = String(v || '').replace(/[^0-9a-fA-F]/g, '').toUpperCase();
    if (h.length !== 12) return '';
    if (h === '000000000000' || h === 'FFFFFFFFFFFF') return '';
    return h.match(/.{2}/g).join(':');
  }

  // ---------- Fontes do MAC, em ordem ----------
  // Samsung: webapis.network.getMac() (privilégio público
  // http://developer.samsung.com/privilege/network no config.xml).
  function macFromSamsung() {
    try {
      if (global.webapis && webapis.network && webapis.network.getMac) {
        return normMac(webapis.network.getMac());
      }
    } catch (e) {}
    return '';
  }

  // Tizen SystemInfo: adaptador Wi-Fi/cabo (macAddress).
  function macFromSystemInfo() {
    return new Promise(function (resolve) {
      var done = false;
      function finish(mac) { if (!done) { done = true; resolve(mac || ''); } }
      try {
        if (!global.tizen || !tizen.systeminfo) { finish(''); return; }
        var props = ['WIFI_NETWORK', 'ETHERNET_NETWORK'];
        var idx = 0;
        var timer = setTimeout(function () { finish(''); }, 2500);
        function next() {
          if (idx >= props.length) { clearTimeout(timer); finish(''); return; }
          var prop = props[idx++];
          try {
            tizen.systeminfo.getPropertyValue(prop, function (info) {
              var mac = normMac(info && info.macAddress);
              if (mac) { clearTimeout(timer); finish(mac); }
              else next();
            }, function () { next(); });
          } catch (e) { next(); }
        }
        next();
      } catch (e) { finish(''); }
    });
  }

  // LG webOS: a LG não oferece API oficial de MAC para aplicativos.
  // Tentamos o serviço de conexão da TV (getinfo devolve wired/wifi
  // com macAddress); se a TV recusar, cai no identificador estável
  // abaixo. Precisa confirmar numa LG real.
  function macFromLg() {
    return new Promise(function (resolve) {
      var done = false;
      function finish(mac) { if (!done) { done = true; resolve(mac || ''); } }
      var timer = setTimeout(function () { finish(''); }, 2500);
      function parse(res) {
        clearTimeout(timer);
        try {
          var wired = res && res.wired, wifi = res && res.wifi;
          var pick = null;
          if (wired && wired.state === 'connected') pick = wired;
          else if (wifi && wifi.state === 'connected') pick = wifi;
          else pick = wired || wifi;
          finish(normMac(pick && pick.macAddress) ||
                 normMac(wired && wired.macAddress) ||
                 normMac(wifi && wifi.macAddress));
        } catch (e) { finish(''); }
      }
      try {
        if (global.webOS && webOS.service && webOS.service.request) {
          webOS.service.request('luna://com.webos.service.connectionmanager', {
            method: 'getinfo',
            parameters: {},
            onSuccess: parse,
            onFailure: function () { clearTimeout(timer); finish(''); }
          });
          return;
        }
        if (typeof global.PalmServiceBridge !== 'undefined') {
          var bridge = new global.PalmServiceBridge();
          bridge.onservicecallback = function (msg) {
            try { parse(JSON.parse(msg)); } catch (e) { clearTimeout(timer); finish(''); }
          };
          bridge.call('luna://com.webos.service.connectionmanager/getinfo', '{}');
          return;
        }
        clearTimeout(timer);
        finish('');
      } catch (e) { clearTimeout(timer); finish(''); }
    });
  }

  // Reserva: identificador estável deste aparelho/instalação, no
  // formato de MAC (endereço local). Só é usado quando a TV não
  // entrega o MAC de verdade (ex.: LG sem API). Fica salvo, então é
  // sempre o mesmo neste aparelho enquanto o app estiver instalado.
  function fallbackDeviceId() {
    var saved = normMac(storeGet(DEVICE_ID_KEY));
    if (saved) return saved;
    var bytes = [];
    for (var i = 0; i < 6; i++) bytes.push(Math.floor(Math.random() * 256));
    bytes[0] = (bytes[0] & 0xFE) | 0x02; // local, unicast
    var mac = bytes.map(function (b) {
      return ('0' + b.toString(16)).slice(-2).toUpperCase();
    }).join(':');
    storeSet(DEVICE_ID_KEY, mac);
    return mac;
  }

  // MAC desta TV: fonte real primeiro; se a API falhar nesta
  // abertura, usa o último MAC real conhecido; por último, o
  // identificador estável. Devolve { mac, source }.
  function getMac() {
    var samsung = macFromSamsung();
    if (samsung) {
      storeSet(MAC_CACHE_KEY, samsung);
      return Promise.resolve({ mac: samsung, source: 'tv' });
    }
    return macFromSystemInfo().then(function (mac) {
      if (mac) { storeSet(MAC_CACHE_KEY, mac); return { mac: mac, source: 'tv' }; }
      return macFromLg();
    }).then(function (res) {
      if (res && res.mac) return res;
      var lg = typeof res === 'string' ? res : '';
      if (lg) { storeSet(MAC_CACHE_KEY, lg); return { mac: lg, source: 'tv' }; }
      var cached = normMac(storeGet(MAC_CACHE_KEY));
      if (cached) return { mac: cached, source: 'cache' };
      return { mac: fallbackDeviceId(), source: 'aparelho' };
    });
  }

  // Segredo deste aparelho/instalação: prova ao servidor que quem
  // pede é o próprio aplicativo desta TV. Só com ele o servidor
  // entrega o código-chave (XXXX-XXXX) que aparece na tela e abre a
  // área "Gerenciar minha TV" no site. Fica salvo no aparelho.
  function deviceSecret() {
    var saved = storeGet(DEVICE_SECRET_KEY);
    if (saved && saved.length >= 32) return saved;
    var hex = '';
    try {
      var bytes = new Uint8Array(32);
      (global.crypto || window.crypto).getRandomValues(bytes);
      for (var i = 0; i < bytes.length; i++) hex += ('0' + bytes[i].toString(16)).slice(-2);
    } catch (e) {
      for (var j = 0; j < 64; j++) hex += '0123456789abcdef'[Math.floor(Math.random() * 16)];
    }
    storeSet(DEVICE_SECRET_KEY, hex);
    return hex;
  }

  // ---------- Backend ----------
  function api(action, mac) {
    var c = global.NTV_CONFIG || {};
    var url = String(c.VISION_API_URL || '').replace(/\/+$/, '');
    if (!url) return Promise.reject(new Error('Servidor de ativação não configurado neste aplicativo.'));
    var headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
    if (c.VISION_API_KEY) {
      headers.apikey = c.VISION_API_KEY;
      headers.Authorization = 'Bearer ' + c.VISION_API_KEY;
    }
    var opts = {
      method: 'POST',
      headers: headers,
      body: JSON.stringify({ action: action, mac: mac, device_secret: deviceSecret() })
    };
    var ctrl = null, timer = null;
    if (typeof AbortController !== 'undefined') {
      ctrl = new AbortController();
      opts.signal = ctrl.signal;
      timer = setTimeout(function () { ctrl.abort(); }, 15000);
    }
    return fetch(url, opts).then(function (res) {
      if (timer) clearTimeout(timer);
      return res.text().then(function (txt) {
        var data = null;
        try { data = JSON.parse(txt); } catch (e) {}
        if (!res.ok || !data || data.ok === false) {
          throw new Error((data && data.error) ||
            'O servidor de ativação respondeu com erro (HTTP ' + res.status + '). Tente de novo.');
        }
        return data;
      });
    }).catch(function (e) {
      if (timer) clearTimeout(timer);
      if (e && e.name === 'AbortError') {
        throw new Error('Tempo esgotado ao falar com o servidor de ativação — confira sua internet e tente de novo.');
      }
      if (e && e.message && /servidor de ativação/i.test(e.message)) throw e;
      throw new Error('Sem conexão com o servidor de ativação — confira sua internet e tente de novo.');
    });
  }

  global.NTVVision = {
    normMac: normMac,
    getMac: getMac,
    // Só consulta: NÃO começa os 7 dias grátis.
    deviceStatus: function (mac) { return api('device_status', mac); },
    // A pessoa apertou CONTINUAR: registra o início do teste
    // (na primeira vez) e devolve estado + lista associada.
    appContinue: function (mac) { return api('app_continue', mac); }
  };
})(window);
