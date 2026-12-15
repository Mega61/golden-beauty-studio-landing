import { describe, expect, it } from "vitest";

import type { EaLocalDate } from "@/lib/ea/datetime";
import type { PromoLineInput } from "@/lib/promos";
import type { StudioAdventReward } from "./advent";
import {
  adventCodeFromReason,
  adventCouponDiscount,
  adventReasonText,
  checkAdventCoupon,
  normalizeAdventCode,
} from "./advent-coupons";

const d = (s: string) => s as EaLocalDate;
const line = (pricingId: string, listPrice: number, kind: PromoLineInput["kind"] = "servicio", key = pricingId) => ({
  key,
  pricingId,
  listPrice,
  kind,
});
const calc = (dayLabel: number, lines: PromoLineInput[], date = "2027-01-12") =>
  adventCouponDiscount({ dayLabel }, lines, d(date), lines.reduce((s, l) => s + l.listPrice, 0));

function reward(over: Partial<StudioAdventReward> = {}): StudioAdventReward {
  return {
    id: "r1",
    doorNo: 1,
    dayLabel: 2,
    kind: "coupon",
    title: "Press-on a $80.000 cualquier día",
    subtitle: "",
    terms: ["Del 2 de diciembre al 31 de enero."],
    code: "GB-X7K2",
    status: "available",
    validFrom: "2026-12-02",
    validTo: "2027-01-31",
    openedAt: "2026-12-02T12:00:00.000Z",
    url: null,
    stamps: null,
    giftCardId: null,
    customerId: "c1",
    customerName: "Laura",
    redeemedAt: null,
    redeemedBy: null,
    ...over,
  };
}

describe("el código", () => {
  it("acepta cómo lo escriben o lo lee el QR", () => {
    expect(normalizeAdventCode("GB-X7K2")).toBe("GB-X7K2");
    expect(normalizeAdventCode(" gb x7k2 ")).toBe("GB-X7K2");
    expect(normalizeAdventCode("gbx7k2")).toBe("GB-X7K2");
  });
  it("rechaza lo que no es un regalo", () => {
    expect(normalizeAdventCode("TR-AB12-CD34")).toBeNull();
    expect(normalizeAdventCode("GB-X7K")).toBeNull();
    expect(normalizeAdventCode("GB-O0I1")).toBeNull();
    expect(normalizeAdventCode(null)).toBeNull();
  });
  it("va y vuelve por el motivo de la cuenta", () => {
    const reason = adventReasonText("GB-X7K2", 10);
    expect(reason).toBe("adviento GB-X7K2 · día 10");
    expect(adventCodeFromReason(reason)).toBe("GB-X7K2");
    expect(adventCodeFromReason("primera-visita")).toBeNull();
    expect(adventCodeFromReason(null)).toBeNull();
  });
});

describe("checkAdventCoupon", () => {
  const input = { code: "GB-X7K2", date: d("2026-12-16"), usedByThisAccount: false };

  it("un cupón vigente sirve", () => {
    const out = checkAdventCoupon(reward(), input);
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.quote).toMatchObject({ code: "GB-X7K2", dayLabel: 2, customerName: "Laura" });
  });
  it("no existe", () => {
    expect(checkAdventCoupon(null, input)).toEqual({ ok: false, message: "No hay ningún regalo de Adviento con el código GB-X7K2." });
  });
  it("un regalo que no es cupón no se cobra", () => {
    expect(checkAdventCoupon(reward({ kind: "bonus_stamps", code: null }), input).ok).toBe(false);
  });
  it("antes de su fecha no sirve", () => {
    const out = checkAdventCoupon(reward({ validFrom: "2027-01-02" }), input);
    expect(out).toEqual({ ok: false, message: "Este regalo se puede usar desde el 2 ene." });
  });
  it("vencido no sirve", () => {
    expect(checkAdventCoupon(reward({ status: "expired" }), input).ok).toBe(false);
    expect(checkAdventCoupon(reward({ validTo: "2026-12-15" }), input).ok).toBe(false);
  });
  it("usado en otra visita no sirve", () => {
    const out = checkAdventCoupon(reward({ status: "redeemed", redeemedAt: "2026-12-10T20:00:00.000Z" }), input);
    expect(out).toEqual({ ok: false, message: "Este regalo ya se usó el 10 dic." });
  });
  it("usado por esta misma cuenta sí sirve (se está corrigiendo)", () => {
    const out = checkAdventCoupon(reward({ status: "redeemed", redeemedAt: "2026-12-10T20:00:00.000Z" }), {
      ...input,
      usedByThisAccount: true,
    });
    expect(out.ok).toBe(true);
  });
  it("marcado usado a mano el mismo día de la cita sí sirve (hora de Bogotá)", () => {
    // 2026-12-17 03:00 UTC = 16 dic 22:00 en Bogotá.
    const out = checkAdventCoupon(reward({ status: "redeemed", redeemedAt: "2026-12-17T03:00:00.000Z" }), input);
    expect(out.ok).toBe(true);
  });
});

describe("cuánto descuenta cada puerta", () => {
  it("día 2: press-on a $80.000 cualquier día", () => {
    expect(calc(2, [line("press-on", 100_000)]).discount).toBe(20_000);
    expect(calc(2, [line("semi-permanent-hands", 50_000)]).discount).toBe(0);
  });
  it("día 4: 10% en servicios, no en adicionales", () => {
    expect(calc(4, [line("semi-permanent-hands", 50_000), line("design-per-nail", 10_000, "adicional")]).discount).toBe(5_000);
  });
  it("día 8: el diseño, hasta $20.000", () => {
    expect(calc(8, [line("semi-permanent-hands", 50_000), line("design-per-nail", 10_000, "adicional")]).discount).toBe(10_000);
    expect(calc(8, [line("semi-permanent-hands", 50_000), line("design-per-nail", 30_000, "adicional")]).discount).toBe(20_000);
    expect(calc(8, [line("semi-permanent-hands", 50_000)]).discount).toBe(0);
  });
  it("día 10: combo semi manos + pies a $85.000, solo de lunes a jueves", () => {
    // 2027-01-12 es martes.
    expect(calc(10, [line("semi-permanent-hands-feet", 100_000)]).discount).toBe(15_000);
    expect(calc(10, [line("semi-permanent-hands", 50_000), line("semi-permanent-feet", 55_000)]).discount).toBe(20_000);
    // 2027-01-16 es sábado.
    const sabado = calc(10, [line("semi-permanent-hands-feet", 100_000)], "2027-01-16");
    expect(sabado).toEqual({ discount: 0, note: "Este regalo es solo de lunes a jueves." });
  });
  it("día 12: Dúo, $10.000 con semi en adelante", () => {
    const out = calc(12, [line("semi-permanent-hands", 50_000)]);
    expect(out.discount).toBe(10_000);
    expect(out.note).toContain("acompañante");
    expect(calc(12, [line("traditional-hands", 30_000)]).discount).toBe(0);
  });
  it("día 14: 15% en servicios", () => {
    expect(calc(14, [line("press-on", 100_000), line("design-per-nail", 10_000, "adicional")]).discount).toBe(15_000);
  });
  it("día 16: $10.000 en un retoque", () => {
    expect(calc(16, [line("polygel-refill", 70_000)]).discount).toBe(10_000);
    expect(calc(16, [line("polygel-sculpted", 120_000)]).discount).toBe(0);
  });
  it("día 18: pies a precio de miércoles con un servicio de manos", () => {
    expect(calc(18, [line("semi-permanent-hands", 50_000), line("semi-permanent-feet", 55_000)]).discount).toBe(15_000);
    expect(calc(18, [line("semi-permanent-feet", 55_000)]).discount).toBe(0);
  });
  it("un día sin regla no descuenta y lo dice", () => {
    expect(calc(24, [line("press-on", 100_000)])).toEqual({
      discount: 0,
      note: "El panel no sabe calcular este regalo: escribe el total a mano.",
    });
  });
});
