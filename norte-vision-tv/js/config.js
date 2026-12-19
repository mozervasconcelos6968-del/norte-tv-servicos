// Configuração do Norte Vision (Samsung/LG) — arquivo ÚNICO de
// configuração: URL do backend de ativação, site, preço e conta de
// demonstração ficam só aqui.
//
// Ativação é por MAC (sem tela de login): o app consulta o backend
// ao abrir (device_status, sem começar o teste) e avisa quando a
// pessoa aperta CONTINUAR (app_continue), que é quando começam os
// 7 dias grátis. Contrato completo em js/vision.js.
//
// A conta de demonstração (conteúdo livre/legal, a mesma usada nas
// lojas) só entra quando o MAC não tem lista cadastrada. Se o
// backend passar a entregar a lista de demonstração na resposta,
// ela tem preferência e a conta abaixo deixa de ser usada — o ideal
// é tirar a senha de demonstração do pacote antes do envio às lojas.
// A anon key do painel é publicável (já vai nos outros apps) e só
// resolve o servidor da conta de demonstração.

(function (global) {
  'use strict';
  global.NTV_CONFIG = {
    APP_NAME: 'Norte Vision',
    APP_SLUG: 'norte-vision',
    APP_VERSION: '1.0.1',

    // Backend de ativação por MAC (Edge Function norte-vision).
    VISION_API_URL: 'https://rnmljmkcwhhxkdancdbh.supabase.co/functions/v1/norte-vision',
    // Preencher só se a função for publicada com verificação de JWT
    // (anon key publicável do projeto). Vazio = função pública.
    VISION_API_KEY: '',

    // Site para adicionar a lista / comprar o plano anual.
    VISION_SITE: 'nortecoders.com.br/norte-vision',
    PRICE_YEAR: 'R$ 12,99',

    // Conta de demonstração (sem lista cadastrada).
    DEMO_USERNAME: 'demo.samsung',
    DEMO_PASSWORD: 'samsung2026',
    DEMO_SLUG: 'norte-max',

    // Painel que resolve o servidor da conta de demonstração.
    SUPABASE_URL: 'https://pqmozmtdzljyqgupyevn.supabase.co',
    SUPABASE_ANON_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InBxbW96bXRkemxqeXFndXB5ZXZuIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTY4NzgwMTUsImV4cCI6MjExMjQ1NDAxNX0.IwYG8i7w2eRERr46HL2ReGPhqKA_zhCu6iwIH-0ZqsQ'
  };
})(window);
