// Purchase dates use a fixed UTC+8 offset, independent of the browser timezone.
const OFFSET_MS = 8 * 60 * 60 * 1000;
const MAX_MS = Date.parse('9999-12-31T15:59:59.999Z');
const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function isoFromMillis(value) {
  if (!Number.isSafeInteger(value) || value < 0 || value > MAX_MS) throw new RangeError('Invalid purchase date');
  return new Date(value).toISOString();
}

export function normalizePurchasedAt(value) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string' || !ISO_DATE.test(value)) throw new RangeError('Invalid purchase date');
  const iso = isoFromMillis(Date.parse(value));
  if (iso !== value) throw new RangeError('Invalid purchase date');
  return iso;
}

export function parsePurchaseInput(value, mode = 'date') {
  const text = value.trim();
  if (!text) return null;
  if (mode === 'seconds' || mode === 'milliseconds') {
    if (!(mode === 'seconds' ? /^\d+(?:\.\d{1,3})?$/ : /^\d+$/).test(text)) throw new RangeError('Invalid purchase timestamp');
    const [whole, fraction = ''] = text.split('.');
    return isoFromMillis(mode === 'seconds' ? Number(whole) * 1000 + Number(fraction.padEnd(3, '0')) : Number(text));
  }
  if (mode !== 'date' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?$/.test(text)) throw new RangeError('Invalid purchase date');
  const [date, time] = text.split('T');
  const [wholeTime, fraction = ''] = time.split('.');
  const local = `${date}T${wholeTime.length === 5 ? `${wholeTime}:00` : wholeTime}.${fraction.padEnd(3, '0')}`;
  const milliseconds = Date.parse(`${local}Z`);
  // Reject impossible calendar dates instead of allowing Date.parse to roll over.
  if (!Number.isFinite(milliseconds) || new Date(milliseconds).toISOString() !== `${local}Z`) throw new RangeError('Invalid purchase date');
  return isoFromMillis(milliseconds - OFFSET_MS);
}

export function purchaseInputValue(value, mode = 'date') {
  if (!value) return '';
  const milliseconds = Date.parse(normalizePurchasedAt(value));
  if (mode === 'seconds') return `${Math.floor(milliseconds / 1000)}${milliseconds % 1000 ? `.${String(milliseconds % 1000).padStart(3, '0')}` : ''}`;
  if (mode === 'milliseconds') return String(milliseconds);
  return new Date(milliseconds + OFFSET_MS).toISOString().slice(0, -1);
}

export function formatPurchaseDate(value) {
  return purchaseInputValue(value).slice(0, 16).replace('T', ' ');
}
