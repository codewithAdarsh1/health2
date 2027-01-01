import type { Language, Medicine, ReminderEvent, Weekday } from './schemas';

export const NEPAL_TZ = 'Asia/Kathmandu'; // UTC+5:45 (no DST)
const NEPAL_OFFSET_MINUTES = 5 * 60 + 45;

const WEEKDAY_MAP: readonly Weekday[] = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

export interface NepalDateParts {
  dateKey: string; // YYYY-MM-DD in Asia/Kathmandu
  weekday: Weekday;
  hour: number;
  minute: number;
  timeHHMM: string;
}

/**
 * Convert any Date / ISO UTC string to Asia/Kathmandu calendar parts deterministically.
 */
export function getNepalParts(input: Date | string = new Date()): NepalDateParts {
  const date = typeof input === 'string' ? new Date(input) : input;
  const shiftedMs = date.getTime() + NEPAL_OFFSET_MINUTES * 60_000;
  const shifted = new Date(shiftedMs);

  const year = shifted.getUTCFullYear();
  const month = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const day = String(shifted.getUTCDate()).padStart(2, '0');
  const hour = shifted.getUTCHours();
  const minute = shifted.getUTCMinutes();

  return {
    dateKey: `${year}-${month}-${day}`,
    weekday: WEEKDAY_MAP[shifted.getUTCDay()] ?? 'sun',
    hour,
    minute,
    timeHHMM: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
  };
}

/**
 * Build an ISO UTC timestamp for a given Asia/Kathmandu dateKey ("YYYY-MM-DD") and time ("HH:MM").
 */
export function nepalSlotToUtcIso(dateKey: string, timeHHMM: string): string {
  const [y = 2027, m = 1, d = 1] = dateKey.split('-').map(Number);
  const [hh = 8, mm = 0] = timeHHMM.split(':').map(Number);
  const utcMs = Date.UTC(y, m - 1, d, hh, mm) - NEPAL_OFFSET_MINUTES * 60_000;
  return new Date(utcMs).toISOString();
}

export type DayPeriod = 'morning' | 'afternoon' | 'evening';

export function getDayPeriod(timeHHMM: string): DayPeriod {
  const hour = Number(timeHHMM.split(':')[0] ?? '8');
  if (hour < 12) return 'morning';
  if (hour < 17) return 'afternoon';
  return 'evening';
}

export function formatTimeDisplay(timeHHMM: string, lang: Language): string {
  const [rawH = 0, rawM = 0] = timeHHMM.split(':').map(Number);
  const period = rawH >= 12 ? (lang === 'ne' ? 'बेलुका' : 'PM') : lang === 'ne' ? 'बिहान' : 'AM';
  const h12 = rawH % 12 === 0 ? 12 : rawH % 12;
  const min = String(rawM).padStart(2, '0');
  if (lang === 'ne') {
    const label = rawH < 12 ? 'बिहान' : rawH < 17 ? 'दिउँसो' : 'बेलुका';
    return `${label} ${h12}:${min}`;
  }
  return `${h12}:${min} ${period}`;
}

export function formatShortDateTime(isoUtc: string, lang: Language): string {
  try {
    return new Intl.DateTimeFormat(lang === 'ne' ? 'ne-NP' : 'en-US', {
      timeZone: NEPAL_TZ,
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(isoUtc));
  } catch {
    const p = getNepalParts(isoUtc);
    return `${p.dateKey} ${p.timeHHMM}`;
  }
}

export interface TodayDoseSlot {
  slotKey: string;
  medicine: Medicine;
  timeHHMM: string;
  dueAtUtc: string;
  period: DayPeriod;
  event: ReminderEvent | null;
}

export function buildTodaySlots(
  medicines: readonly Medicine[],
  events: readonly ReminderEvent[],
  now: Date = new Date(),
): TodayDoseSlot[] {
  const today = getNepalParts(now);
  const eventMap = new Map<string, ReminderEvent>();
  for (const ev of events) {
    eventMap.set(`${ev.medicineId}::${ev.slotKey}`, ev);
  }

  const slots: TodayDoseSlot[] = [];

  for (const med of medicines) {
    if (med.status !== 'active') continue;
    const isDueToday =
      med.schedule.days === 'daily' || med.schedule.days.includes(today.weekday);
    if (!isDueToday) continue;

    for (const timeHHMM of med.schedule.times) {
      const slotKey = `${today.dateKey}|${timeHHMM}`;
      slots.push({
        slotKey,
        medicine: med,
        timeHHMM,
        dueAtUtc: nepalSlotToUtcIso(today.dateKey, timeHHMM),
        period: getDayPeriod(timeHHMM),
        event: eventMap.get(`${med.id}::${slotKey}`) ?? null,
      });
    }
  }

  return slots.sort((a, b) => a.timeHHMM.localeCompare(b.timeHHMM));
}
