// Money and time as the shop shows them (docs/specs/S1-09-web.md BR-W07): Vietnamese format, Vietnam time.

const VND = new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' });

/** `1.990.000 ₫` (Intl puts a no-break space before the currency sign). */
export function formatVnd(amount: number): string {
  return VND.format(amount);
}

export const SHOP_TIME_ZONE = 'Asia/Ho_Chi_Minh';

const TIME_PARTS = new Intl.DateTimeFormat('en-GB', {
  timeZone: SHOP_TIME_ZONE,
  hour: '2-digit',
  minute: '2-digit',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hourCycle: 'h23',
});

/** `HH:mm dd/MM/yyyy` in Vietnam time, e.g. `00:05 06/01/2027` for 2027-01-05T17:05:00Z (A-10). */
export function formatVietnamTime(value: string | number | Date): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const parts: Partial<Record<Intl.DateTimeFormatPartTypes, string>> = Object.fromEntries(
    TIME_PARTS.formatToParts(date).map((p) => [p.type, p.value]),
  );
  return `${parts.hour}:${parts.minute} ${parts.day}/${parts.month}/${parts.year}`;
}
