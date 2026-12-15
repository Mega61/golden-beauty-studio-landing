import { describe, expect, it } from "vitest";

import type { AdventCouponQuote } from "@/lib/stampee/advent-coupons";

import type { CatalogService, TicketCatalog } from "./catalog";
import { draftFromFinance, emptyDraft, isDirty, priceDraft, type TicketDraft, type TicketPricing } from "./draft";
import { parseDraft } from "./draft-store";

/**
 * El regalo de Adviento **en la cuenta**: un descuento que compite con la
 * promo y la tarjeta regalo (gana el mayor, nunca se suman).
 *
 * Miércoles 2026-12-16: semipermanente pies 55.000 → Miércoles de pies 40.000 (−15.000).
 */

const SEMI_MANOS = 1;
const SEMI_PIES = 2;

function service(over: Partial<CatalogService> & { eaServiceId: number }): CatalogService {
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
    service({ eaServiceId: SEMI_MANOS, listPrice: 50_000, pricingId: "semi-permanent-hands" }),
    service({ eaServiceId: SEMI_PIES, listPrice: 55_000, pricingId: "semi-permanent-feet" }),
  ],
};

const CODE = "GB-X7K2";

function quote(dayLabel: number): AdventCouponQuote {
  return { code: CODE, dayLabel, title: "", subtitle: "", terms: [], validFrom: null, validTo: null, customerName: "Laura" };
}

function pricing(advent: AdventCouponQuote | null, promoDate = "2026-12-16"): TicketPricing {
  return {
    bookedServiceId: SEMI_MANOS,
    bookedSnapshot: 50_000,
    promoDate: promoDate as TicketPricing["promoDate"],
    advent,
  };
}

function draft(over: Partial<TicketDraft> = {}): TicketDraft {
  return { ...emptyDraft(7001, SEMI_MANOS, 1_000), additionalServices: [SEMI_PIES], adventCode: CODE, ...over };
}

describe("regalo de Adviento contra la promo: gana el mayor", () => {
  it("el combo a $85.000 (−20.000) le gana al miércoles de pies (−15.000)", () => {
    const result = priceDraft(draft(), CATALOGO, pricing(quote(10)));
    expect(result.totals?.discount).toBe(20_000);
    expect(result.promo).toBeNull();
    expect(result.advent).toEqual({ code: CODE, dayLabel: 10, discount: 20_000 });
    expect(result.varianceReasonCode).toBe("promo");
    expect(result.errors).toEqual([]);
  });

  it("el 10% (−10.500) pierde contra el miércoles de pies: va la promo y el regalo queda", () => {
    const result = priceDraft(draft(), CATALOGO, pricing(quote(4)));
    expect(result.totals?.discount).toBe(15_000);
    expect(result.promo?.slug).toBe("miercoles-pies");
    expect(result.advent).toBeNull();
    expect(result.adventNote).toContain("queda para otra visita");
  });

  it("sin promo del día, el regalo va solo", () => {
    // Jueves: no hay promo.
    const result = priceDraft(draft(), CATALOGO, pricing(quote(4), "2026-12-17"));
    expect(result.totals?.discount).toBe(10_500);
    expect(result.advent?.discount).toBe(10_500);
  });

  it("un regalo que no aplica a la cuenta lo dice y no descuenta", () => {
    const result = priceDraft(draft({ additionalServices: [] }), CATALOGO, pricing(quote(2), "2026-12-17"));
    expect(result.totals?.discount).toBe(0);
    expect(result.advent).toBeNull();
    expect(result.adventNote).toBe("La cuenta no tiene un montaje press-on.");
  });

  it("una lectura de otro código no se aplica", () => {
    const result = priceDraft(draft({ adventCode: "GB-AAAA" }), CATALOGO, pricing(quote(10)));
    expect(result.advent).toBeNull();
  });

  it("un total escrito a mano manda y el regalo no se suma", () => {
    const result = priceDraft(
      draft({ totalOverride: 100_000, varianceReasonCode: "otro", varianceReason: "x" }),
      CATALOGO,
      pricing(quote(10)),
    );
    expect(result.advent).toBeNull();
    expect(result.adventNote).toContain("total escrito a mano");
  });

  it("la cortesía de la casa no usa el regalo", () => {
    const result = priceDraft(draft({ houseCourtesy: true }), CATALOGO, pricing(quote(10)));
    expect(result.advent).toBeNull();
  });
});

describe("guardar y reabrir", () => {
  it("la cuenta reabierta trae el código del motivo", () => {
    const reopened = draftFromFinance(7001, SEMI_MANOS, {
      performedServiceId: SEMI_MANOS,
      discount: 20_000,
      tip: 0,
      amountCharged: 85_000,
      payments: [],
      serviceNotes: "",
      varianceReasonCode: "promo",
      varianceReason: "adviento GB-X7K2 · día 10",
      items: [],
    });
    expect(reopened.adventCode).toBe(CODE);
    expect(reopened.applyPromo).toBe(true);
    expect(reopened.firstVisit).toBe(false);
  });

  it("cambiar el código ensucia el borrador", () => {
    expect(isDirty(draft(), draft({ adventCode: null }))).toBe(true);
  });

  it("el borrador guardado conserva el código, y descarta uno inválido", () => {
    const base = draft();
    expect(parseDraft(JSON.parse(JSON.stringify(base)))?.adventCode).toBe(CODE);
    expect(parseDraft(JSON.parse(JSON.stringify({ ...base, adventCode: "basura" })))?.adventCode).toBeNull();
  });
});
