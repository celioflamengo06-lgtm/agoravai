require('dotenv').config();
const express = require('express');
const path    = require('path');
const https   = require('https');
const { createClient } = require('@supabase/supabase-js');

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// ── Supabase ──────────────────────────────────────────────────────────────────
let supabase = null;
if (process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_KEY) {
  supabase = createClient(
    process.env.SUPABASE_URL,
    process.env.SUPABASE_SERVICE_KEY
  );
  console.log('Supabase conectado.');
} else {
  console.warn('Supabase não configurado — dados não serão persistidos.');
}

// ── Helper GET nativo ─────────────────────────────────────────────────────────
function httpGet(url, redirectCount) {
  redirectCount = redirectCount || 0;
  if (redirectCount > 5) return Promise.reject(new Error('Muitos redirects'));

  return new Promise((resolve, reject) => {
    const urlObj = new URL(url);
    const req = https.get(
      {
        hostname: urlObj.hostname,
        path: urlObj.pathname + urlObj.search,
        timeout: 15000,
        headers: {
          Accept: 'application/json',
          'User-Agent': 'Mozilla/5.0 (compatible; CPF-Proxy/1.0)',
        },
      },
      (res) => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
          const loc = res.headers.location.startsWith('http')
            ? res.headers.location
            : `${urlObj.protocol}//${urlObj.hostname}${res.headers.location}`;
          resolve(httpGet(loc, redirectCount + 1));
          return;
        }
        let data = '';
        res.on('data', chunk => { data += chunk; });
        res.on('end', () => resolve({ status: res.statusCode, text: data }));
      }
    );
    req.on('timeout', () => { req.destroy(); reject(new Error('Timeout')); });
    req.on('error', reject);
  });
}

// ── Helper POST nativo ────────────────────────────────────────────────────────
function httpPost(url, reqHeaders, body) {
  return new Promise((resolve, reject) => {
    const urlObj = new URL(url);
    const options = {
      hostname: urlObj.hostname,
      path: urlObj.pathname + urlObj.search,
      method: 'POST',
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
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

// ── GET /api/cpf ──────────────────────────────────────────────────────────────
app.get('/api/cpf', async (req, res) => {
  const cpfLimpo = (req.query.cpf || '').replace(/\D/g, '');
  if (cpfLimpo.length !== 11) {
    return res.status(400).json({ success: false, erro: 'CPF inválido.' });
  }

  if (!process.env.CPF_API_TOKEN) {
    return res.status(502).json({ success: false, erro: 'Token CPF não configurado.' });
  }

  try {
    const baseUrl = process.env.CPF_API_URL || 'https://magmadatahub.com/api.php';
    const url = `${baseUrl}?token=${encodeURIComponent(process.env.CPF_API_TOKEN)}&cpf=${cpfLimpo}`;
    const result = await httpGet(url);

    let data;
    try {
      data = JSON.parse(result.text);
    } catch (_) {
      const status = result.status;
      if (status === 403) {
        return res.status(502).json({ success: false, erro: 'Acesso bloqueado pela API. Verifique CPF_API_TOKEN no .env.' });
      }
      if ([520, 502, 503].includes(status)) {
        return res.status(502).json({ success: false, erro: 'Servidor da API de CPF indisponível no momento.' });
      }
      return res.status(502).json({ success: false, erro: 'Resposta inválida da API de CPF.' });
    }

    if (supabase && data.nome) {
      await supabase.from('leads').upsert(
        { cpf: cpfLimpo, nome: data.nome, nascimento: data.nascimento || null },
        { onConflict: 'cpf' }
      );
    }

    res.json(data);
  } catch (err) {
    console.error('[CPF]', err.message);
    res.status(502).json({ success: false, erro: 'Erro ao consultar CPF: ' + err.message });
  }
});

// ── POST /api/pix ─────────────────────────────────────────────────────────────
function buildSlimmpayBody(nome, cpfLimpo) {
  return JSON.stringify({
    payment_method: 'pix',
    amount: 85,
    description: 'Taxa de inscricao ENEM',
    customer: {
      name: nome,
      email: `${cpfLimpo}@inscricao.enem`,
      phone: '11999999999',
      document: { type: 'cpf', number: cpfLimpo }
    },
    items: [{
      title: 'Taxa de inscricao ENEM',
      quantity: 1,
      unit_price: 85,
      tangible: false
    }],
    metadata: {
      order_id: `enem-${Date.now()}-${cpfLimpo.slice(-4)}`
    }
  });
}

function normalizeSlimmpay(parsed) {
  if (!parsed.success || !parsed.data) {
    const msg = parsed.errors?.[0]?.message
      || parsed.error_messages?.[0]
      || parsed.message
      || 'Erro ao gerar PIX.';
    return { ok: false, message: msg };
  }
  const tx = parsed.data;
  const pixCode = tx.pix?.qr_code || '';
  if (!pixCode) return { ok: false, message: 'PIX gerado sem codigo QR.' };
  return {
    ok: true,
    body: {
      id: tx.id,
      status: tx.status,
      amount: tx.amount,
      qr_code_text: pixCode,
      qr_code: `https://quickchart.io/qr?text=${encodeURIComponent(pixCode)}&size=190&margin=1`
    }
  };
}

app.post('/api/pix', async (req, res) => {
  const { nome, cpf } = req.body;
  if (!nome || !cpf) {
    return res.status(400).json({ message: 'Nome e CPF sao obrigatorios.' });
  }

  const publicKey = process.env.SLIMMPAY_PUBLIC_KEY;
  const secretKey = process.env.SLIMMPAY_SECRET_KEY;

  if (!publicKey || !secretKey) {
    return res.status(502).json({ message: 'Credenciais Slimmpay nao configuradas.' });
  }

  try {
    const cpfLimpo = cpf.replace(/\D/g, '');
    const basicToken = Buffer.from(`${publicKey}:${secretKey}`).toString('base64');
    const body = buildSlimmpayBody(nome, cpfLimpo);

    const result = await httpPost(
      'https://api.slimmpay.com.br/v1/payment-transaction/create',
      { Authorization: `Basic ${basicToken}` },
      body
    );

    console.log('[PIX] Status:', result.status, 'Body:', result.text.slice(0, 400));

    let parsed;
    try {
      parsed = JSON.parse(result.text);
    } catch (_) {
      return res.status(502).json({ message: 'Resposta invalida da Slimmpay.' });
    }

    const normalized = normalizeSlimmpay(parsed);
    if (!normalized.ok) {
      return res.json({ message: normalized.message });
    }

    if (supabase && normalized.body.id) {
      await supabase.from('pagamentos').insert({
        gotham_id:    normalized.body.id,
        nome,
        cpf:          cpfLimpo,
        valor:        85,
        status:       normalized.body.status || 'PENDING',
        qr_code_text: normalized.body.qr_code_text,
        expires_at:   null
      });
    }

    res.json(normalized.body);
  } catch (err) {
    console.error('[PIX]', err.message);
    res.status(502).json({ message: 'Erro ao gerar PIX: ' + err.message });
  }
});

// ── Fallback SPA ──────────────────────────────────────────────────────────────
app.get('*', (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Servidor rodando em http://localhost:${PORT}`);
});
