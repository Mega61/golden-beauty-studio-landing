import type { AccountTip, CommissionEntryDetail } from "@/db/repositories/commission-entry";
import type {
  BasisPoints,
  CommissionRun,
  CommissionRunStatus,
  Cop,
  FinanceItemKind,
} from "@/db/types";

/**
 * De filas de `commission_entry` a lo que la pantalla dibuja.
 *
 * Vive acá y no en `lib/` porque `admin/src/lib/**` pertenece a otros paquetes
 * (A1 y B1) y este no puede escribir ahí. Es puro, sin React y sin base de
 * datos, así que mudarlo el día que la propiedad lo permita es un `git mv` — es
 * la misma nota que dejó `components/ui/format.ts`.
 *
 * **Nada se calcula acá que no sea una suma de enteros ya decididos.** Las
 * tasas las aplicó `lib/commission.ts` y quedaron congeladas en cada fila; esto
 * agrupa y suma. Que la suma esté en una función pura y testeada, en vez de
 * dentro del componente, es lo que hace que un total equivocado se vea en un
 * test rojo y no en una quincena mal pagada.
 */

/** Un renglón de la cuenta, con su comisión, listo para la tabla. */
export type SettlementLine = {
  itemId: number;
  kind: FinanceItemKind;
  /** Nombre del servicio, la nota del renglón manual, o un rótulo genérico. */
  label: string;
  qty: number;
  base: Cop;
  rateBp: BasisPoints | null;
  amount: Cop;
  /** `true` = ninguna regla aplicó: cero **marcado**. */
  flagged: boolean;
};

/** Una cita del periodo, con lo que aporta a la liquidación. */
export type SettlementAppointment = {
  eaAppointmentId: number;
  /** `YYYY-MM-DD` de la cita, o `null` si la fila no la tenía. */
  date: string | null;
  base: Cop;
  amount: Cop;
  /** La propina de la cita que le toca a esta técnica. No es comisión: va aparte. */
  tip: Cop;
  flagged: boolean;
  /**
   * Cortesía de la casa: no se cobró y la comisión se calculó sobre el precio
   * de lista. La pantalla la rotula "cortesía".
   */
  houseCourtesy: boolean;
  lines: SettlementLine[];
};

/** La liquidación de una técnica en la quincena. */
export type ProviderSettlement = {
  eaProviderId: number;
  name: string;
  /** Su comisión: la suma de sus entradas del periodo. */
  amount: Cop;
  /**
   * Sus propinas del periodo. Entraron por la caja del estudio y son 100 % de
   * ella, así que se le pagan junto con la comisión.
   */
  tips: Cop;
  /** Lo que hay que pagarle: comisión + propinas. */
  toPay: Cop;
  /**
   * Propinas que se le deben de una quincena ya pagada.
   *
   * Hasta `TIPS_IN_PAYOUT_SINCE` la liquidación no sumaba propinas: una
   * quincena pagada antes de esa fecha pagó solo la comisión, y sus propinas
   * siguen pendientes. Cero en cualquier otro caso.
   */
  tipsOwed: Cop;
  /** Sobre cuánto cobrado se calculó. */
  base: Cop;
  appointments: number;
  flagged: number;
  /** `null` = todavía no se ha liquidado la quincena de esta técnica. */
  status: CommissionRunStatus | null;
  runId: number | null;
  /** El total de **comisión** que quedó guardado en `commission_run` (sin propinas). */
  runTotal: Cop | null;
  /**
   * `true` = el total guardado no coincide con la suma de las entradas.
   *
   * Pasa cuando una cuenta cambió después de liquidar y todavía nadie
   * recalculó. La pantalla lo dice en vez de mostrar la cifra guardada como si
   * fuera la buena: las dos son ciertas y la diferencia es justo lo que hay que
   * resolver antes de pagar.
   */
  stale: boolean;
  /** Quincena pagada cuando la liquidación todavía no sumaba propinas. */
  paidBeforeTips: boolean;
  detail: SettlementAppointment[];
};

export type SettlementNames = {
  /** `ea_provider_id` → nombre. Lo trae EA; vacío si no respondió. */
  providers: ReadonlyMap<number, string>;
  /** `ea_service_id` → nombre. Igual. */
  services: ReadonlyMap<number, string>;
};

const SIN_NOMBRE = "Profesional";

/**
 * Desde cuándo "pagada" incluye las propinas.
 *
 * Antes de este arreglo la liquidación mostraba solo la comisión y las propinas
 * se quedaban en la caja del estudio. Una quincena marcada pagada antes de esta
 * fecha **no** las pagó, y la pantalla lo tiene que decir.
 */
export const TIPS_IN_PAYOUT_SINCE = new Date("2026-12-05T05:00:00Z"); // 5 dic, 00:00 Bogotá

/**
 * Cómo se llama un renglón cuando EA no contestó.
 *
 * Un `#31` no le sirve a nadie para revisar una liquidación, pero es mejor que
 * dejar la celda vacía: dice que hay un renglón y con qué id buscarlo. Y el
 * renglón manual trae su propia nota, que es obligatoria justamente para esto.
 */
function labelFor(entry: CommissionEntryDetail, services: ReadonlyMap<number, string>): string {
  if (entry.itemKind === "manual") {
    const note = (entry.note ?? "").trim();
    return note === "" ? "Renglón manual" : note;
  }

  if (entry.eaServiceId !== null) {
    const name = services.get(entry.eaServiceId);
    if (name !== undefined) return name;
  }

  if (entry.pricingId !== null) return entry.pricingId;
  if (entry.itemKind === "adicional") return "Adicional";
  return entry.eaServiceId === null ? "Servicio" : `Servicio #${entry.eaServiceId}`;
}

/** `YYYY-MM-DD` de la cita, en el calendario que ya trae la fila. */
function dateOf(entry: { appointmentStartAt: Date | null }): string | null {
  if (entry.appointmentStartAt === null) return null;
  // El `DATETIME` lo devuelve el driver en la zona del proceso, que en la VM es
  // America/Bogota (`TZ` del contenedor). Se corta con los getters locales por
  // eso mismo: `toISOString()` lo pasaría a UTC y una cita de las 8 p. m. del
  // día 15 aparecería en el 16.
  const at = entry.appointmentStartAt;
  const month = String(at.getMonth() + 1).padStart(2, "0");
  const day = String(at.getDate()).padStart(2, "0");
  return `${at.getFullYear()}-${month}-${day}`;
}

/**
 * Cuánto de una propina le toca a cada técnica.
 *
 * Una sola técnica se la lleva entera. A cuatro manos se parte por partes
 * iguales —no hay un dato mejor: el combo reparte la comisión por el trabajo de
 * cada una, pero la clienta deja la propina por la cita— y el peso impar va a
 * la principal, para que la suma dé exacta.
 */
export function splitTip(tip: AccountTip): Array<[number, Cop]> {
  const { eaProviderId: primary, secondaryEaProviderId: secondary } = tip;
  if (primary === null) return secondary === null ? [] : [[secondary, tip.tip]];
  if (secondary === null || secondary === primary) return [[primary, tip.tip]];
  const half = Math.floor(tip.tip / 2);
  return [
    [primary, tip.tip - half],
    [secondary, half],
  ];
}

/**
 * Las liquidaciones de la quincena, una por técnica.
 *
 * El orden es **por monto descendente**: la pregunta de la pantalla es "cuánto
 * le pago a cada una el 15", así que arriba va la cifra más grande y no el id
 * más bajo. A igual monto, por nombre, para que el orden no baile entre dos
 * recargas.
 *
 * Una técnica con liquidación guardada y sin entradas también aparece: su total
 * es cero y eso es información — significa que su quincena se liquidó y no
 * quedó nada que pagarle, que no es lo mismo que no haberla liquidado.
 */
export function buildSettlements(
  entries: readonly CommissionEntryDetail[],
  runs: readonly CommissionRun[],
  names: SettlementNames,
  tips: readonly AccountTip[] = [],
): ProviderSettlement[] {
  const byProvider = new Map<number, ProviderSettlement>();
  const appointments = new Map<string, SettlementAppointment>();

  function appointmentFor(
    settlement: ProviderSettlement,
    row: { eaAppointmentId: number; appointmentStartAt: Date | null },
    houseCourtesy: boolean,
  ): SettlementAppointment {
    const key = `${settlement.eaProviderId}:${row.eaAppointmentId}`;
    let appointment = appointments.get(key);
    if (appointment === undefined) {
      appointment = {
        eaAppointmentId: row.eaAppointmentId,
        date: dateOf(row),
        base: 0,
        amount: 0,
        tip: 0,
        flagged: false,
        houseCourtesy,
        lines: [],
      };
      appointments.set(key, appointment);
      settlement.detail.push(appointment);
      settlement.appointments += 1;
    }
    return appointment;
  }

  function settlementFor(eaProviderId: number): ProviderSettlement {
    let settlement = byProvider.get(eaProviderId);
    if (settlement === undefined) {
      settlement = {
        eaProviderId,
        name: names.providers.get(eaProviderId) ?? `${SIN_NOMBRE} #${eaProviderId}`,
        amount: 0,
        tips: 0,
        toPay: 0,
        tipsOwed: 0,
        base: 0,
        appointments: 0,
        flagged: 0,
        status: null,
        runId: null,
        runTotal: null,
        stale: false,
        paidBeforeTips: false,
        detail: [],
      };
      byProvider.set(eaProviderId, settlement);
    }
    return settlement;
  }

  for (const entry of entries) {
    const settlement = settlementFor(entry.eaProviderId);
    const flagged = entry.commissionRuleId === null;

    settlement.amount += entry.amount;
    settlement.base += entry.baseAmount;
    if (flagged) settlement.flagged += 1;

    const appointment = appointmentFor(settlement, entry, entry.houseCourtesy);

    appointment.base += entry.baseAmount;
    appointment.amount += entry.amount;
    appointment.flagged = appointment.flagged || flagged;
    appointment.lines.push({
      itemId: entry.itemId,
      kind: entry.itemKind,
      label: labelFor(entry, names.services),
      qty: entry.qty,
      base: entry.baseAmount,
      rateBp: entry.rateBp,
      amount: entry.amount,
      flagged,
    });
  }

  // Después de las entradas, para que la propina caiga en la fila de su cita.
  // Una cita con propina y sin comisión (la pagó entera una tarjeta regalo, o
  // quedó sin regla) igual aparece: la propina se le debe de todas formas.
  for (const tip of tips) {
    for (const [eaProviderId, share] of splitTip(tip)) {
      const settlement = settlementFor(eaProviderId);
      settlement.tips += share;
      appointmentFor(settlement, tip, false).tip += share;
    }
  }

  for (const run of runs) {
    const settlement = settlementFor(run.ea_provider_id);
    settlement.status = run.status;
    settlement.runId = run.id;
    settlement.runTotal = run.total;
    settlement.stale = run.total !== settlement.amount;
    settlement.paidBeforeTips =
      run.status === "pagada" && (run.paid_at === null || run.paid_at < TIPS_IN_PAYOUT_SINCE);
  }

  for (const settlement of byProvider.values()) {
    settlement.toPay = settlement.amount + settlement.tips;
    settlement.tipsOwed = settlement.paidBeforeTips ? settlement.tips : 0;
    settlement.detail.sort((a, b) => (a.date ?? "").localeCompare(b.date ?? ""));
  }

  return [...byProvider.values()].sort(
    (a, b) => b.toPay - a.toPay || a.name.localeCompare(b.name, "es-CO"),
  );
}

/** El total de la quincena: lo que sale del estudio en comisiones. */
export function settlementsTotal(settlements: readonly ProviderSettlement[]): Cop {
  let total = 0;
  for (const settlement of settlements) total += settlement.amount;
  return total;
}

/** Las propinas de la quincena: plata de las técnicas que hay que devolverles. */
export function settlementsTips(settlements: readonly ProviderSettlement[]): Cop {
  let tips = 0;
  for (const settlement of settlements) tips += settlement.tips;
  return tips;
}

/** La base sobre la que se calculó todo: lo cobrado que sí comisiona. */
export function settlementsBase(settlements: readonly ProviderSettlement[]): Cop {
  let base = 0;
  for (const settlement of settlements) base += settlement.base;
  return base;
}
