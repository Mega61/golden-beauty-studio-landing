import type { LoyaltyCard } from "@/lib/stampee/model";

/**
 * **El premio de la tarjeta de sellos, en la cuenta.**
 *
 * La tarjeta de Golden se llena con 8 sellos y su premio es "15% en tu
 * siguiente servicio". Hasta 2026-12-15 el botón "Aplicar premio" solo cerraba
 * la tarjeta en Stampee y el descuento había que escribirlo a mano al cobrar:
 * nadie se acordaba (una clienta, 2026-12-12, salió con el 10 % de primera
 * visita puesto a mano en vez del 15 %). Desde entonces el premio es una promo más de
 * la cuenta (`lib/promos.ts`): se pone solo y compite con las otras — no se
 * acumulan, gana la mayor (decisión de la dueña, 2026-12-15).
 *
 * Pura y sin `server-only`: la usan la hoja y el servidor.
 *
 * ## Cuándo le toca
 *
 * - **Tarjeta llena** (`lista`) llenada en una visita anterior: el premio se
 *   aplica en esta cuenta y el servidor cierra la tarjeta en Stampee al
 *   guardarla (`needsRedeem`).
 * - **Ninguna tarjeta cuyo premio ya se cobró en otra cuenta** (`used`): desde
 *   2026-12-27 la visita del 15 % no le pone sello a la Golden Rosé, así que
 *   sin esto la cita siguiente lo volvería a ver pendiente.
 * - **Tarjeta ya canjeada** con el botón, y la clienta **no ha vuelto** desde
 *   ese día: es la cuenta que se iba a llevar el descuento. "No ha vuelto" se
 *   lee de los sellos: cada visita cerrada le pone un sello a la tarjeta nueva,
 *   con el día de la visita. Un sello entre el día del canje y el de esta cita
 *   es una visita que ya se llevó (o se perdió) el premio. Sin guardar nada
 *   nuevo, y una cuenta reabierta el mismo día lo sigue viendo.
 *
 * Un premio que no es un porcentaje ("kit sorpresa" de Golden Rosé) no es un
 * descuento: no entra.
 */

/** El `slug` del premio en `lib/promos.ts` y al principio del motivo guardado. */
export const LOYALTY_REWARD_SLUG = "premio-tarjeta";

/** Hasta cuántos días después del canje se espera la cita que lo usa. */
export const REDEEMED_REWARD_WINDOW_DAYS = 90;

export type LoyaltyRewardQuote = {
  /** El id de la tarjeta en Stampee. */
  cardId: string;
  /** 15 = 15 % sobre los servicios. */
  percent: number;
  rewardName: string;
  /** `true` = la tarjeta sigue llena en Stampee y hay que canjearla al cobrar. */
  needsRedeem: boolean;
};

/** "15% en tu siguiente servicio" → 15. `null` si el premio no es un porcentaje. */
export function rewardPercent(rewardName: string | null | undefined): number | null {
  const match = /(\d{1,3})\s*%/.exec(rewardName ?? "");
  if (match === null) return null;
  const percent = Number(match[1]);
  return percent > 0 && percent <= 100 ? percent : null;
}

function minusDays(day: string, days: number): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d - days)).toISOString().slice(0, 10);
}

/**
 * El premio que le toca a la cita del día `appointmentDay` (`YYYY-MM-DD`), con
 * todas las tarjetas de la clienta. `null` = ninguno.
 *
 * Primero uno ya canjeado (ya se le prometió), después una tarjeta llena.
 */
export function pendingLoyaltyReward(
  cards: readonly LoyaltyCard[],
  appointmentDay: string,
  used?: { byCard: ReadonlyMap<string, number>; appointmentId: number },
): LoyaltyRewardQuote | null {
  const since = minusDays(appointmentDay, REDEEMED_REWARD_WINDOW_DAYS);
  // Ya cobrado en OTRA cuenta (`listLoyaltyRewardUses()`): no vuelve a tocar.
  // La misma cuenta reabierta sí lo sigue viendo.
  const usedElsewhere = (c: LoyaltyCard) => {
    const by = used?.byCard.get(c.id);
    return by !== undefined && by !== used?.appointmentId;
  };
  const visitedBetween = (from: string) =>
    cards.some((c) => {
      const day = c.lastVisitDay ?? null;
      return day !== null && day >= from && day < appointmentDay;
    });

  const redeemed = cards
    .filter((c) => c.stage === "canjeada" && rewardPercent(c.rewardName) !== null && !usedElsewhere(c))
    .filter((c) => {
      const day = c.redeemedDay ?? null;
      return day !== null && day >= since && day <= appointmentDay && !visitedBetween(day);
    })
    .sort((a, b) => (b.redeemedDay ?? "").localeCompare(a.redeemedDay ?? ""));
  if (redeemed.length > 0) return quoteOf(redeemed[0], false);

  // Llena, pero no en esta misma visita: el sello que la llenó es de una cita
  // anterior. Sin esto, reabrir la cuenta de la visita que la llenó le daría
  // el premio a esa misma visita.
  const full = cards.find(
    (c) =>
      c.stage === "lista" &&
      rewardPercent(c.rewardName) !== null &&
      (c.lastVisitDay ?? "") < appointmentDay,
  );
  return full === undefined ? null : quoteOf(full, true);
}

function quoteOf(card: LoyaltyCard, needsRedeem: boolean): LoyaltyRewardQuote {
  return { cardId: card.id, percent: rewardPercent(card.rewardName)!, rewardName: card.rewardName, needsRedeem };
}

/** El motivo que se guarda: `premio-tarjeta · <id de la tarjeta>`. */
export function loyaltyRewardReasonText(cardId: string): string {
  return `${LOYALTY_REWARD_SLUG} · ${cardId}`;
}

/** El id de la tarjeta de un motivo guardado, o `null` si el motivo no es el premio. */
export function loyaltyCardFromReason(reason: string | null | undefined): string | null {
  const prefix = `${LOYALTY_REWARD_SLUG} · `;
  if (!reason?.startsWith(prefix)) return null;
  const id = reason.slice(prefix.length).trim();
  return id === "" ? null : id;
}

// ── La tarjeta que sigue: Golden Rosé ───────────────────────────────────────
//
// Pedido de la dueña (2026-12-27): la clienta que se lleva el 15 % de su
// tarjeta llena sale con la tarjeta **Golden Rosé** ya creada, con solo los 2
// sellos de regalo de la campaña. La visita del 15 % **no** le pone sello: es
// la visita de la tarjeta vieja (el CRM se la cuenta a la canjeada). Las
// siguientes visitas sí caen en la Golden Rosé. Si en esa cuenta ganó otra
// promo, la Golden Rosé se emite igual (`hasFullCardWaiting`) y el 15 % sigue
// pendiente para otra visita.

/** El nombre de la campaña de Stampee que sigue a una tarjeta del 15 %. */
export const NEXT_CARD_CAMPAIGN_NAME = "Golden Rosé";

const normalizeName = (name: string) =>
  name.normalize("NFD").replace(/\p{M}/gu, "").trim().toLowerCase();

/**
 * La campaña de la tarjeta que sigue, si está prendida en Stampee. Se busca por
 * el nombre (sin tildes ni mayúsculas): `null` si no está o la apagaron, y
 * entonces no se emite nada.
 */
export function nextCardCampaign<C extends { id: string; name: string; isEnabled: boolean }>(
  campaigns: readonly C[],
): C | null {
  const wanted = normalizeName(NEXT_CARD_CAMPAIGN_NAME);
  return campaigns.find((c) => c.isEnabled && normalizeName(c.name) === wanted) ?? null;
}

/**
 * ¿La primera tarjeta ya no tiene dónde poner sellos? Llena (`lista`) desde una
 * visita anterior, con premio de %. Entonces la Golden Rosé se emite aunque en
 * esta cuenta haya ganado otra promo (dueña, 2026-12-27): el 15 % queda
 * guardado para otra visita, pero las visitas necesitan una tarjeta donde caer.
 */
export function hasFullCardWaiting(cards: readonly LoyaltyCard[], appointmentDay: string): boolean {
  return cards.some(
    (c) => c.stage === "lista" && rewardPercent(c.rewardName) !== null && (c.lastVisitDay ?? "") < appointmentDay,
  );
}
