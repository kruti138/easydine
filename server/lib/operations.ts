export const orderTransitions = {
  ACCEPTED: ['PENDING'],
  REJECTED: ['PENDING', 'ACCEPTED'],
  PREPARING: ['ACCEPTED'],
  PARTIALLY_READY: ['PREPARING', 'PARTIALLY_READY'],
  READY: ['PREPARING', 'PARTIALLY_READY'],
  SERVED: ['READY'],
} as const;

export function canTransitionOrder(from: string, to: keyof typeof orderTransitions): boolean {
  return (orderTransitions[to] as readonly string[]).includes(from);
}

export function isRestaurantTakingOrders(
  status: string, timezone: string, hours: { day: number; start: string; end: string }[], now = new Date(),
): boolean {
  if (status !== 'SCHEDULE') return status === 'OPEN';
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(now);
  const value = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(value('weekday'));
  const minute = Number(value('hour')) * 60 + Number(value('minute'));
  const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
  return hours.some((slot) => {
    const start = minutes(slot.start);
    const end = minutes(slot.end);
    return end > start
      ? slot.day === day && minute >= start && minute < end
      : end < start && ((slot.day === day && minute >= start) || ((slot.day + 1) % 7 === day && minute < end));
  });
}

export class OrderUnavailableError extends Error {
  constructor(message: string, readonly status = 409) { super(message); }
}

export function splitBillAmounts(total: number, count: number): number[] {
  const minorUnits = Math.round(total * 100);
  if (!Number.isSafeInteger(minorUnits) || minorUnits < 0 || !Number.isInteger(count) || count < 1 || count > 12) {
    throw new Error('Invalid split amount');
  }
  const base = Math.floor(minorUnits / count);
  const remainder = minorUnits % count;
  return Array.from({ length: count }, (_, index) => (base + (index < remainder ? 1 : 0)) / 100);
}
