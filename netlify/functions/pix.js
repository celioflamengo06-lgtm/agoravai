const https = require('https');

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

// Busca recursivamente um campo em um objeto aninhado
function buscarCampo(obj, campos) {
  if (!obj || typeof obj !== 'object') return null;
  for (const campo of campos) {
    if (obj[campo]) return obj[campo];
  }
  for (const key of Object.keys(obj)) {
    if (typeof obj[key] === 'object') {
      const found = buscarCampo(obj[key], campos);
      if (found) return found;
    }
  }
  return null;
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

    const body = JSON.stringify({
      payment_method: 'pix',
      amount: 85,
      description: 'Livro falante',
      customer: {
        name: nome,
        document: { type: 'cpf', number: cpfLimpo }
      }
    });

    const result = await requestPost(
      'https://api.slimmpay.com.br/v1/payment-transaction/create',
      { Authorization: `Basic ${basicToken}` },
      body
    );

    console.log('[PIX] Status:', result.status);
    console.log('[PIX] Body:', result.text.slice(0, 1000));

    let parsed;
    try {
      parsed = JSON.parse(result.text);
    } catch (e) {
      return { statusCode: 502, headers, body: JSON.stringify({ message: 'Resposta invalida da Slimmpay.' }) };
    }

    if (result.status < 200 || result.status >= 300) {
      const msg = parsed.message || parsed.error || ('Erro HTTP ' + result.status);
      return { statusCode: 502, headers, body: JSON.stringify({ message: msg }) };
    }

    // Busca o qr_code_text em qualquer campo da resposta
    const pixCopyPaste = buscarCampo(parsed, [
      'qr_code_text', 'pix_copy_paste', 'copy_paste', 'emv',
      'brcode', 'qrCodeText', 'qr_code', 'qrcode', 'code'
    ]);

    // Busca o id da transação
    const txId = buscarCampo(parsed, ['id', 'Id', 'transaction_id', 'transactionId']);

    if (!pixCopyPaste) {
      console.error('[PIX] QR code nao encontrado. Body completo:', JSON.stringify(parsed));
      return { statusCode: 200, headers, body: JSON.stringify({ message: 'PIX gerado mas codigo QR nao encontrado.' }) };
    }

    const resposta = {
      id: txId,
      status: parsed.status || parsed.Status || 'PENDING',
      qr_code_text: pixCopyPaste,
      qr_code: `https://quickchart.io/qr?text=${encodeURIComponent(pixCopyPaste)}&size=190&margin=1`
    };

    console.log('[PIX] Resposta normalizada:', JSON.stringify(resposta));

    return { statusCode: 200, headers, body: JSON.stringify(resposta) };

  } catch (err) {
    console.error('[PIX] Erro:', err.message);
    return { statusCode: 502, headers, body: JSON.stringify({ message: 'Erro ao gerar PIX: ' + err.message }) };
  }
};
