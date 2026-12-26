/**
 * El día del estudio en puras horas: cuántas visitas hay, cuándo es la próxima
 * y qué huecos quedan. Lo lee la pantalla de escritorio del estudio
 * (`/api/public/pantalla/hoy`).
 *
 * **De acá no puede salir una persona.** La salida son números y horas: ni
 * nombres, ni ids, ni servicio, ni precio, ni notas. Esa pantalla vive prendida
 * sobre un escritorio, a la vista de cualquiera.
 *
 * No reimplementa reglas: el horario, los descansos, las excepciones y los
 * bloqueos salen de `buildDayGrid()` (lo mismo que pinta la agenda), los
 * estados que liberan la silla de `conflict.ts`, y manos + pies seguidos
 * cuentan como una visita por `visits.ts`.
 *
 * Los huecos son una **pista**, no una oferta: no miran duración de servicio ni
 * puestos. Lo que se le ofrece a una clienta sigue saliendo de
 * `public-availability.ts`.
 *
 * Módulo puro: sin red, sin `db/`, sin `server-only`.
 */
import { buildDayGrid, type GridProvider } from "./calendar-layout";
import { DEFAULT_FREE_STATUSES, normalizeStatus } from "./conflict";
import {
  eaDatePart,
  eaTimePart,
  instantToEaDate,
  instantToEaLocal,
  type EaLocalDateTime,
} from "./ea/datetime";
import type { Appointment, BlockedPeriod, Unavailability } from "./ea/types";
import { groupVisits } from "./visits";

/** `"HH:MM"`, hora del estudio. */
export type TimeSpan = { start: string; end: string };

export type DaySummary = {
  date: string;
  /** De la primera entrada a la última salida. `null` = hoy no se trabaja. */
  open: TimeSpan | null;
  /** Visitas del día, sin canceladas ni inasistencias. */
  total: number;
  /** Las que todavía no terminan. */
  remaining: number;
  /** Cuándo empieza la próxima. `null` = no queda ninguna por empezar. */
  next: string | null;
  /** Tramos con al menos una cita, unidos. */
  busy: TimeSpan[];
  /** Huecos de ahora en adelante en los que alguien del equipo está libre. */
  free: TimeSpan[];
};

export type DaySummaryInput = {
  now: Date;
  providers: readonly GridProvider[];
  appointments: readonly Appointment[];
  unavailabilities: readonly Unavailability[];
  blockedPeriods: readonly BlockedPeriod[];
};

/** Menos que esto no alcanza para atender a nadie. */
export const MIN_FREE_MINUTES = 30;

const DAY = 24 * 60;
const FREE_STATUSES = new Set<string>(DEFAULT_FREE_STATUSES);

type Span = [start: number, end: number];

export function daySummary(input: DaySummaryInput): DaySummary {
  const date = instantToEaDate(input.now);
  const nowWall = instantToEaLocal(input.now);
  const nowMinute = minuteOf(nowWall);

  const appointments = input.appointments.filter(
    (a) => eaDatePart(a.start) === date && !FREE_STATUSES.has(normalizeStatus(a.status)),
  );

  const visits = [
    ...groupVisits(appointments.map((a) => ({ ...a, serviceName: null }))).values(),
  ].map((parts) => ({ start: parts[0].start, end: parts[parts.length - 1].end }));

  const grid = buildDayGrid({
    range: { date, startMinute: 0, endMinute: DAY, slotMinutes: DAY },
    providers: input.providers,
    appointments,
    unavailabilities: input.unavailabilities,
    blockedPeriods: input.blockedPeriods,
  });

  const windows: Span[] = [];
  const free: Span[] = [];
  for (const { window, bands, events } of grid.columns) {
    if (window.startMinute === null || window.endMinute === null) continue;
    windows.push([window.startMinute, window.endMinute]);
    const taken: Span[] = [...bands, ...events].map((s) => [s.startMinute, s.endMinute]);
    free.push(...subtract([Math.max(window.startMinute, nowMinute), window.endMinute], taken));
  }

  const upcoming = visits.map((v) => v.start).filter((start) => start > nowWall).sort();

  return {
    date,
    open:
      windows.length === 0
        ? null
        : span([Math.min(...windows.map((w) => w[0])), Math.max(...windows.map((w) => w[1]))]),
    total: visits.length,
    remaining: visits.filter((v) => v.end > nowWall).length,
    next: upcoming.length === 0 ? null : eaTimePart(upcoming[0] as EaLocalDateTime).slice(0, 5),
    busy: merge(
      appointments.map((a): Span => [
        minuteOf(a.start),
        eaDatePart(a.end) === date ? minuteOf(a.end) : DAY,
      ]),
    ).map(span),
    free: merge(free)
      .filter(([start, end]) => end - start >= MIN_FREE_MINUTES)
      .map(span),
  };
}

function minuteOf(wall: EaLocalDateTime): number {
  const [h, m] = eaTimePart(wall).split(":").map(Number);
  return h * 60 + m;
}

function span([start, end]: Span): TimeSpan {
  return { start: clock(start), end: clock(end) };
}

function clock(minute: number): string {
  return `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
}

/** Une tramos que se tocan o se enciman. Bota los vacíos. */
function merge(spans: readonly Span[]): Span[] {
  const out: Span[] = [];
  for (const [start, end] of spans.filter((s) => s[1] > s[0]).sort((a, b) => a[0] - b[0])) {
    const last = out[out.length - 1];
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else out.push([start, end]);
  }
  return out;
}

/** Lo que queda de `whole` al quitarle `taken`. */
function subtract(whole: Span, taken: readonly Span[]): Span[] {
  const out: Span[] = [];
  let cursor = whole[0];
  for (const [start, end] of merge(taken)) {
    if (start > cursor) out.push([cursor, Math.min(start, whole[1])]);
    cursor = Math.max(cursor, end);
  }
  out.push([cursor, whole[1]]);
  return out.filter((s) => s[1] > s[0]);
}
