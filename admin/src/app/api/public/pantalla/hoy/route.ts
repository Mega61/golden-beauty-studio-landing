import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

import { daySummary } from "@/lib/day-summary";
import { createCachedEaClient } from "@/lib/ea/client";
import { instantToEaDate } from "@/lib/ea/datetime";
import { providerWorkingPlanExceptions } from "@/lib/ea/mapping";
import { constantTimeEquals } from "@/lib/webhook-verify";

/**
 * `GET /admin/api/public/pantalla/hoy` — el día del estudio en puras horas,
 * para una pantalla de escritorio. Solo lectura.
 *
 * No hay sesión porque quien pregunta es un aparato, no una persona: pide
 * `Authorization: Bearer <PANTALLA_TOKEN>`. Esa llave no abre nada más, y lo
 * que devuelve no identifica a nadie (ver `lib/day-summary.ts`).
 *
 * Sin `PANTALLA_TOKEN`, o con uno de menos de 32 caracteres, la ruta está
 * apagada. Apagada y llave errada responden el mismo 404.
 *
 * Lee con la caché de la agenda (citas 15 s, lo demás 60 s) para no gastar el
 * cupo de EA que comparte con la reserva pública.
 */
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" } as const;
const MIN_TOKEN_LENGTH = 32;

export async function GET(req: NextRequest) {
  if (!authorized(req.headers.get("authorization"))) {
    return NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
  }

  try {
    const now = new Date();
    const date = instantToEaDate(now);
    const client = createCachedEaClient();
    const [providers, appointments, unavailabilities, blockedPeriods] = await Promise.all([
      client.providers.list(),
      client.appointments.list({ from: date, till: date }),
      client.unavailabilities.list(),
      client.blockedPeriods.list(),
    ]);

    const summary = daySummary({
      now,
      // Un perfil sin servicios no atiende a nadie (la reserva pública tampoco lo
      // ofrece): su horario no puede contar como hueco. Sus citas sí se cuentan.
      providers: providers.filter((p) => (p.services ?? []).length > 0).map((p) => ({
        id: p.id,
        name: "",
        workingPlan: p.settings?.workingPlan ?? null,
        workingPlanExceptions: providerWorkingPlanExceptions(p),
      })),
      appointments,
      unavailabilities,
      blockedPeriods,
    });
    return NextResponse.json(summary, { headers: NO_STORE });
  } catch (error) {
    // El detalle va al log del contenedor; afuera, solo que no se pudo.
    console.error("[public/pantalla/hoy] no se pudo leer de EA", error);
    return NextResponse.json({ error: "unavailable" }, { status: 503, headers: NO_STORE });
  }
}

function authorized(header: string | null): boolean {
  const token = process.env.PANTALLA_TOKEN ?? "";
  if (token.length < MIN_TOKEN_LENGTH) return false;
  return constantTimeEquals(header ?? "", `Bearer ${token}`);
}
