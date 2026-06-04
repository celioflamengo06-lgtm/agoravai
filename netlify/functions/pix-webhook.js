const { createClient } = require('@supabase/supabase-js');
const { isPaidStatus, parseWebhookPayload } = require('./pixShared');

let supabase = null;
if (process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_KEY) {
  supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);
}

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, body: 'Metodo nao permitido' };
  }

  try {
    const info = parseWebhookPayload(event.body || '{}');
    console.log('[PIX-WEBHOOK] Payload:', (event.body || '').slice(0, 500));

    if (!info) {
      return { statusCode: 200, body: 'OK' };
    }

    const paid = isPaidStatus(info.status);
    console.log('[PIX-WEBHOOK] id:', info.id, 'status:', info.status, 'paid:', paid);

    if (supabase) {
      const status = info.status || (paid ? 'PAID' : 'PENDING');
      const { data: rows } = await supabase
        .from('pagamentos')
        .update({ status })
        .eq('gotham_id', info.id)
        .select('id');

      if (!rows || rows.length === 0) {
        await supabase.from('pagamentos').insert({
          gotham_id: info.id,
          status,
          valor: 85,
        });
      }
    }

    return { statusCode: 200, body: 'OK' };
  } catch (err) {
    console.error('[PIX-WEBHOOK] Erro:', err.message);
    return { statusCode: 200, body: 'OK' };
  }
};
