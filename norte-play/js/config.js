// Configuração do painel do provedor (Supabase) — Norte Play.
//
// A URL e a anon key são as MESMAS do app Android (projeto Supabase
// painel). A anon key é uma chave PUBLICÁVEL: ela já vai embutida
// no APK do Android e só permite chamar a função pública
// iptv_resolve_login (resolver login -> DNS do provedor). Nenhuma senha,
// DNS ou login de cliente fica aqui — tudo é digitado na tela de login
// da TV e validado ao vivo contra o Xtream.

(function (global) {
  'use strict';
  global.NTV_CONFIG = {
    SUPABASE_URL: 'https://pqmozmtdzljyqgupyevn.supabase.co',
    SUPABASE_ANON_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InBxbW96bXRkemxqeXFndXB5ZXZuIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTY4NzgwMTUsImV4cCI6MjExMjQ1NDAxNX0.IwYG8i7w2eRERr46HL2ReGPhqKA_zhCu6iwIH-0ZqsQ',
    APP_VERSION: '1.0.7',
    APP_NAME: 'Norte Play'
  };
})(window);
