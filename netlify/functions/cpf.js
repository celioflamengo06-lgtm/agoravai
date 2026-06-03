const https = require('https');

function requestGet(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, {
      timeout: 10000,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        'Accept': 'application/json'
      }
    }, (res) => {
      // Seguir redirects
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        resolve(requestGet(res.headers.location));
        return;
      }
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, text: data }));
    });
    req.on('timeout', () => { req.destroy(); reject(new Error('Timeout')); });
    req.on('error', reject);
  });
}

exports.handler = async (event) => {
  const headers = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Content-Type': 'application/json'
  };

  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 200, headers, body: '' };
  }

  if (event.httpMethod !== 'GET') {
    return { statusCode: 405, headers, body: JSON.stringify({ success: false, erro: 'Método não permitido.' }) };
  }

  const params = event.queryStringParameters || {};
  const cpfLimpo = (params.cpf || '').replace(/\D/g, '');

  if (cpfLimpo.length !== 11) {
    return { statusCode: 400, headers, body: JSON.stringify({ success: false, erro: 'CPF inválido.' }) };
  }

  const token = process.env.CPF_API_TOKEN;
  if (!token) {
    return { statusCode: 502, headers, body: JSON.stringify({ success: false, erro: 'Token não configurado.' }) };
  }

  try {
    const url = `https://magmadatahub.com/api.php?token=${token}&cpf=${cpfLimpo}`;
    const result = await requestGet(url);

    console.log('[CPF] Status:', result.status, 'Body:', result.text.slice(0, 300));

    if (result.status !== 200) {
      console.error('[CPF] Erro HTTP:', result.status, result.text.slice(0, 200));
      return { statusCode: 502, headers, body: JSON.stringify({ success: false, erro: 'Erro na base externa: ' + result.status }) };
    }

    let data;
    try {
      data = JSON.parse(result.text);
    } catch (e) {
      console.error('[CPF] JSON inválido:', result.text.slice(0, 300));
      return { statusCode: 502, headers, body: JSON.stringify({ success: false, erro: 'Resposta inválida da API.' }) };
    }

    return { statusCode: 200, headers, body: JSON.stringify(data) };

  } catch (err) {
    console.error('[CPF] Erro:', err.message);
    return { statusCode: 502, headers, body: JSON.stringify({ success: false, erro: 'Erro: ' + err.message }) };
  }
};
