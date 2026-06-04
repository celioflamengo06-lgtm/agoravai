const https = require('https');
const { createClient } = require('@supabase/supabase-js');
const { getPostbackUrl } = require('./pixShared');

let supabase = null;
if (process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_KEY) {
  supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);
}

function requestPost(url, reqHeaders, body) {
  return new Promise((resolve, reject) => {
    const urlObj = new URL(url);
    const options = {
      hostname: urlObj.hostname,
      path: urlObj.pathname + urlObj.search,
      method: 'POST',
      timeout: 20000,
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        'Content-Length': Buffer.byteLength(body),
        ...reqHeaders
      }
    };
    const req = https.request(options, (res) => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, text: data }));
    });
    req.on('timeout', () => { req.destroy(); reject(new Error('Timeout')); });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

function buildSlimmpayBody(nome, cpfLimpo) {
  const payload = {
    payment_method: 'pix',
    amount: 8500,
    description: 'Livro falante',
    customer: {
      name: nome,
      email: `${cpfLimpo}@inscricao.enem`,
      phone: '11999999999',
      document: { type: 'cpf', number: cpfLimpo }
    },
    items: [{
      title: 'Livro falante',
      quantity: 1,
      unit_price: 8500,
      tangible: false
    }],
    metadata: {
      order_id: `enem-${Date.now()}-${cpfLimpo.slice(-4)}`
    }
  };

  const postbackUrl = getPostbackUrl();
  if (postbackUrl) payload.postback_url = postbackUrl;

  return JSON.stringify(payload);
}

function parseSlimmpayError(parsed, status) {
  if (parsed.errors && parsed.errors.length) {
    return parsed.errors.map(e => e.message).join(' ');
  }
  if (parsed.error_messages && parsed.error_messages.length) {
    return parsed.error_messages.join(' ');
  }
  if (parsed.errors && typeof parsed.errors === 'object') {
    const msgs = Object.values(parsed.errors).flat();
    if (msgs.length) return msgs.join(' ');
  }
  return parsed.message || parsed.title || `Erro ao gerar PIX (HTTP ${status}).`;
}

function normalizeSlimmpay(parsed) {
  if (!parsed.success || !parsed.data) {
    return { ok: false, message: parseSlimmpayError(parsed, 400) };
  }

  const tx = parsed.data;
  const pixCode = tx.pix && tx.pix.qr_code ? tx.pix.qr_code : '';

  if (!pixCode) {
    return { ok: false, message: 'PIX gerado sem codigo QR.' };
  }

  return {
    ok: true,
    body: {
      id: tx.id,
      status: tx.status,
      amount: tx.amount / 100,
      qr_code_text: pixCode,
      qr_code: `https://quickchart.io/qr?text=${encodeURIComponent(pixCode)}&size=190&margin=1`
    }
  };
}

exports.handler = async (event) => {
  const headers = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Content-Type': 'application/json'
  };

  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 200, headers, body: '' };
  }

  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, headers, body: JSON.stringify({ message: 'Metodo nao permitido.' }) };
  }

  const publicKey = process.env.SLIMMPAY_PUBLIC_KEY;
  const secretKey = process.env.SLIMMPAY_SECRET_KEY;

  if (!publicKey || !secretKey) {
    return { statusCode: 502, headers, body: JSON.stringify({ message: 'Credenciais Slimmpay nao configuradas.' }) };
  }

  let nome, cpf;
  try {
    const parsed = JSON.parse(event.body || '{}');
    nome = parsed.nome;
    cpf = parsed.cpf;
  } catch (e) {
    return { statusCode: 400, headers, body: JSON.stringify({ message: 'Body invalido.' }) };
  }

  if (!nome || !cpf) {
    return { statusCode: 400, headers, body: JSON.stringify({ message: 'Nome e CPF sao obrigatorios.' }) };
  }

  try {
    const cpfLimpo = cpf.replace(/\D/g, '');
    const basicToken = Buffer.from(`${publicKey}:${secretKey}`).toString('base64');
    const body = buildSlimmpayBody(nome, cpfLimpo);

    const result = await requestPost(
      'https://api.slimmpay.com.br/v1/payment-transaction/create',
      { Authorization: `Basic ${basicToken}` },
      body
    );

    console.log('[PIX] Status:', result.status, 'Body:', result.text.slice(0, 400));

    let parsed;
    try {
      parsed = JSON.parse(result.text);
    } catch (e) {
      return { statusCode: 502, headers, body: JSON.stringify({ message: 'Resposta invalida da Slimmpay.' }) };
    }

    const normalized = normalizeSlimmpay(parsed);
    if (!normalized.ok) {
      return { statusCode: 200, headers, body: JSON.stringify({ message: normalized.message }) };
    }

    if (supabase && normalized.body.id) {
      await supabase.from('pagamentos').insert({
        gotham_id: normalized.body.id,
        nome,
        cpf: cpfLimpo,
        valor: 85,
        status: normalized.body.status || 'PENDING',
        qr_code_text: normalized.body.qr_code_text,
        expires_at: null
      });
    }

    return { statusCode: 200, headers, body: JSON.stringify(normalized.body) };

  } catch (err) {
    console.error('[PIX] Erro:', err.message);
    return { statusCode: 502, headers, body: JSON.stringify({ message: 'Erro ao gerar PIX: ' + err.message }) };
  }
};
