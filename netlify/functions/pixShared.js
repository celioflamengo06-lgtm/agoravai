const PAID_STATUSES = new Set([
  'PAID', 'APPROVED', 'CONFIRMED', 'COMPLETED', 'SETTLED', 'SUCCESS', 'SUCCEEDED', 'PAID_OUT'
]);

function isPaidStatus(status) {
  if (!status) return false;
  const s = String(status).toUpperCase().replace(/\s+/g, '_');
  if (PAID_STATUSES.has(s)) return true;
  if (s.includes('PAID') && !s.includes('UNPAID') && !s.includes('NOT_PAID')) return true;
  return s === 'APPROVED' || s === 'CONFIRMED' || s === 'COMPLETED';
}

function parseWebhookPayload(raw) {
  let data = raw;
  if (typeof raw === 'string') {
    try {
      data = JSON.parse(raw);
    } catch (_) {
      return null;
    }
  }
  if (!data || typeof data !== 'object') return null;

  const root = data.data || data;
  const inner = root.data || root;
  const id = inner.id || inner.uuid || inner.transaction_id || inner.payment_id || root.id || data.id;
  const status = inner.status || root.status || data.status;

  if (!id) return null;
  return { id: String(id), status: status ? String(status) : '' };
}

function getPostbackUrl() {
  const siteUrl = (process.env.URL || process.env.SITE_URL || '').replace(/\/$/, '');
  return siteUrl ? `${siteUrl}/api/pix-webhook` : '';
}

module.exports = { isPaidStatus, parseWebhookPayload, getPostbackUrl };
