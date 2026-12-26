import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const lists = vi.hoisted(() => ({
  providers: vi.fn(),
  appointments: vi.fn(),
  unavailabilities: vi.fn(),
  blockedPeriods: vi.fn(),
}));
vi.mock("@/lib/ea/client", () => ({
  createCachedEaClient: () =>
    Object.fromEntries(Object.entries(lists).map(([name, list]) => [name, { list }])),
}));

import { GET } from "./route";

const TOKEN = "t".repeat(40);
const call = (authorization?: string) =>
  GET(
    new NextRequest("http://x/admin/api/public/pantalla/hoy", {
      headers: authorization === undefined ? {} : { authorization },
    }),
  );

beforeEach(() => {
  for (const list of Object.values(lists)) list.mockReset().mockResolvedValue([]);
  vi.stubEnv("PANTALLA_TOKEN", TOKEN);
});
afterEach(() => vi.unstubAllEnvs());

describe("GET /api/public/pantalla/hoy", () => {
  it.each([undefined, "", "Bearer ", "Bearer mala", TOKEN, `Bearer ${TOKEN}x`])(
    "sin la llave exacta (%s) responde 404 y no toca EA",
    async (header) => {
      expect((await call(header)).status).toBe(404);
      expect(lists.providers).not.toHaveBeenCalled();
    },
  );

  it.each(["", "corta"])("sin configurar, o con llave corta (%s), está apagada", async (token) => {
    vi.stubEnv("PANTALLA_TOKEN", token);
    expect((await call(`Bearer ${token}`)).status).toBe(404);
  });

  it("con la llave responde el resumen, sin caché", async () => {
    const res = await call(`Bearer ${TOKEN}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(Object.keys(await res.json()).sort()).toEqual(
      ["busy", "date", "free", "next", "open", "remaining", "total"],
    );
  });

  it("un perfil sin servicios no abre huecos, pero sus citas cuentan", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-28T08:00:00-05:00"), toFake: ["Date"] });
    try {
      const plan = (start: string, end: string) => ({
        workingPlan: { monday: { start, end, breaks: [] } },
        workingPlanExceptions: [],
      });
      lists.providers.mockResolvedValue([
        { id: 4, services: [7], settings: plan("09:00", "17:30") },
        { id: 156, services: [], settings: plan("10:00", "19:00") },
      ]);
      const cita = (id: number, providerId: number, start: string, end: string) => ({
        id, providerId, customerId: id, status: "Reservada",
        start: `2026-12-28 ${start}:00`, end: `2026-12-28 ${end}:00`,
      });
      lists.appointments.mockResolvedValue([
        cita(1, 4, "09:00", "17:30"),
        cita(2, 156, "18:00", "18:30"),
      ]);
      expect(await (await call(`Bearer ${TOKEN}`)).json()).toMatchObject({
        open: { start: "09:00", end: "17:30" },
        total: 2,
        free: [],
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("si EA falla responde 503 sin contar por qué", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    lists.appointments.mockRejectedValue(new Error("detalle interno"));
    const res = await call(`Bearer ${TOKEN}`);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "unavailable" });
    log.mockRestore();
  });
});
