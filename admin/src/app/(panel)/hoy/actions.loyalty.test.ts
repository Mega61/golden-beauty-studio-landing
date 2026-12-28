import { beforeEach, describe, expect, it, vi } from "vitest";

import type { CatalogService, TicketCatalog } from "@/components/ticket/catalog";
import type { CloseTicketInput, FirstVisitStatus } from "@/components/ticket/types";
import type { UserRole } from "@/db/types";
import type { LoyaltyCard } from "@/lib/stampee/model";

/**
 * `cerrarCuenta()` y la **tarjeta de sellos llena** (regla de la dueña,
 * 2026-12-27): la visita que sigue a la tarjeta llena la gasta, con o sin el
 * 15 %. Se cierra en Stampee, se guarda en `loyalty_card_id` y se emite la
 * Golden Rosé. Si ganó otra promo, el 15 % se pierde.
 *
 * Miércoles 2026-10-14: semipermanente pies 55.000 → miércoles de pies 40.000
 * (gana contra el 15 %). Jueves 2026-10-15: no hay promo del día, gana el 15 %.
 */

const LINA = 3;
const SEMI_PIES = 2;
const PHONE = "3001234567";
let start: string;
let cards: LoyaltyCard[];
let uses: Map<string, number>;

let session: { userId: string; role: UserRole; eaProviderId: number | null };
let existing: Record<string, unknown>;
let existingPayments: { method: string; amount: number }[];
let historial: FirstVisitStatus;
let writes: { what: string; args: unknown[] }[];
let stampee: { what: string; args: unknown[] }[];
let failWrite: boolean;

class ForbiddenError extends Error {}

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({ unstable_rethrow: () => {} }));

vi.mock("@/lib/dal", () => ({
  ForbiddenError,
  requireCapability: async () => session,
  requireOwnProvider: async () => {},
}));

function fakeRepos() {
  const record =
    (what: string) =>
    async (...args: unknown[]) => {
      writes.push({ what, args });
    };
  return {
    appointmentFinance: {
      findById: async () => existing,
      listLoyaltyRewardUses: async () => uses,
      update: async (...args: unknown[]) => {
        if (failWrite) throw new Error("la base se cayó");
        writes.push({ what: "appointmentFinance.update", args });
      },
    },
    appointmentDeposits: {
      listByAppointment: async () => [],
    },
    appointmentPayments: {
      listByFinanceId: async () => existingPayments,
      replaceForFinance: record("appointmentPayments.replaceForFinance"),
    },
    appointmentFinanceItems: {
      replaceForFinance: record("appointmentFinanceItems.replaceForFinance"),
    },
    auditLog: { append: record("auditLog.append"), listForEntity: async () => [] },
    commissionEntries: { listForFinance: async () => [] },
  };
}

const fakeDb = {
  transaction: () => ({
    execute: async (fn: (trx: unknown) => Promise<unknown>) => fn(fakeDb),
  }),
};

vi.mock("@/db/client", () => ({ getDb: () => fakeDb }));
vi.mock("@/db/repositories", () => ({ repositories: () => fakeRepos() }));

vi.mock("@/lib/ea/client", () => ({
  createEaClient: () => ({
    appointments: {
      get: async (id: number) => ({
        id,
        providerId: LINA,
        serviceId: SEMI_PIES,
        customerId: 44,
        start,
        status: "Completada",
      }),
      update: async () => ({}),
    },
    customers: {
      get: async () => ({ firstName: "Lucía", lastName: "Gómez", phone: PHONE }),
    },
  }),
  createCachedEaClient: () => ({}),
}));

vi.mock("@/jobs/snapshot", () => ({
  upsertAppointmentFinance: async () => ({ financeId: 91 }),
}));

vi.mock("./first-visit", () => ({ detectFirstVisit: async () => historial }));

vi.mock("@/lib/stampee/client", () => {
  const snapshot = () => ({
    ok: true as const,
    stale: false,
    data: { clients: [{ id: "cus-1", name: "Lucía", mobile: PHONE, phoneKey: PHONE, publicId: null, cards }], campaigns: [] },
  });
  return {
    invalidateLoyalty: () => {},
    loadLoyalty: async () => snapshot(),
    loadLoyaltyWithin: async () => snapshot(),
    redeemCard: async (cardId: string, ctx: unknown) => {
      stampee.push({ what: "redeemCard", args: [cardId, ctx] });
      return { ok: true, customerName: "Lucía", rewardName: PREMIO, historyRecorded: true };
    },
    issueNextCard: async (input: unknown) => {
      stampee.push({ what: "issueNextCard", args: [input] });
      return { ok: true, customerId: "cus-1", card: { id: "rose-1", uniqueId: "u", stamps: 2, totalStamps: 8, rewardName: "kit sorpresa" }, created: true, cardBaseUrl: "", publicId: null };
    },
  };
});

const PREMIO = "15% en tu siguiente servicio";

function tarjeta(over: Partial<LoyaltyCard> & { id: string }): LoyaltyCard {
  return {
    uniqueId: `u-${over.id}`,
    campaignId: "main",
    campaignName: "Golden Beauty Studio",
    rewardName: PREMIO,
    stage: "lista",
    stamps: 8,
    totalStamps: 8,
    remaining: 0,
    gifted: { welcome: 0, winBack: 0 },
    fromVisits: 8,
    issuedAt: null,
    lastVisitAt: null,
    redeemedAt: null,
    lastVisitDay: "2026-10-01",
    redeemedDay: null,
    ...over,
  };
}

function servicio(over: Partial<CatalogService> & { eaServiceId: number }): CatalogService {
  return {
    name: `Servicio ${over.eaServiceId}`,
    listPrice: 10_000,
    durationMin: 60,
    categoryId: 1,
    categoryName: "Sencillos",
    pricingId: null,
    isExtra: false,
    ...over,
  };
}

const CATALOGO: TicketCatalog = {
  services: [
    servicio({ eaServiceId: SEMI_PIES, name: "Semipermanente pies", listPrice: 55_000, pricingId: "semi-permanent-feet" }),
  ],
};

vi.mock("./catalog-server", () => ({ loadCatalogForClose: async () => CATALOGO }));

const { cerrarCuenta } = await import("./actions");

function fila(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 91,
    ea_appointment_id: 7001,
    booked_service_id: SEMI_PIES,
    service_price_snapshot: 55_000,
    performed_service_id: null,
    discount: 0,
    tip: 0,
    amount_charged: null,
    is_house_courtesy: 0,
    appointment_start_at: new Date("2026-10-14T15:00:00Z"),
    closed_at: null,
    day_close_id: null,
    pushed_to_ingest_at: null,
    gift_card_code: null,
    loyalty_card_id: null,
    ...over,
  };
}

function entrada(over: Partial<CloseTicketInput> = {}): CloseTicketInput {
  return {
    eaAppointmentId: 7001,
    performedServiceId: SEMI_PIES,
    extras: {},
    manual: null,
    totalOverride: null,
    varianceReasonCode: null,
    varianceReason: "",
    notes: "",
    payments: [{ method: "efectivo", amount: 0 }],
    tip: 0,
    houseCourtesy: false,
    additionalServiceIds: [],
    applyPromo: true,
    firstVisit: false,
    giftCardCode: null,
    clientRequestId: "req-1",
    ...over,
  };
}

const patchEscrito = () =>
  writes.find((w) => w.what === "appointmentFinance.update")?.args[1] as Record<string, unknown> | undefined;

beforeEach(() => {
  writes = [];
  stampee = [];
  existing = fila();
  existingPayments = [];
  historial = "recurrente";
  session = { userId: "usr_recepcion", role: "admin", eaProviderId: null };
  start = "2026-10-14 10:00:00";
  cards = [tarjeta({ id: "llena" })];
  uses = new Map();
  failWrite = false;
});

describe("cerrarCuenta — la visita que sigue a la tarjeta llena", () => {
  it("gana el 15 %: se canjea antes de escribir, se guarda la tarjeta y sale la Golden Rosé", async () => {
    start = "2026-10-15 10:00:00";
    const result = await cerrarCuenta(entrada({ loyaltyCardId: "llena" }));
    expect(result).toMatchObject({ ok: true, amountCharged: 46_700 });
    expect(patchEscrito()).toMatchObject({ loyalty_card_id: "llena" });
    expect(stampee.map((s) => s.what)).toEqual(["redeemCard", "issueNextCard"]);
  });

  it("gana otra promo: el 15 % se pierde, pero la tarjeta se cierra igual y sale la Golden Rosé", async () => {
    const result = await cerrarCuenta(entrada({ loyaltyCardId: "llena" }));
    expect(result).toMatchObject({ ok: true, amountCharged: 40_000 });
    expect(patchEscrito()).toMatchObject({ loyalty_card_id: "llena" });
    expect(stampee.map((s) => s.what)).toEqual(["redeemCard", "issueNextCard"]);
    expect(stampee[0].args[0]).toBe("llena");
  });

  it("sin la casilla del premio (la hoja no lo trajo) también la gasta", async () => {
    await cerrarCuenta(entrada({ applyPromo: false }));
    expect(patchEscrito()).toMatchObject({ loyalty_card_id: "llena" });
    expect(stampee.map((s) => s.what)).toEqual(["redeemCard", "issueNextCard"]);
  });

  it("la visita que llenó la tarjeta no la gasta", async () => {
    cards = [tarjeta({ id: "llena", lastVisitDay: "2026-10-14" })];
    await cerrarCuenta(entrada());
    expect(patchEscrito()).toMatchObject({ loyalty_card_id: null });
    expect(stampee).toEqual([]);
  });

  it("ya gastada por otra cuenta: no se vuelve a cerrar ni sale otra Golden Rosé", async () => {
    uses = new Map([["llena", 6000]]);
    await cerrarCuenta(entrada());
    expect(patchEscrito()).toMatchObject({ loyalty_card_id: null });
    expect(stampee).toEqual([]);
  });

  it("reabrir la cuenta que la gastó la conserva y no repite nada en Stampee", async () => {
    existing = fila({ loyalty_card_id: "llena", closed_at: new Date("2026-10-14T16:00:00Z") });
    cards = [tarjeta({ id: "llena", stage: "canjeada", redeemedDay: "2026-10-14" })];
    uses = new Map([["llena", 7001]]);
    await cerrarCuenta(entrada());
    expect(patchEscrito()).toMatchObject({ loyalty_card_id: "llena" });
    expect(stampee).toEqual([]);
  });
});

