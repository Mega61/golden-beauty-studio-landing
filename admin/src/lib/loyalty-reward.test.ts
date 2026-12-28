import { describe, expect, it } from "vitest";

import type { LoyaltyCard } from "@/lib/stampee/model";
import { summarizeCard } from "@/lib/stampee/model";
import {
  loyaltyCardFromReason,
  hasFullCardWaiting,
  loyaltyRewardReasonText,
  nextCardCampaign,
  pendingLoyaltyReward,
  rewardPercent,
} from "./loyalty-reward";

const PREMIO = "15% en tu siguiente servicio";

function card(over: Partial<LoyaltyCard> & { id: string }): LoyaltyCard {
  return {
    uniqueId: `u-${over.id}`,
    campaignId: "c",
    campaignName: "Golden Beauty Studio",
    rewardName: PREMIO,
    stage: "en-curso",
    stamps: 3,
    totalStamps: 8,
    remaining: 5,
    gifted: { welcome: 2, winBack: 0 },
    fromVisits: 1,
    issuedAt: null,
    lastVisitAt: null,
    redeemedAt: null,
    lastVisitDay: null,
    redeemedDay: null,
    ...over,
  };
}

describe("rewardPercent", () => {
  it("lee el porcentaje del premio", () => {
    expect(rewardPercent(PREMIO)).toBe(15);
    expect(rewardPercent("20 % de descuento")).toBe(20);
  });
  it("un premio que no es porcentaje no es descuento", () => {
    expect(rewardPercent("kit sorpresa")).toBeNull();
    expect(rewardPercent("")).toBeNull();
    expect(rewardPercent(null)).toBeNull();
  });
});

describe("pendingLoyaltyReward", () => {
  it("tarjeta llena de una visita anterior: el premio va en esta cuenta y hay que canjearla", () => {
    const llena = card({ id: "a", stage: "lista", stamps: 8, remaining: 0, lastVisitDay: "2026-12-03" });
    expect(pendingLoyaltyReward([llena], "2026-12-24")).toEqual({
      cardId: "a",
      percent: 15,
      rewardName: PREMIO,
      needsRedeem: true,
    });
  });

  it("la visita que llenó la tarjeta no se lleva el premio", () => {
    const llena = card({ id: "a", stage: "lista", stamps: 8, remaining: 0, lastVisitDay: "2026-12-12" });
    expect(pendingLoyaltyReward([llena], "2026-12-12")).toBeNull();
  });

  it("canjeada con el botón y la clienta no ha vuelto: le toca, sin canjear de nuevo", () => {
    const canjeada = card({ id: "a", stage: "canjeada", redeemedDay: "2026-12-08", lastVisitDay: "2026-12-03" });
    expect(pendingLoyaltyReward([canjeada], "2026-12-24")).toMatchObject({ cardId: "a", needsRedeem: false });
  });

  it("ya cobrado en otra cuenta: la cita siguiente no lo vuelve a ver (la Golden Rosé no tiene sello de esa visita)", () => {
    const canjeada = card({ id: "a", stage: "canjeada", redeemedDay: "2026-12-24", lastVisitDay: "2026-12-03" });
    const rose = card({ id: "r", campaignName: "Golden Rosé", rewardName: "kit sorpresa", stamps: 2, lastVisitDay: null });
    const byCard = new Map([["a", 129]]);
    expect(pendingLoyaltyReward([canjeada, rose], "2027-01-10", { byCard, appointmentId: 140 })).toBeNull();
    // La misma cuenta reabierta lo sigue viendo.
    expect(pendingLoyaltyReward([canjeada, rose], "2026-12-24", { byCard, appointmentId: 129 })).toMatchObject({
      cardId: "a",
      needsRedeem: false,
    });
  });

  it("canjeada y ya volvió después: esa visita ya se lo llevó", () => {
    const canjeada = card({ id: "a", stage: "canjeada", redeemedDay: "2026-12-08", lastVisitDay: "2026-11-17" });
    const nueva = card({ id: "b", lastVisitDay: "2026-12-12" });
    expect(pendingLoyaltyReward([canjeada, nueva], "2026-12-20")).toBeNull();
  });

  it("la cuenta del día del canje lo sigue viendo aunque ya tenga el sello de esa visita", () => {
    const canjeada = card({ id: "a", stage: "canjeada", redeemedDay: "2026-12-15", lastVisitDay: "2026-12-01" });
    const nueva = card({ id: "b", lastVisitDay: "2026-12-15" });
    expect(pendingLoyaltyReward([canjeada, nueva], "2026-12-15")).toMatchObject({ cardId: "a" });
  });

  it("un canje viejo ya no cuenta", () => {
    const canjeada = card({ id: "a", stage: "canjeada", redeemedDay: "2026-08-01" });
    expect(pendingLoyaltyReward([canjeada], "2026-12-15")).toBeNull();
  });

  it("un premio que no es descuento (Golden Rosé) no entra", () => {
    const kit = card({ id: "a", stage: "lista", remaining: 0, rewardName: "kit sorpresa", lastVisitDay: "2026-12-01" });
    expect(pendingLoyaltyReward([kit], "2026-12-15")).toBeNull();
  });

  it("primero el ya canjeado, después la llena", () => {
    const canjeada = card({ id: "a", stage: "canjeada", redeemedDay: "2026-12-10" });
    const llena = card({ id: "b", stage: "lista", remaining: 0, lastVisitDay: "2026-12-01" });
    expect(pendingLoyaltyReward([llena, canjeada], "2026-12-15")?.cardId).toBe("a");
  });
});

describe("el motivo guardado", () => {
  it("lleva el id de la tarjeta y se lee de vuelta", () => {
    expect(loyaltyRewardReasonText("abc-1")).toBe("premio-tarjeta · abc-1");
    expect(loyaltyCardFromReason("premio-tarjeta · abc-1")).toBe("abc-1");
    expect(loyaltyCardFromReason("primera-visita")).toBeNull();
    expect(loyaltyCardFromReason(null)).toBeNull();
  });
});

describe("summarizeCard — los días de la tarjeta", () => {
  it("usa el día de la visita que manda Stampee, no la hora en que se escribió", () => {
    const summary = summarizeCard(
      {
        id: "a",
        uniqueId: "u",
        campaignId: null,
        campaignName: "Golden",
        stamps: 8,
        status: "Redeemed",
        completedDate: "2026-12-08",
        templateSnapshot: { totalStamps: 8, rewardName: PREMIO },
        history: [
          // Escrito a la 1 a. m. del 13 (hora de Bogotá), por la visita del 12.
          { type: "stamp_add", amount: 1, timestamp: Date.UTC(2026, 11, 13, 6), date: "2026-12-12" },
          { type: "redeem", amount: 0, timestamp: Date.UTC(2026, 11, 14, 15), date: "2026-12-14" },
        ],
      },
      undefined,
    );
    expect(summary.lastVisitDay).toBe("2026-12-12");
    expect(summary.redeemedDay).toBe("2026-12-14");
  });

  it("sin `date`, el día en Bogotá de la hora", () => {
    const summary = summarizeCard(
      {
        id: "a",
        uniqueId: "u",
        campaignId: null,
        campaignName: "Golden",
        stamps: 3,
        status: "Active",
        history: [{ type: "stamp_add", amount: 1, timestamp: Date.UTC(2026, 11, 13, 3) }],
      },
      undefined,
    );
    expect(summary.lastVisitDay).toBe("2026-12-12");
  });
});

describe("nextCardCampaign", () => {
  const camp = (id: string, name: string, isEnabled = true) => ({ id, name, isEnabled });

  it("encuentra Golden Rosé aunque cambien tildes, mayúsculas o espacios", () => {
    const campaigns = [camp("a", "Golden Beauty Studio"), camp("b", " golden rose ")];
    expect(nextCardCampaign(campaigns)?.id).toBe("b");
    expect(nextCardCampaign([camp("c", "GOLDEN ROSÉ")])?.id).toBe("c");
  });
  it("apagada o inexistente: no hay tarjeta que emitir", () => {
    expect(nextCardCampaign([camp("b", "Golden Rosé", false)])).toBeNull();
    expect(nextCardCampaign([camp("a", "Golden Beauty Studio"), camp("w", "Te extrañamos!")])).toBeNull();
  });
});

describe("hasFullCardWaiting", () => {
  it("llena desde una visita anterior: hay que darle la Golden Rosé aunque no use el 15 %", () => {
    const llena = card({ id: "a", stage: "lista", stamps: 8, remaining: 0, lastVisitDay: "2026-12-03" });
    expect(hasFullCardWaiting([llena], "2026-12-24")).toBe(true);
  });
  it("la visita que la llenó todavía no; tampoco una en curso ni una de kit", () => {
    expect(hasFullCardWaiting([card({ id: "a", stage: "lista", lastVisitDay: "2026-12-24" })], "2026-12-24")).toBe(false);
    expect(hasFullCardWaiting([card({ id: "b" })], "2026-12-24")).toBe(false);
    const kit = card({ id: "k", stage: "lista", rewardName: "kit sorpresa", lastVisitDay: "2026-12-03" });
    expect(hasFullCardWaiting([kit], "2026-12-24")).toBe(false);
  });
});
