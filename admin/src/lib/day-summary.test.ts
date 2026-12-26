import { describe, expect, it } from "vitest";

import type { GridProvider } from "./calendar-layout";
import { daySummary, type DaySummaryInput } from "./day-summary";
import type { Appointment, BlockedPeriod, Unavailability } from "./ea/types";

// Lunes 28 de diciembre de 2026. Bogotá es UTC-5 todo el año.
const D = "2026-12-28";
const at = (time: string) => new Date(`${D}T${time}:00-05:00`);
const day = { start: "09:00", end: "18:00", breaks: [{ start: "13:00", end: "14:00" }] };
const plan = {
  sunday: null,
  monday: day,
  tuesday: day,
  wednesday: day,
  thursday: day,
  friday: day,
  saturday: day,
};
const tech = (id: number, extra: Partial<GridProvider> = {}): GridProvider => ({
  id,
  name: "NOMBRE-TECNICA",
  workingPlan: plan,
  workingPlanExceptions: [],
  ...extra,
});

let nextId = 1;
function appt(start: string, end: string, extra: Partial<Appointment> = {}): Appointment {
  const id = nextId++;
  return {
    id,
    bookedAt: null,
    start: `${D} ${start}:00`,
    end: `${D} ${end}:00`,
    hash: "HASH-SECRETO",
    location: null,
    meetingLink: null,
    color: null,
    status: "Reservada",
    notes: "NOTA-PRIVADA",
    customerId: 1000 + id,
    providerId: 1,
    serviceId: 7,
    googleCalendarId: null,
    caldavCalendarId: null,
    ...extra,
  } as Appointment;
}

const run = (now: string, extra: Partial<DaySummaryInput> = {}) =>
  daySummary({
    now: at(now),
    providers: [tech(1)],
    appointments: [],
    unavailabilities: [],
    blockedPeriods: [],
    ...extra,
  });

describe("daySummary", () => {
  it("un día vacío: abierto, sin citas, y el descanso no cuenta como hueco", () => {
    expect(run("08:00")).toEqual({
      date: D,
      open: { start: "09:00", end: "18:00" },
      total: 0,
      remaining: 0,
      next: null,
      busy: [],
      free: [
        { start: "09:00", end: "13:00" },
        { start: "14:00", end: "18:00" },
      ],
    });
  });

  it("a mitad del día: lo que pasó no cuenta como pendiente ni como hueco", () => {
    const s = run("11:20", {
      appointments: [appt("09:00", "10:00"), appt("11:00", "12:00"), appt("15:00", "16:30")],
    });
    expect(s).toMatchObject({ total: 3, remaining: 2, next: "15:00" });
    expect(s.free).toEqual([
      { start: "12:00", end: "13:00" },
      { start: "14:00", end: "15:00" },
      { start: "16:30", end: "18:00" },
    ]);
  });

  it("canceladas e inasistencias liberan la silla", () => {
    const s = run("08:00", {
      appointments: [
        appt("09:00", "10:00", { status: "Cancelada" }),
        appt("10:00", "11:00", { status: "No asistió" }),
        appt("11:00", "12:00", { status: "Confirmada" }),
      ],
    });
    expect(s).toMatchObject({ total: 1, next: "11:00", busy: [{ start: "11:00", end: "12:00" }] });
    expect(s.free[0]).toEqual({ start: "09:00", end: "11:00" });
  });

  it("manos + pies seguidos es una sola visita", () => {
    const s = run("10:15", {
      appointments: [
        appt("09:00", "10:00", { customerId: 5 }),
        appt("10:00", "11:00", { customerId: 5 }),
      ],
    });
    expect(s).toMatchObject({ total: 1, remaining: 1, next: null });
    expect(s.busy).toEqual([{ start: "09:00", end: "11:00" }]);
  });

  it("ignora las citas de otro día que EA manda de más", () => {
    const other = appt("09:00", "10:00", {
      start: "2026-12-29 09:00:00" as never,
      end: "2026-12-29 10:00:00" as never,
    });
    expect(run("08:00", { appointments: [other] }).total).toBe(0);
  });

  it("un bloqueo del estudio y una ausencia que viene de ayer tapan huecos", () => {
    const blocked = {
      id: 1, name: "X", start: `${D} 14:00:00`, end: `${D} 16:00:00`, notes: null,
    } as BlockedPeriod;
    const away = {
      id: 2, start: "2026-12-27 08:00:00", end: `${D} 11:00:00`, providerId: 1, notes: null,
    } as Unavailability;
    expect(run("08:00", { blockedPeriods: [blocked], unavailabilities: [away] }).free).toEqual([
      { start: "11:00", end: "13:00" },
      { start: "16:00", end: "18:00" },
    ]);
  });

  it("día libre: ni horario ni huecos", () => {
    const s = run("08:00", { providers: [tech(1, { workingPlan: { ...plan, monday: null } })] });
    expect(s).toMatchObject({ open: null, free: [] });
  });

  it("una excepción reemplaza el horario del día", () => {
    const special = {
      id: 9, startDate: D, endDate: D, startTime: "10:00", endTime: "12:00", breaks: [], providerId: 1,
    } as never;
    const s = run("08:00", { providers: [tech(1, { workingPlanExceptions: [special] })] });
    expect(s.open).toEqual({ start: "10:00", end: "12:00" });
    expect(s.free).toEqual([{ start: "10:00", end: "12:00" }]);
  });

  it("con dos técnicas, hay hueco mientras una esté libre", () => {
    const s = run("08:00", {
      providers: [tech(1), tech(2)],
      appointments: [appt("09:00", "11:00"), appt("10:00", "12:00", { providerId: 2 })],
    });
    expect(s.total).toBe(2);
    expect(s.busy).toEqual([{ start: "09:00", end: "12:00" }]);
    expect(s.free).toEqual([
      { start: "09:00", end: "10:00" },
      { start: "11:00", end: "13:00" },
      { start: "14:00", end: "18:00" },
    ]);
  });

  it("un hueco de menos de media hora no se muestra", () => {
    const s = run("08:00", { appointments: [appt("09:20", "12:50")] });
    expect(s.free).toEqual([{ start: "14:00", end: "18:00" }]);
  });

  it("de noche en Bogotá sigue siendo hoy, aunque en UTC ya sea mañana", () => {
    expect(run("21:00", { appointments: [appt("09:00", "10:00")] })).toMatchObject({
      date: D, total: 1, remaining: 0, next: null, free: [],
    });
  });

  it("no deja salir nada de una persona", () => {
    const text = JSON.stringify(
      run("08:00", { appointments: [appt("09:00", "10:00", { customerId: 987654 })] }),
    );
    expect(text).not.toMatch(/NOMBRE|HASH|NOTA|987654|Reservada/);
  });
});
