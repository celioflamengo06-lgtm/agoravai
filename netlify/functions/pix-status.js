const { createClient } = require('@supabase/supabase-js');
const { isPaidStatus } = require('./pixShared');

let supabase = null;
if (process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_KEY) {
  supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);
}

exports.handler = async (event) => {
  const headers = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Content-Type': 'application/json',
  };

  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 200, headers, body: '' };
  }

  if (event.httpMethod !== 'GET') {
    return { statusCode: 405, headers, body: JSON.stringify({ message: 'Metodo nao permitido.' }) };
  }

  const params = event.queryStringParameters || {};
  const id = (params.id || '').trim();

  if (!id) {
    return { statusCode: 400, headers, body: JSON.stringify({ message: 'ID obrigatorio.' }) };
  }

  if (!supabase) {
    return { statusCode: 200, headers, body: JSON.stringify({ id, status: 'PENDING', paid: false }) };
  }

  try {
    const { data, error } = await supabase
      .from('pagamentos')
      .select('status')
      .eq('gotham_id', id)
      .maybeSingle();

    if (error) {
      console.error('[PIX-STATUS] Erro:', error.message);
      return { statusCode: 200, headers, body: JSON.stringify({ id, status: 'PENDING', paid: false }) };
    }

    const status = data?.status || 'PENDING';
    const paid = isPaidStatus(status);

    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({ id, status, paid }),
    };
  } catch (err) {
    console.error('[PIX-STATUS] Erro:', err.message);
    return { statusCode: 200, headers, body: JSON.stringify({ id, status: 'PENDING', paid: false }) };
  }
};
