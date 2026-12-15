/**
 * **Un cupón del calendario de Adviento en la cuenta** —puro, testeado—.
 *
 * La clienta muestra en caja el QR de su regalo (trae el código `GB-XXXX`). La
 * hoja de la cuenta lo lee, el servidor lo busca en Stampee y esto decide:
 *
 * - si se puede usar en esta cita (`checkAdventCoupon()`): cupón, vigente el día
 *   de la cita, sin usar —o usado por esta misma cuenta, o marcado a mano ese
 *   mismo día con "Marcar usado"—;
 * - **cuánto descuenta** sobre los renglones de la cuenta
 *   (`adventCouponDiscount()`), con la regla de cada puerta.
 *
 * El descuento compite con las promos y la tarjeta regalo promocional: gana el
 * mayor, nunca se suman (`resolveDiscount()` en la hoja). Se guarda con el
 * motivo `promo` y el texto `adviento GB-XXXX · día N`, que es de donde se
 * relee al reabrir la cuenta (no hay columna aparte). Al guardar, la cuenta lo
 * marca usado en Stampee con la cuenta como referencia.
 *
 * Las reglas son las de `data/stampee-advent/2026/doors.json` (privado), por
 * el día que dice la puerta. Un calendario de otro año con otros regalos
 * necesita su tabla: un día sin regla no descuenta nada y la hoja pide
 * escribir el total a mano.
 */

import { COMBO_COMPOSITION } from "@/data/combo-composition";
import type { EaLocalDate } from "@/lib/ea/datetime";
import { ruleQuote, servicesPercentDiscount, weekdayOf, type PromoLineInput } from "@/lib/promos";
import type { StudioAdventReward } from "./advent";

// ── El código ──────────────────────────────────────────────────────────────

/** `GB-` y cuatro letras o números, sin las que se confunden (0/O, 1/I/L, U). */
export const ADVENT_CODE_RE = /^GB-[2-9ABCDEFGHJKMNPQRSTVWXYZ]{4}$/;

/** `gb x7k2`, `GBX7K2`, `GB-X7K2` → `GB-X7K2`. `null` si no es un código de Adviento. */
export function normalizeAdventCode(raw: string | null | undefined): string | null {
  if (raw == null) return null;
  const compact = raw.toUpperCase().replace(/[^0-9A-Z]/g, "");
  if (!compact.startsWith("GB") || compact.length !== 6) return null;
  const code = `GB-${compact.slice(2)}`;
  return ADVENT_CODE_RE.test(code) ? code : null;
}

/** El texto del motivo `promo` cuando el descuento fue un regalo de Adviento. */
export function adventReasonText(code: string, dayLabel: number): string {
  return `adviento ${code} · día ${dayLabel}`;
}

/** El código guardado en el motivo, o `null` si el motivo no es de Adviento. */
export function adventCodeFromReason(reason: string | null | undefined): string | null {
  const match = /^adviento (GB-[0-9A-Z]{4})\b/.exec(reason ?? "");
  return match ? match[1] : null;
}

// ── Lo que la hoja sabe del cupón ──────────────────────────────────────────

export type AdventCouponQuote = {
  code: string;
  dayLabel: number;
  title: string;
  subtitle: string;
  terms: string[];
  validFrom: string | null;
  validTo: string | null;
  /** La dueña del regalo en Stampee. La recepción confirma que es ella. */
  customerName: string;
};

export type AdventCouponCheck = { ok: true; quote: AdventCouponQuote } | { ok: false; message: string };

export function quoteOfReward(reward: StudioAdventReward): AdventCouponQuote | null {
  if (reward.kind !== "coupon" || reward.code === null) return null;
  return {
    code: reward.code,
    dayLabel: reward.dayLabel,
    title: reward.title,
    subtitle: reward.subtitle,
    terms: reward.terms,
    validFrom: reward.validFrom,
    validTo: reward.validTo,
    customerName: reward.customerName,
  };
}

const MONTHS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
function day(ymd: string): string {
  const [, m, d] = ymd.split("-").map(Number);
  return `${d} ${MONTHS[(m ?? 1) - 1] ?? ""}`.trim();
}

/** El día de Bogotá de un instante ISO. */
export function bogotaDay(iso: string): string {
  return new Date(Date.parse(iso) - 5 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

/**
 * ¿Se puede usar este regalo en una cita de `date`?
 *
 * `usedByThisAccount`: la cuenta ya lo tenía guardado (se está corrigiendo).
 * Un cupón marcado usado a mano ("Marcar usado" en Fidelidad o la ficha) el
 * mismo día de la cita también vale: es el flujo de antes de que existiera el
 * escáner, y la clienta no lo usó en otra parte.
 */
export function checkAdventCoupon(
  reward: StudioAdventReward | null,
  input: { code: string; date: EaLocalDate; usedByThisAccount: boolean },
): AdventCouponCheck {
  if (reward === null) {
    return { ok: false, message: `No hay ningún regalo de Adviento con el código ${input.code}.` };
  }
  const quote = quoteOfReward(reward);
  if (quote === null) {
    return { ok: false, message: "Este regalo no es un descuento: no se cobra en la cuenta." };
  }
  switch (reward.status) {
    case "expired":
      return { ok: false, message: `Este regalo venció${reward.validTo ? ` el ${day(reward.validTo)}` : ""}.` };
    case "transferred":
      return { ok: false, message: "Este regalo ya se le regaló a otra persona." };
    case "redeemed": {
      const sameDay = reward.redeemedAt !== null && bogotaDay(reward.redeemedAt) === input.date;
      if (!input.usedByThisAccount && !sameDay) {
        const when = reward.redeemedAt ? ` el ${day(bogotaDay(reward.redeemedAt))}` : "";
        return { ok: false, message: `Este regalo ya se usó${when}.` };
      }
      break;
    }
    case "available":
      break;
  }
  if (reward.validFrom !== null && input.date < reward.validFrom) {
    return { ok: false, message: `Este regalo se puede usar desde el ${day(reward.validFrom)}.` };
  }
  if (reward.validTo !== null && input.date > reward.validTo) {
    return { ok: false, message: `Este regalo venció el ${day(reward.validTo)}.` };
  }
  return { ok: true, quote };
}

// ── Cuánto descuenta ───────────────────────────────────────────────────────

/** Lo que descuenta el cupón, o `0` con la razón para mostrarla. */
export type AdventCouponDiscount = { discount: number; note: string | null };

type Rule = (lines: readonly PromoLineInput[], date: EaLocalDate) => AdventCouponDiscount;

const none = (note: string): AdventCouponDiscount => ({ discount: 0, note });
const services = (lines: readonly PromoLineInput[]) => lines.filter((l) => l.kind === "servicio");
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
const COMBO_IDS = new Set(COMBO_COMPOSITION.map((c) => c.pricingId));
const FEET_ONLY = new Set(["traditional-feet", "semi-permanent-feet", "feet-cleanup-only"]);
/** "Semi en adelante": ni tradicional ni solo limpieza. */
const BELOW_SEMI = new Set([
  "traditional-hands",
  "traditional-feet",
  "traditional-hands-feet",
  "hands-cleanup-only",
  "feet-cleanup-only",
  "hands-feet-cleanup",
]);
const REFILLS = new Set(["acrylic-refill", "builder-gel-refill", "polygel-refill"]);

/** Las reglas del calendario 2026, por el día que dice la puerta. */
const RULES: Record<number, Rule> = {
  // Press-on a $80.000 cualquier día: el precio de Sábado de press-on.
  2: (lines) => {
    const quote = ruleQuote(lines, "sabado-press");
    return quote ? { discount: quote.discount, note: null } : none("La cuenta no tiene un montaje press-on.");
  },
  // 10% en los servicios, como la primera visita.
  4: (lines) => {
    const { discount } = servicesPercentDiscount(lines, 10);
    return discount > 0 ? { discount, note: null } : none("La cuenta no tiene servicios.");
  },
  // Diseño en 2 uñas o nail art en 1 uña, hasta $20.000.
  8: (lines) => {
    const design = sum(lines.filter((l) => l.pricingId === "design-per-nail").map((l) => l.listPrice));
    return design > 0
      ? { discount: Math.min(design, 20_000), note: null }
      : none("Agrega el diseño en Adicionales para descontarlo.");
  },
  // Combo semi manos + semi pies a $85.000, de lunes a jueves.
  10: (lines, date) => {
    const weekday = weekdayOf(date);
    if (weekday < 1 || weekday > 4) return none("Este regalo es solo de lunes a jueves.");
    const combo = lines.find((l) => l.kind === "servicio" && l.pricingId === "semi-permanent-hands-feet");
    let base: number | null = combo ? combo.listPrice : null;
    if (base === null) {
      const hands = lines.find((l) => l.kind === "servicio" && l.pricingId === "semi-permanent-hands");
      const feet = lines.find((l) => l.kind === "servicio" && l.pricingId === "semi-permanent-feet");
      if (hands && feet) base = hands.listPrice + feet.listPrice;
    }
    if (base === null) return none("La cuenta no tiene semi manos + semi pies.");
    return base > 85_000 ? { discount: base - 85_000, note: null } : none("El combo ya cuesta $85.000 o menos.");
  },
  // Dúo: $10.000 con un servicio de semi en adelante. La acompañante nueva se
  // cobra en su propia cuenta (su 10% de primera visita y sus $10.000 a mano).
  12: (lines) => {
    const ok = services(lines).some((l) => l.pricingId !== null && !BELOW_SEMI.has(l.pricingId));
    return ok
      ? { discount: 10_000, note: "Confirma que vino con su acompañante nueva el mismo día." }
      : none("El Dúo pide un servicio de semipermanente en adelante.");
  },
  // Flash: 15% en el servicio (no en adicionales).
  14: (lines) => {
    const { discount } = servicesPercentDiscount(lines, 15);
    return discount > 0 ? { discount, note: null } : none("La cuenta no tiene servicios.");
  },
  // Retoque con $10.000 menos.
  16: (lines) => {
    const refill = services(lines).find((l) => l.pricingId !== null && REFILLS.has(l.pricingId));
    return refill
      ? { discount: Math.min(10_000, refill.listPrice), note: null }
      : none("La cuenta no tiene un retoque.");
  },
  // Pies a precio de Miércoles de pies cualquier día, con un servicio de manos.
  18: (lines) => {
    const quote = ruleQuote(lines, "miercoles-pies");
    if (!quote) return none("La cuenta no tiene pies tradicionales o semi.");
    const withHands = services(lines).some(
      (l) => l.pricingId !== null && (COMBO_IDS.has(l.pricingId) || !FEET_ONLY.has(l.pricingId)),
    );
    return withHands ? { discount: quote.discount, note: null } : none("Este regalo pide también un servicio de manos.");
  },
};

/** Cuánto descuenta el cupón sobre estos renglones el día de la cita. Nunca más que el subtotal. */
export function adventCouponDiscount(
  quote: Pick<AdventCouponQuote, "dayLabel">,
  lines: readonly PromoLineInput[],
  date: EaLocalDate,
  subtotal: number,
): AdventCouponDiscount {
  const rule = RULES[quote.dayLabel];
  if (rule === undefined) {
    return none("El panel no sabe calcular este regalo: escribe el total a mano.");
  }
  const out = rule(lines, date);
  return { discount: Math.max(0, Math.min(out.discount, subtotal)), note: out.note };
}
