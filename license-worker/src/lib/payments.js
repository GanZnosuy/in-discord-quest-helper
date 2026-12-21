/**
 * Phone notification parser for Vietnamese ZaloPay & banking apps (via Android SmsForwarder).
 */
import { extractOrderCode } from './http.js';

const INCOMING_RE = /(?:nhận\s*được|đã\s*nhận|cộng\s*tiền|chuyển\s*khoản\s*đến|tiền\s*vào|biến\s*động\s*\+|gd\s*:\s*\+)/i;
const OUTGOING_RE = /(?:chuyển\s*tiền\s*đi|bạn\s*đã\s*chuyển|đã\s*thanh\s*toán|thanh\s*toán\s*thành\s*công|rút\s*tiền|trừ\s*tiền)/i;

/**
 * Extracts VND integer amount from Vietnamese currency strings:
 * "+149.000đ", "149,000 VND", "29.000 d", "GD: +69,000đ", "149000đ"
 */
export function extractVndAmount(text) {
  const s = String(text || '');
  const patterns = [
    /\+\s*([0-9]{1,3}(?:[.,][0-9]{3})+)\s*(?:đ|d|vnd|vnđ)?/i,
    /\+\s*([0-9]{4,9})\s*(?:đ|d|vnd|vnđ)?/i,
    /(?:nhận\s*được|cộng|số\s*tiền|amount)[:\s]*([0-9]{1,3}(?:[.,][0-9]{3})+)\s*(?:đ|d|vnd|vnđ)?/i,
    /([0-9]{1,3}(?:[.,][0-9]{3})+)\s*(?:đ|vnd|vnđ)/i,
    /([0-9]{4,9})\s*(?:đ|vnd|vnđ)/i,
  ];
  for (const re of patterns) {
    const m = s.match(re);
    if (m && m[1]) {
      const val = Number(m[1].replace(/[.,]/g, ''));
      if (Number.isFinite(val) && val >= 1000 && val <= 100_000_000) {
        return val;
      }
    }
  }
  return 0;
}

export function parsePhoneNotification({ app = '', title = '', text = '' } = {}) {
  const combined = `${String(title || '').trim()} ${String(text || '').trim()}`.trim();
  const hasIncomingSignal = INCOMING_RE.test(combined) || /\+\s*[0-9]{1,3}(?:[.,][0-9]{3})+/.test(combined) || /\+\s*[0-9]{4,9}/.test(combined);
  const hasOutgoingSignal = OUTGOING_RE.test(combined) || /(?:^|\s)-\s*[0-9]{1,3}(?:[.,][0-9]{3})+/.test(combined);
  const isIncoming = hasIncomingSignal && !(hasOutgoingSignal && !/nhận\s*được|\+\s*[0-9]/i.test(combined));
  const amount = extractVndAmount(combined);
  const orderCode = extractOrderCode(combined);
  return {
    app: String(app || '').trim().slice(0, 80),
    isIncoming,
    amount,
    orderCode,
    combined,
  };
}
