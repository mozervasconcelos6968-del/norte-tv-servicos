// Cliente do Norte Painel (Supabase) — portado do app Android
// Norte Vision (demonstração) (supabaseClient.js) para JS puro de web app Tizen.
//
// O app só precisa de UMA chamada (resolver o login); o fetch vai direto
// em /rest/v1/rpc/iptv_resolve_app_login com p_code = slug do app
// ('norte-max', js/config.js), com a anon key publicável do js/config.js.
// Enquanto a migração que libera o slug 'norte-max' no painel não é
// aplicada (migration-v45-norte-max-painel.sql), essa chamada devolve
// 0 linhas até para login válido; nesse caso caímos para a função
// antiga iptv_resolve_login, para o dono já conseguir testar na TV.
// Depois da migração, quem manda é o slug: login não liberado neste
// aplicativo volta blocked=true com blocked_reason e NÃO cai no
// fallback.
//
// Contrato do servidor (migration do painel):
//   iptv_resolve_login(p_login text) -> 0 ou 1 linha com:
//     found, reseller_id, client_name, dns, app_name, theme_id,
//     theme_colors (jsonb), logo_url, blocked
//   0 linhas = login não cadastrado; blocked=true = revendedor ou
//   cliente bloqueado (o app NÃO tenta o Xtream). A senha NÃO vem na
//   resposta: é validada ao vivo contra o Xtream, no login do app.

(function (global) {
  'use strict';

  function supabaseConfigured() {
    var c = global.NTV_CONFIG || {};
    return Boolean(c.SUPABASE_URL && c.SUPABASE_ANON_KEY);
  }

  // Resolve o login no painel. Retorna (Promise):
  //   { status: 'ok', data: {...} }        — login ativo, com DNS + marca
  //   { status: 'not_found' }              — 0 linhas (login não cadastrado)
  //   { status: 'blocked', data: {...} }   — blocked=true
  //   { status: 'not_configured' }         — sem URL/anon key
  // Rejeita com Error em falha de rede/HTTP (mensagem amigável).
  function resolveLogin(login) {
    // Uma nova tentativa em falha de rede/tempo esgotado: a TV pode
    // estar acordando a rede ao abrir o app.
    return resolveLoginOnce(login).catch(function (e) {
      if (e && e.message && e.message.indexOf('HTTP') !== -1) throw e;
      return new Promise(function (r) { setTimeout(r, 1200); })
        .then(function () { return resolveLoginOnce(login); });
    });
  }

  function resolveLoginOnce(login) {
    if (!supabaseConfigured()) return Promise.resolve({ status: 'not_configured' });
    var c = global.NTV_CONFIG;
    var slug = c.DEMO_SLUG || c.APP_SLUG || 'norte-max';
    return rpc(c, 'iptv_resolve_app_login', { p_code: slug, p_login: login })
      .then(function (rows) {
        if (Array.isArray(rows) && rows.length) return rows;
        // Slug ainda não liberado no painel (ou login inexistente):
        // tenta a resolução antiga, sem slug.
        return rpc(c, 'iptv_resolve_login', { p_login: login });
      })
      .then(function (rows) {
        if (!Array.isArray(rows) || rows.length === 0) return { status: 'not_found' };
        var row = rows[0];
        if (row.blocked) return { status: 'blocked', data: row };
        return { status: 'ok', data: row };
      });
  }

  function rpc(c, fn, body) {
    var url = c.SUPABASE_URL.replace(/\/+$/, '') + '/rest/v1/rpc/' + fn;
    var ctrl = null;
    var t = null;
    var opts = {
      method: 'POST',
      headers: {
        apikey: c.SUPABASE_ANON_KEY,
        Authorization: 'Bearer ' + c.SUPABASE_ANON_KEY,
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      body: JSON.stringify(body)
    };
    if (typeof AbortController !== 'undefined') {
      ctrl = new AbortController();
      opts.signal = ctrl.signal;
      t = setTimeout(function () { ctrl.abort(); }, 15000);
    }
    return fetch(url, opts).then(function (res) {
      if (t) clearTimeout(t);
      if (!res.ok) throw new Error('Falha ao falar com o painel (HTTP ' + res.status + ')');
      return res.json();
    }).catch(function (e) {
      if (t) clearTimeout(t);
      if (e && e.name === 'AbortError') throw new Error('Tempo esgotado — confira sua internet');
      if (e && e.message && e.message.indexOf('HTTP') === 0) throw e;
      throw new Error('Sem conexão com o painel — confira sua internet');
    });
  }

  global.NTVSupabase = {
    supabaseConfigured: supabaseConfigured,
    resolveLogin: resolveLogin
  };
})(window);
