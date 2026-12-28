"use server";

import { revalidatePath } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { z } from "zod";

import { getDb } from "@/db/client";
import { repositories } from "@/db/repositories";
import type { NewAppointmentFinanceItem } from "@/db/types";
import { instantToEaLocal, type EaLocalDateTime } from "@/lib/ea";
import { createCachedEaClient, createEaClient } from "@/lib/ea/client";
import { ForbiddenError, requireCapability, requireOwnProvider } from "@/lib/dal";
import { can } from "@/lib/auth-policy";
import {
  TicketError,
  assertPaymentsCoverCharge,
  computeTicketTotals,
  ticketFromEnteredTotal,
  validateHouseCourtesyClose,
  validateTicketClose,
} from "@/lib/ticket";
import { sumEntries } from "@/jobs/commission-run";
import { recordEditAdjustment, refreshDayCloseTotals } from "@/jobs/day-close";
import { upsertAppointmentFinance } from "@/jobs/snapshot";
import {
  DRAFT_VERSION,
  FIRST_VISIT_SLUG,
  MAX_ADDITIONAL_SERVICES,
  draftToItems,
  draftToPayments,
  promoDateOf,
  resolveDiscount,
  tipMethodFor,
  tipNeedsMethod,
  type ResolvedDiscount,
  type TicketDraft,
  type TicketPricing,
} from "@/components/ticket/draft";
import type {
  CloseTicketInput,
  CloseTicketResult,
  AdventLookupResult,
  GiftCardLookupResult,
} from "@/components/ticket/types";
import type { AccountPaymentMethod, PaymentMethod } from "@/db/types";
import { canOpenAccount } from "@/lib/attendance";
import { formatCOP } from "@/components/ui/format";
import {
  checkGiftCard,
  giftCardRedeemRef,
  normalizeGiftCode,
  redeemErrorMessage,
  releaseSettled,
  type GiftCardCheck,
  type GiftCardQuote,
} from "@/lib/gift-cards";
import { availableDeposit, depositExcess } from "@/lib/deposits";
import { isPrepaidMethod, moneyPaymentsOf, pushableAmountOf } from "@/lib/ingest-payload";
import {
  getGiftCardByCode,
  invalidateLoyalty,
  loadLoyalty,
  loadLoyaltyWithin,
  issueNextCard,
  redeemCard,
  listAdventRewards,
  redeemAdventReward,
  redeemGiftCard,
  unredeemAdventReward,
  unredeemGiftCard,
  type GiftCardDto,
} from "@/lib/stampee/client";
import { clientsForPhone } from "@/lib/stampee/model";
import {
  loyaltyCardFromReason,
  pendingLoyaltyReward,
  rewardPercent,
  type LoyaltyRewardQuote,
} from "@/lib/loyalty-reward";
import type { StudioAdventReward } from "@/lib/stampee/advent";
import {
  adventCodeFromReason,
  checkAdventCoupon,
  normalizeAdventCode,
  type AdventCouponCheck,
  type AdventCouponQuote,
} from "@/lib/stampee/advent-coupons";
import { marcarCompletadaAlCerrar } from "./attendance";
import { loadCatalogForClose } from "./catalog-server";
import { detectFirstVisit, type FirstVisitStatus } from "./first-visit";

/**
 * **Cerrar la cuenta de una cita.** Es la única escritura de este paquete.
 *
 * ## Devuelve los errores, no los lanza
 *
 * Una excepción dentro de una Server Action llega al navegador como un digest
 * opaco en producción — un identificador y nada más. Este flujo necesita que el
 * cliente distinga tres desenlaces, porque la cola de reintentos se comporta
 * distinto en cada uno:
 *
 * | Desenlace | `retryable` | Qué hace la cola |
 * | --- | --- | --- |
 * | guardó | — | limpia el borrador |
 * | el servidor dijo que no | `false` | saca de la cola, **conserva** el borrador |
 * | no se pudo ahora | `true` | deja en la cola y reintenta |
 *
 * Un error de validación devuelto como reintentable dejaría el celular
 * golpeando el mismo error cada quince segundos hasta que alguien abra la
 * consola. Uno de red devuelto como definitivo perdería la cuenta.
 *
 * Los `redirect()` de Next sí tienen que propagarse: por eso cada `catch` pasa
 * primero por `unstable_rethrow`.
 *
 * ## Ningún precio llega del navegador
 *
 * Lo que manda la hoja son ids y cantidades. Los precios los pone el catálogo
 * de EA acá, en el servidor, y los renglones los arma `draftToItems()` — la
 * misma función que usó el cliente para pintar el total, así que lo que se ve y
 * lo que se guarda no pueden divergir. Un navegador manipulado puede pedir un
 * servicio que no le corresponde; no puede fijar cuánto vale.
 *
 * ## Las observaciones no viajan a EA
 *
 * **A Easy!Appointments no se le escriben ni las notas ni el servicio
 * realizado.** Las notas de una cita en EA se copian a la `description` del
 * evento de Google, que está compartido en solo lectura a un correo personal:
 * una observación interna sobre una clienta no puede terminar ahí. Y reescribir
 * `id_services` dispararía la notificación de "tu cita cambió" por algo que ya
 * pasó. EA guarda la reserva; el panel guarda la entrega.
 *
 * **La única excepción es el estado**, y es solo el estado: después de guardar,
 * la cita pasa a `Completada` (`marcarCompletadaAlCerrar()` en `attendance.ts`,
 * un `PUT` con `{ status }` y nada más). Sin eso una cita atendida y cobrada se
 * quedaba `Reservada` en EA para siempre, y la historia y la inasistencia
 * —que leen el estado de EA— contaban a cada clienta como nueva y dividían la
 * tasa por citas que nadie sabía cómo terminaron. Es mejor esfuerzo: si EA no
 * contesta, la cuenta igual queda guardada y la reconciliación nocturna lo
 * reintenta. El `PUT` sí sincroniza el evento de Google (cuyo contenido no
 * cambia), y EA avisa por correo "la cita cambió" a la clienta si tiene correo
 * y a la técnica si tiene sus notificaciones de EA prendidas.
 *
 * ## Corregir una cuenta que ya se sincronizó
 *
 * Se puede, y es el mismo botón. Lo único distinto pasa por debajo: la
 * diferencia de lo cobrado queda como `ticket.adjust` en la bitácora y la
 * sincronización de la noche la manda a Actual como movimiento aparte, porque
 * Actual no cambia el monto de algo ya importado. Corregir una cuenta así es
 * de la dueña (`cuenta:corregir-tras-cierre`), y la propina no viaja en el
 * ajuste.
 *
 * ## Cortesía de la casa
 *
 * Con `houseCourtesy` la cuenta se cierra con cobro cero, sin pagos ni propina,
 * motivo `cortesia` y la marca `is_house_courtesy` (migración `026`); la
 * liquidación le paga a la profesional sobre el precio de lista. **Tocar una
 * cortesía es de la dueña** (`cortesia:otorgar`): marcarla, mantenerla al
 * editar la cuenta, o quitarla. Una técnica que pudiera mantenerla podría
 * sumarle adicionales a una cuenta que nadie paga y cobrar comisión por ellos.
 *
 * ## Promos
 *
 * La hoja manda **si** aplicar la promo (`applyPromo`) y si la cerró como
 * primera visita (`firstVisit`); nunca cuánto. El descuento lo vuelve a
 * calcular `resolveDiscount()` —la misma función que pintó la hoja— con el
 * catálogo de acá y el día de la cita según EA, y se guarda como el `discount`
 * de la cuenta con el motivo `promo` (migración `027`) y la promo en
 * `variance_reason`. La cortesía gana siempre: con la casilla no hay promo.
 *
 * La primera visita **no** se reemplaza por lo que diga el historial: la
 * técnica cobró con lo que vio en la hoja, y cambiarlo acá movería un cobro que
 * ya se hizo. Se revisa el historial igual y se anota si coincidía, para que
 * un 10 % marcado a mano se vea como tal en la bitácora y en el reporte de
 * variación.
 *
 * ## Tarjeta regalo
 *
 * La hoja manda **solo el código** (`giftCardCode`). Acá se lee la tarjeta
 * fresca de Stampee y se valida (`checkGiftCard()`): activa, vigente el día de
 * la cita, y —si es promocional y solo para clientas nuevas— con el historial
 * de acuerdo. Después:
 *
 * - **Pagada** (`funded`): es un pago `bono` por lo que cubra
 *   (`draftToPayments()`); el resto va con los métodos de la hoja. Es plata que
 *   entró el día de la venta, así que no viaja otra vez a Actual. Registrarla
 *   es cobrar: pide `cuenta:cobrar`.
 * - **Promocional**: es un descuento que compite con la promo
 *   (`resolveDiscount()`), con motivo `promo` y `bono TR-…` en el texto.
 *
 * La redención se hace en Stampee **antes** de escribir la cuenta, con la
 * cuenta como llave (`ea-appt:<id>`, idempotente). Si la escritura falla, se
 * deshace. Si la cuenta tenía otra tarjeta —o se le quitó—, la anterior se
 * libera (`unredeem`) también antes, y vuelve a redimirse si la escritura
 * falla. La cuenta guarda el código en `gift_card_code` para poder hacerlo.
 *
 * ## Regalo de Adviento
 *
 * Igual que la tarjeta promocional: la hoja manda solo el código (`adventCode`,
 * escaneado del QR de la clienta). Acá se lee fresco de Stampee y se valida
 * (`checkAdventCoupon()`); el descuento lo calcula `resolveDiscount()` con la
 * regla de su puerta y compite con la promo y la tarjeta (gana el mayor). Si
 * gana, se marca usado en Stampee **antes** de escribir, con la cuenta como
 * referencia, y se deshace si la escritura falla. El código queda en el texto
 * del motivo (`adviento GB-XXXX · día N`): de ahí se relee para liberarlo si la
 * cuenta se corrige y deja de usarlo.
 *
 * ## Adelanto
 *
 * Lo que la clienta pagó antes de la cita (`appointment_deposit`, migración
 * `034`) se lee **acá**, de la base: la hoja lo muestra pero no lo manda. Es
 * un pago `abono` por lo que alcance después de la tarjeta; el resto va con
 * los métodos de la hoja. Esa plata viajó a Actual el día en que entró, así
 * que no viaja otra vez. Un adelanto mayor que lo que queda por cobrar no se
 * trunca: se rechaza hasta que alguien registre la devolución de la
 * diferencia, porque esa plata ya está en Actual.
 */

const REASONS = ["cambio_servicio", "adicionales", "cortesia", "correccion", "otro"] as const;
const METHODS = ["efectivo", "transferencia", "otro"] as const;

/** Un peso más que esto es un dedo pegado, no un cobro. */
const MAX_PESOS = 99_999_999;

const InputSchema = z.object({
  eaAppointmentId: z.number().int().positive(),
  performedServiceId: z.number().int().positive().nullable(),
  extras: z.record(z.string().regex(/^\d+$/), z.number().int().min(1).max(999)),
  manual: z
    .object({
      note: z.string().max(500),
      amount: z.number().int().min(-MAX_PESOS).max(MAX_PESOS),
    })
    .nullable(),
  totalOverride: z.number().int().min(0).max(MAX_PESOS).nullable(),
  varianceReasonCode: z.enum(REASONS).nullable(),
  varianceReason: z.string().max(500),
  notes: z.string().max(4000),
  payments: z
    .array(z.object({ method: z.enum(METHODS), amount: z.number().int().min(0).max(MAX_PESOS) }))
    .max(METHODS.length),
  tip: z.number().int().min(0).max(MAX_PESOS),
  // Opcional: un borrador que quedó en la cola antes de esta versión no lo trae,
  // y ausente es **no** — la cuenta se cobra como siempre.
  houseCourtesy: z.boolean().optional(),
  // Lo mismo con lo de las promos y los servicios agregados: ausente es no /
  // ninguno, que es lo que la técnica vio en una hoja de antes.
  additionalServiceIds: z
    .array(z.number().int().positive())
    .max(MAX_ADDITIONAL_SERVICES)
    .optional(),
  applyPromo: z.boolean().optional(),
  firstVisit: z.boolean().optional(),
  // Solo el código. Ausente o `null` = sin tarjeta (y la que tuviera, se libera).
  giftCardCode: z.string().max(40).nullable().optional(),
  // Solo el id. Ausente o `null` = sin premio de la tarjeta de sellos.
  loyaltyCardId: z.string().max(64).nullable().optional(),
  // Solo el código. Ausente o `null` = sin regalo (y el que tuviera, se libera).
  adventCode: z.string().max(20).nullable().optional(),
  clientRequestId: z.string().max(64),
});

function rechazo(message: string): CloseTicketResult {
  return { ok: false, retryable: false, message };
}

function masTarde(message: string): CloseTicketResult {
  return { ok: false, retryable: true, message };
}

export async function cerrarCuenta(input: CloseTicketInput): Promise<CloseTicketResult> {
  const parsed = InputSchema.safeParse(input);

  if (!parsed.success) {
    // No se le devuelve el detalle de zod a la pantalla: son rutas de campo que
    // no significan nada para la técnica. El detalle va al log del servidor,
    // que es donde alguien lo va a buscar.
    console.error("[hoy] cuenta con forma inválida", parsed.error.issues);
    return rechazo("La cuenta llegó incompleta. Vuelve a abrirla y guarda de nuevo.");
  }

  const data = parsed.data;
  const houseCourtesy = data.houseCourtesy === true;

  const rawGiftCode = (data.giftCardCode ?? "").trim();
  const giftCode = rawGiftCode === "" ? null : normalizeGiftCode(rawGiftCode);
  if (rawGiftCode !== "" && giftCode === null) {
    return rechazo("El código de la tarjeta regalo no es válido. Es TR- y ocho letras o números.");
  }
  if (houseCourtesy && giftCode !== null) {
    return rechazo("Una cortesía de la casa no usa tarjeta regalo: quita una de las dos.");
  }
  const rawAdventCode = (data.adventCode ?? "").trim();
  const adventCode = rawAdventCode === "" ? null : normalizeAdventCode(rawAdventCode);
  if (rawAdventCode !== "" && adventCode === null) {
    return rechazo("El código del regalo de Adviento no es válido. Es GB- y cuatro letras o números.");
  }
  if (houseCourtesy && adventCode !== null) {
    return rechazo("Una cortesía de la casa no usa regalos de Adviento: quita uno de los dos.");
  }

  let session;
  try {
    session = await requireCapability("cuenta:cerrar-propia");
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ForbiddenError) return rechazo("Tu rol no puede cerrar cuentas.");
    console.error("[hoy] no se pudo verificar la sesión", error);
    return masTarde("No se pudo verificar la sesión.");
  }

  // El método de pago es una capacidad aparte (`TICKET_STAFF_COBRA`). Se
  // **rechaza** en vez de descartarlo en silencio: guardar la cuenta sin el
  // método que la técnica sí registró la dejaría creyendo que quedó cobrada.
  const puedeCobrar = can(session.role, "cuenta:cobrar", { staffCobra: staffCobra() });
  if (data.payments.length > 0 && !puedeCobrar) {
    return rechazo("En este estudio el método de pago lo registra recepción.");
  }

  // `getDb()` y `createEaClient()` **lanzan** si falta una variable de entorno.
  // Un throw acá llegaría al navegador como un digest opaco y la cola lo
  // trataría como red caída, reintentando para siempre contra un contenedor mal
  // configurado. Se convierte en un desenlace explícito, que además queda en el
  // log del servidor con el nombre de la variable.
  let db;
  let ea;
  try {
    db = getDb();
    ea = createEaClient();
  } catch (error) {
    unstable_rethrow(error);
    console.error("[hoy] el panel está mal configurado", error);
    return rechazo("El panel no está bien configurado. Avisa a administración.");
  }

  // --- La cita, desde EA (es quien manda sobre de quién es) ---------------
  let appointment;
  try {
    appointment = await ea.appointments.get(data.eaAppointmentId);
  } catch (error) {
    unstable_rethrow(error);
    // Sin la cita no se puede saber de quién es, y "no sé" se contesta que no.
    // Es transitorio: el reintento la va a encontrar cuando EA vuelva.
    return masTarde("La agenda no respondió. Se reintenta solo.");
  }

  try {
    await requireOwnProvider(appointment.providerId);
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ForbiddenError) return rechazo("Esta cita no es tuya.");
    throw error;
  }

  // --- La fila de plata ----------------------------------------------------
  //
  // Puede no existir: EA no reintenta sus webhooks y el reconcile corre de
  // noche. `upsertAppointmentFinance()` de B4 es el único lugar donde se crea, y
  // congela el precio con su marca; duplicar esa lógica acá sería tener dos
  // reglas para el mismo snapshot.
  const repos = repositories(db);
  let financeId: number;
  let existing;
  // Los pagos que la cuenta ya tenía, para la bitácora: el "antes" de una
  // corrección tiene que decir con qué se había cobrado, y eso ya no vive en la
  // fila del encabezado.
  let existingPayments: { method: AccountPaymentMethod; amount: number }[] = [];
  // Lo que la clienta ya pagó por adelantado, sin lo devuelto.
  let deposit = 0;
  try {
    const outcome = await upsertAppointmentFinance({ db, ea }, appointment, "reconcile");
    financeId = outcome.financeId;
    existing = await repos.appointmentFinance.findById(financeId);
    existingPayments = await repos.appointmentPayments.listByFinanceId(financeId);
    deposit = availableDeposit(await repos.appointmentDeposits.listByAppointment(data.eaAppointmentId));
  } catch (error) {
    unstable_rethrow(error);
    console.error("[hoy] no se pudo asegurar la fila de plata", error);
    return masTarde("La base no respondió. Se reintenta solo.");
  }

  if (existing === undefined) {
    return masTarde("La cuenta desapareció entre dos consultas. Se reintenta solo.");
  }

  // Antes del cierre diario, para que el mensaje sea el del permiso y no otro.
  // `existing` y no la entrada: quitarle la marca a una cortesía ya guardada
  // también es decidir sobre ella.
  if (
    (houseCourtesy || existing.is_house_courtesy === 1) &&
    !can(session.role, "cortesia:otorgar")
  ) {
    return rechazo(
      existing.is_house_courtesy === 1
        ? "Esta cuenta es una cortesía de la casa. Solo la dueña la puede cambiar."
        : "Solo la dueña puede cerrar una cuenta como cortesía de la casa.",
    );
  }

  // Una cancelada no se cobra: la pantalla ya no ofrece el botón, pero un
  // borrador viejo en la cola del celular o una pantalla abierta desde antes de
  // cancelar todavía pueden llegar. Definitivo, no reintentable.
  if (!canOpenAccount(appointment.status, existing.closed_at !== null)) {
    return rechazo(
      "La cita está cancelada, así que no hay cuenta que cerrar. Si sí se cobró algo, cámbiale el estado en la agenda primero.",
    );
  }

  // Una cuenta que ya llegó a Actual **se puede corregir** (desde 2026-11-09;
  // antes exigía un ajuste aparte desde Caja). La diferencia viaja sola como
  // ajuste en la sincronización de la noche (`recordEditAdjustment()`), así que
  // acá solo se decide quién puede y qué no tiene arreglo por ese camino.
  const synced = existing.pushed_to_ingest_at !== null;
  if (synced && !can(session.role, "cuenta:corregir-tras-cierre")) {
    return rechazo("Esta cuenta ya se sincronizó con Actual. Solo la dueña la puede corregir.");
  }

  // --- Los renglones, valorados acá ---------------------------------------
  const catalog = await loadCatalogForClose(db, ea).catch((error: unknown) => {
    unstable_rethrow(error);
    return null;
  });

  if (catalog === null) return masTarde("No se pudo leer el catálogo de EA. Se reintenta solo.");

  const draft: TicketDraft = {
    version: DRAFT_VERSION,
    eaAppointmentId: data.eaAppointmentId,
    performedServiceId: data.performedServiceId,
    additionalServices: data.additionalServiceIds ?? [],
    extras: data.extras,
    manual: data.manual,
    totalOverride: data.totalOverride,
    varianceReasonCode: data.varianceReasonCode,
    varianceReason: data.varianceReason,
    notes: data.notes,
    payments: data.payments,
    tip: data.tip,
    houseCourtesy,
    applyPromo: data.applyPromo === true,
    firstVisit: data.firstVisit === true,
    giftCardCode: giftCode,
    loyaltyCardId: data.loyaltyCardId ?? null,
    adventCode,
    updatedAt: Date.now(),
  };

  // --- La tarjeta regalo, fresca de Stampee -------------------------------
  const redeemRef = giftCardRedeemRef(data.eaAppointmentId);
  let giftCard: GiftCardDto | null = null;
  let giftQuote: GiftCardQuote | null = null;
  if (giftCode !== null) {
    const lookup = await loadGiftCardFor(ea, appointment, giftCode, redeemRef);
    if (lookup.kind === "later") return masTarde(lookup.message);
    if (!lookup.check.ok) return rechazo(lookup.check.message);
    if (lookup.check.quote.funded && !puedeCobrar) {
      return rechazo("Esta tarjeta regalo es un pago: la registra recepción al cobrar.");
    }
    giftCard = lookup.card;
    giftQuote = lookup.check.quote;
  }

  // --- El premio de la tarjeta de sellos, fresco de Stampee ----------------
  //
  // Solo si la hoja lo trajo y la promo va prendida: sin eso no descuenta nada
  // y no hay que preguntarle a Stampee.
  let loyaltyReward: LoyaltyRewardQuote | null = null;
  if (draft.loyaltyCardId && draft.applyPromo && !houseCourtesy) {
    const lookup = await loadLoyaltyRewardFor(
      ea,
      appointment,
      draft.loyaltyCardId,
      loyaltyCardFromReason(existing.variance_reason),
      db,
      data.eaAppointmentId,
    );
    if (lookup.kind === "later") return masTarde(lookup.message);
    if (lookup.kind === "gone") return rechazo(lookup.message);
    loyaltyReward = lookup.reward;
  }

  // --- La tarjeta que gasta esta visita, con o sin el 15 % -----------------
  //
  // Regla de la dueña (2026-12-27): la visita que sigue a la tarjeta llena
  // gasta el premio aunque gane otra promo (el 15 % se pierde), no le pone
  // sello a ninguna tarjeta y le emite la Golden Rosé. Una cuenta que ya gastó
  // una tarjeta la conserva al reabrirse; las demás solo la buscan al cerrarse
  // por primera vez, para que corregir una cuenta vieja no cierre tarjetas.
  const savedSpentCard = existing.loyalty_card_id ?? null;
  let spentCard: { cardId: string; needsRedeem: boolean } | null =
    savedSpentCard !== null
      ? { cardId: savedSpentCard, needsRedeem: false }
      : loyaltyReward !== null
        ? { cardId: loyaltyReward.cardId, needsRedeem: loyaltyReward.needsRedeem }
        : null;
  if (spentCard === null && existing.closed_at === null) {
    spentCard = await spentCardFor(db, ea, appointment, data.eaAppointmentId);
  }

  // --- El regalo de Adviento, fresco de Stampee ---------------------------
  const previousAdvent =
    existing.variance_reason_code === "promo" ? adventCodeFromReason(existing.variance_reason) : null;
  let adventReward: StudioAdventReward | null = null;
  let adventQuote: AdventCouponQuote | null = null;
  if (adventCode !== null) {
    const lookup = await loadAdventFor(appointment, adventCode, previousAdvent === adventCode);
    if (lookup.kind === "later") return masTarde(lookup.message);
    if (!lookup.check.ok) return rechazo(lookup.check.message);
    adventReward = lookup.reward;
    adventQuote = lookup.check.quote;
  }

  const pricing: TicketPricing = {
    bookedServiceId: existing.booked_service_id,
    bookedSnapshot: existing.service_price_snapshot,
    // El día de la cita según EA, no el de hoy ni el que diga el navegador: la
    // promo del miércoles es de la cita del miércoles.
    promoDate: promoDateOf(appointment.start),
    giftCard: giftQuote,
    loyaltyReward,
    advent: adventQuote,
  };

  const { items } = draftToItems(draft, catalog, pricing);

  let totals;
  let resolved: ResolvedDiscount | null = null;
  try {
    if (houseCourtesy) {
      // La cortesía no tiene total escrito, ni motivo que elegir, ni promo: el
      // total es cero y el motivo es ella misma. Lo que no puede traer
      // (propina, pago) lo rechaza `lib/ticket.ts`, no esta función.
      totals = validateHouseCourtesyClose({ items, tip: data.tip, payments: data.payments });
    } else {
      const subtotal = computeTicketTotals(items, 0, data.tip).subtotal;
      resolved = resolveDiscount(draft, items, subtotal, pricing);
      totals =
        data.totalOverride === null
          ? validateTicketClose({
              items,
              discount: resolved.discount,
              tip: data.tip,
              varianceReasonCode: resolved.varianceReasonCode,
            })
          : // `ticketFromEnteredTotal()` traduce "cobré esto" a un descuento,
            // rechaza escribir de más y —con el motivo que se le pasa— exige
            // uno si quedó por debajo de la lista. Antes el motivo no se le
            // pasaba, y un total escrito por debajo de la lista se rechazaba
            // aunque la técnica hubiera elegido el motivo.
            ticketFromEnteredTotal(items, data.totalOverride, data.tip, {
              varianceReasonCode: resolved.varianceReasonCode,
            });
    }
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof TicketError) return rechazo(error.message);
    throw error;
  }

  // El 10 % lo decidió la hoja; acá solo se anota si el historial estaba de
  // acuerdo. Una sola consulta y solo cuando hace falta: EA corta a 100
  // peticiones cada 120 s y todo el panel es una sola IP.
  let firstVisitCheck: FirstVisitStatus | null = null;
  if (resolved?.promo?.slug === FIRST_VISIT_SLUG) {
    firstVisitCheck = await detectFirstVisit(ea, appointment);
  }

  // --- La escritura --------------------------------------------------------
  const now = new Date();
  // Se cobra siempre el mismo día: `paid_at` cae en la fecha de la cita, no en
  // la hora en que la técnica alcanzó a cerrar la cuenta. Sin método de pago
  // registrado no hay plata recibida todavía, así que queda `null` — es lo que
  // la pantalla de Caja tiene que reclamarle a recepción.
  // Los pagos definitivos los resuelve el servidor, no la pantalla: con un solo
  // método el monto es **todo lo cobrado**, y el total definitivo lo acaba de
  // calcular esta función. Con dos, los montos vienen escritos y solo se
  // verifican.
  if (houseCourtesy && deposit > 0) {
    return rechazo(
      `Esta cita tiene un adelanto de ${formatCOP(deposit)}. Una cortesía no cobra nada: ` +
        "devuelve el adelanto primero (Caja → Adelantos) o cierra la cuenta cobrada.",
    );
  }
  let payments = houseCourtesy
    ? []
    : draftToPayments(draft, totals.amountCharged, giftQuote, deposit);

  // La tarjeta que de verdad se usa: una pagada, si cubrió algo; una
  // promocional, si su descuento fue el que ganó. Una que no se usa (la promo
  // descontaba más, un total escrito a mano) no se redime: queda para otra visita.
  const bonoPaid = payments.find((payment) => payment.method === "bono")?.amount ?? 0;

  // Un adelanto mayor que lo que queda por cobrar: la diferencia es plata de la
  // clienta que ya está en Actual. No se trunca callado: se devuelve y se anota.
  const excess = houseCourtesy ? 0 : depositExcess(deposit, totals.amountCharged - bonoPaid);
  if (excess > 0) {
    return rechazo(
      `El adelanto (${formatCOP(deposit)}) es más que lo que queda por cobrar ` +
        `(${formatCOP(Math.max(totals.amountCharged - bonoPaid, 0))}). Registra la devolución de ` +
        `${formatCOP(excess)} en Caja → Adelantos y vuelve a guardar.`,
    );
  }

  // Quien no registra métodos (la técnica sin `TICKET_STAFF_COBRA`) no deja la
  // cuenta medio pagada con el adelanto: queda sin cobrar entera, y el
  // adelanto se aplica cuando recepción la cobra.
  const prepaidPaid = payments
    .filter((payment) => isPrepaidMethod(payment.method))
    .reduce((sum, payment) => sum + payment.amount, 0);
  if (!puedeCobrar && moneyPaymentsOf(payments).length === 0 && prepaidPaid < totals.amountCharged) {
    payments = [];
  }
  const usedGift =
    giftQuote === null
      ? null
      : giftQuote.funded
        ? bonoPaid > 0
          ? { code: giftQuote.code, funded: true, amountUsed: bonoPaid }
          : null
        : resolved?.giftCard
          ? { code: giftQuote.code, funded: false, amountUsed: resolved.giftCard.discount }
          : null;

  // La tarjeta pagó todo y la clienta dejó propina: esa propina es plata que
  // entró al cajón o al banco, y viaja a Actual con su método.
  const tipMethod = houseCourtesy ? null : tipMethodFor(draft, payments);
  if (tipNeedsMethod(draft, payments)) {
    return rechazo(
      puedeCobrar
        ? "La tarjeta regalo cubre toda la cuenta. Elige cómo dejó la propina: efectivo, transferencia u otro."
        : "La propina con tarjeta regalo la registra recepción, con su método.",
    );
  }

  if (
    prepaidPaid > 0 &&
    prepaidPaid < totals.amountCharged &&
    payments.length > 0 &&
    moneyPaymentsOf(payments).length === 0
  ) {
    const what =
      bonoPaid > 0 && prepaidPaid > bonoPaid
        ? "La tarjeta regalo y el adelanto cubren"
        : bonoPaid > 0
          ? "La tarjeta regalo cubre"
          : "El adelanto cubre";
    return rechazo(
      `${what} ${formatCOP(prepaidPaid)}. Elige cómo pagó la clienta el resto ` +
        `(${formatCOP(totals.amountCharged - prepaidPaid)}).`,
    );
  }

  // Quien puede registrar el método **tiene** que registrarlo: una cuenta
  // cobrada sin método no puede viajar a Actual y se queda en Caja como
  // pendiente hasta que alguien se acuerde (dos cuentas del 2026-11-05 así).
  // Quien no puede —la técnica sin `TICKET_STAFF_COBRA`— guarda igual y el
  // método lo completa recepción, que sí cae acá.
  if (puedeCobrar && !houseCourtesy && totals.amountCharged > 0 && payments.length === 0) {
    return rechazo("Elige cómo pagó la clienta: efectivo, transferencia u otro.");
  }

  try {
    assertPaymentsCoverCharge(payments, totals.amountCharged);
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof TicketError) return rechazo(error.message);
    throw error;
  }

  // Lo que viajó a Actual es lo cobrado **menos** lo que pagó una tarjeta
  // regalo: esa plata viajó el día de la venta. Un ajuste se mide sobre eso.
  const pushedBefore = pushableAmountOf(existing.amount_charged, existingPayments);
  const pushedAfter = pushableAmountOf(totals.amountCharged, payments);

  if (synced && pushedBefore !== pushedAfter) {
    // Un ajuste sale con el método de la cuenta y nunca de una cortesía
    // (`buildIngestAdjustment()`): sin esto quedaría registrado un ajuste que
    // no puede viajar, y Actual se quedaría con la cifra vieja sin que nadie lo
    // note.
    if (houseCourtesy) {
      return rechazo(
        "Esta cuenta ya llegó a Actual con su cobro, así que ya no se puede volver cortesía. " +
          "Corrige el total y escribe el motivo.",
      );
    }
    if (moneyPaymentsOf(payments).length === 0) {
      return rechazo("Esta cuenta ya llegó a Actual: para corregir el total elige el método de pago.");
    }
  }

  const paidAt = payments.length === 0 ? null : (existing.appointment_start_at ?? now);

  const rows: Omit<NewAppointmentFinanceItem, "appointment_finance_id">[] = totals.lines.map(
    (line) => ({
      kind: line.kind,
      ea_service_id: line.eaServiceId ?? null,
      pricing_id: line.pricingId ?? null,
      qty: line.qty,
      unit_price_snapshot: line.unitPriceSnapshot,
      line_total: line.lineTotal,
      note: line.note ?? null,
    }),
  );

  // Una cortesía se registra con el motivo `cortesia` siempre, lo haya elegido
  // alguien o no: es lo que la agrupa en la bitácora y en Diagnóstico sin tener
  // que leer la columna nueva. Sin texto libre — el motivo es la casilla. Una
  // promo, con `promo` y cuál fue; el resto, con lo que eligió la técnica.
  const varianceReasonCode = houseCourtesy ? "cortesia" : (resolved?.varianceReasonCode ?? null);
  const varianceText = houseCourtesy
    ? ""
    : resolved?.promo?.kind === "premio"
      ? resolved.varianceReason
      : resolved?.promo
      ? promoReasonText(resolved.promo.slug, firstVisitCheck)
      : resolved?.giftCard || resolved?.advent
        ? resolved.varianceReason
        : data.varianceReason;

  const patch = {
    performed_service_id: data.performedServiceId,
    discount: totals.discount,
    tip: totals.tip,
    amount_charged: totals.amountCharged,
    is_house_courtesy: houseCourtesy ? 1 : 0,
    // Shim de rollback, no fuente de verdad: la fuente es `appointment_payment`.
    // Con un solo método se escribe ése, y con dos queda en `null` — el código
    // de la imagen anterior lo muestra como "sin método", que es visible y
    // reclamable, en vez de afirmar un método que no fue.
    // `bono` no existe en la columna vieja: una cuenta pagada con tarjeta
    // queda como "sin método" para la imagen anterior, que es lo honesto.
    payment_method:
      payments.length === 1 && !isPrepaidMethod(payments[0].method)
        ? (payments[0].method as PaymentMethod)
        : null,
    paid_at: paidAt,
    service_notes: data.notes.trim() === "" ? null : data.notes,
    variance_reason_code: varianceReasonCode,
    // El CHECK `ck_af_variance_text_needs_code` rechaza un texto sin código: un
    // motivo huérfano no se puede agrupar en el reporte de variación, que es
    // para lo que existe.
    variance_reason:
      houseCourtesy || varianceReasonCode === null || varianceText.trim() === ""
        ? null
        : varianceText,
    closed_by: session.userId,
    closed_at: now,
    gift_card_code: usedGift?.code ?? null,
    tip_method: tipMethod,
    loyalty_card_id: spentCard?.cardId ?? null,
  } as const;

  // --- La comisión que ya se calculó sobre estos renglones -------------------
  //
  // Guardar reescribe los renglones (borra e inserta), y `fk_ce_item` es
  // RESTRICT: un renglón con comisión no se borra. Una quincena en borrador ya
  // tiene comisión calculada sobre cuentas que nadie terminó de corregir —las
  // dos del 2026-11-05 sin método de pago quedaron así, y cada guardada
  // rebotaba contra la llave y se reintentaba para siempre como "sin conexión".
  //
  // En borrador esa comisión todavía no es plata: se suelta, y "Recalcular" en
  // Comisiones la vuelve a calcular sobre los renglones nuevos (la cuenta sale
  // como cerrada sin comisión hasta entonces). Revisada o pagada, el total que
  // se revisó es el que se paga, y la cuenta ya no se corrige por acá.
  let draftCommissions: { id: number; commission_run_id: number | null }[];
  try {
    const commissions = await repos.commissionEntries.listForFinance(financeId);
    if (
      commissions.some(
        (entry) =>
          entry.status === "paid" || (entry.run_status !== null && entry.run_status !== "borrador"),
      )
    ) {
      return rechazo(
        "La comisión de esta cuenta ya está en una quincena revisada o pagada, así que ya no se puede corregir.",
      );
    }
    draftCommissions = commissions;
  } catch (error) {
    unstable_rethrow(error);
    console.error("[hoy] no se pudo leer la comisión de la cuenta", error);
    return masTarde("La base no respondió. Se reintenta solo.");
  }

  // --- El premio, canjeado en Stampee antes de escribir ---------------------
  //
  // Solo si fue el descuento que ganó y la tarjeta sigue llena. Si la escritura
  // falla después, la tarjeta queda canjeada pero el premio sigue pendiente
  // (la clienta no ha vuelto): el reintento lo vuelve a encontrar.
  if (resolved?.promo?.kind === "premio" && loyaltyReward?.needsRedeem) {
    const redeemed = await redeemCard(loyaltyReward.cardId, {
      actorName: `${session.name || session.email} (al cobrar)`,
      today: pricing.promoDate ?? instantToEaLocal(now).slice(0, 10),
    });
    if (!redeemed.ok) {
      console.error("[hoy] Stampee no canjeó la tarjeta de sellos", loyaltyReward.cardId, redeemed.message);
      return masTarde("Stampee no respondió para el premio de la tarjeta. Se reintenta solo.");
    }
  }

  // --- La tarjeta regalo, en Stampee, antes de escribir -------------------
  const previousCode = existing.gift_card_code ?? null;
  const previousAmount =
    existingPayments.find((payment) => payment.method === "bono")?.amount ?? existing.discount;
  let redeemedNow = false;
  let releasedPrevious = false;

  if (usedGift !== null) {
    const already = giftCard?.status === "redeemed" && giftCard.redeemedRef === redeemRef;
    if (!already) {
      const customer = await customerOf(ea, appointment.customerId);
      const redeemed = await redeemGiftCard(usedGift.code, {
        externalRef: redeemRef,
        amountUsedCop: usedGift.amountUsed,
        customer,
        date: pricing.promoDate ?? instantToEaLocal(now).slice(0, 10),
      });
      if (!redeemed.ok) {
        console.error("[hoy] Stampee no redimió la tarjeta", usedGift.code, redeemed.code, redeemed.message);
        // Un 4xx es definitivo (tarjeta usada, vencida, anulada…), con su texto;
        // sin respuesta, 5xx o la llave rechazada, se reintenta.
        const definitivo =
          redeemed.status !== null &&
          redeemed.status < 500 &&
          redeemed.status !== 401 &&
          redeemed.status !== 403 &&
          redeemed.status !== 429;
        return definitivo
          ? rechazo(redeemErrorMessage(redeemed.code, redeemed.status, usedGift.code))
          : masTarde("Stampee no respondió para la tarjeta regalo. Se reintenta solo.");
      }
      redeemedNow = true;
    }
  }

  if (previousCode !== null && previousCode !== (usedGift?.code ?? null)) {
    const released = await unredeemGiftCard(previousCode, { externalRef: redeemRef });
    // Solo el OK (o "ya estaba activa") y `REF_MISMATCH` (la tiene otra
    // cuenta) dejan esta cuenta libre de la tarjeta. Cualquier otra respuesta
    // no se adivina: se registra, se deshace lo de arriba y se reintenta.
    if (!releaseSettled(released)) {
      console.error(
        "[hoy] Stampee no liberó la tarjeta anterior",
        previousCode,
        released.ok ? null : released.code,
        released.ok ? null : released.message,
      );
      if (redeemedNow && usedGift !== null) await compensateRedeem(usedGift.code, redeemRef);
      return masTarde("Stampee no liberó la tarjeta regalo anterior. Se reintenta solo.");
    }
    if (!released.ok) {
      console.warn("[hoy] la tarjeta anterior ya la tenía otra cuenta; no se toca", previousCode);
    }
    releasedPrevious = released.ok;
  }

  // --- El regalo de Adviento, en Stampee, antes de escribir -----------------
  const usedAdvent = resolved?.advent ?? null;
  const adventRef = giftCardRedeemRef(data.eaAppointmentId);
  const actorName = session.name || session.email;
  let adventRedeemedNow = false;
  let adventReleased = false;

  // Deshace lo de Stampee si algo de aquí en adelante falla. Mejor esfuerzo.
  const undoStampee = async () => {
    if (redeemedNow && usedGift !== null) await compensateRedeem(usedGift.code, redeemRef);
    if (adventRedeemedNow && usedAdvent !== null) {
      const undone = await unredeemAdventReward(usedAdvent.code, { actorName });
      if (!undone.ok) console.error("[hoy] el regalo de Adviento quedó usado sin la cuenta", usedAdvent.code);
    }
    if (adventReleased && previousAdvent !== null) {
      const again = await redeemAdventReward(previousAdvent, { actorName, ticketRef: adventRef });
      if (!again.ok) console.error("[hoy] el regalo de Adviento anterior quedó libre sin la cuenta", previousAdvent);
    }
  };

  if (usedAdvent !== null && adventReward?.status !== "redeemed") {
    const redeemed = await redeemAdventReward(usedAdvent.code, { actorName, ticketRef: adventRef });
    if (!redeemed.ok) {
      console.error("[hoy] Stampee no marcó el regalo de Adviento", usedAdvent.code, redeemed.code, redeemed.message);
      await undoStampee();
      const definitivo = redeemed.status !== null && redeemed.status >= 400 && redeemed.status < 500 &&
        redeemed.status !== 401 && redeemed.status !== 403 && redeemed.status !== 429;
      return definitivo
        ? rechazo(redeemed.message)
        : masTarde("Stampee no respondió para el regalo de Adviento. Se reintenta solo.");
    }
    adventRedeemedNow = !redeemed.alreadyRedeemed;
  }

  if (previousAdvent !== null && previousAdvent !== (usedAdvent?.code ?? null)) {
    const released = await unredeemAdventReward(previousAdvent, { actorName });
    if (!released.ok) {
      console.error("[hoy] Stampee no liberó el regalo de Adviento anterior", previousAdvent, released.message);
      await undoStampee();
      return masTarde("Stampee no liberó el regalo de Adviento anterior. Se reintenta solo.");
    }
    adventReleased = true;
  }

  try {
    await db.transaction().execute(async (trx) => {
      const tx = repositories(trx);
      if (draftCommissions.length > 0) {
        await tx.commissionEntries.deletePending(draftCommissions.map((entry) => entry.id));
        // El total del borrador baja con lo que se soltó, para que Comisiones
        // no muestre una cifra que ninguna entrada respalda.
        const runIds = new Set(
          draftCommissions.flatMap((entry) =>
            entry.commission_run_id === null ? [] : [entry.commission_run_id],
          ),
        );
        for (const runId of runIds) {
          await tx.commissionRuns.setDraftTotal(
            runId,
            sumEntries(await tx.commissionEntries.listByRun(runId)),
          );
        }
      }
      await tx.appointmentFinanceItems.replaceForFinance(financeId, rows);
      await tx.appointmentPayments.replaceForFinance(
        financeId,
        payments.map((payment) =>
          payment.method === "bono"
            ? { method: payment.method, amount: payment.amount, gift_card_code: usedGift?.code ?? null }
            : { method: payment.method, amount: payment.amount },
        ),
      );
      await tx.appointmentFinance.update(financeId, patch);
      // La cuenta se puede corregir; lo que no se puede es corregirla sin dejar
      // huella. El antes y el después van completos, en la misma transacción:
      // una bitácora que se escribe aparte es una bitácora que puede faltar.
      await tx.auditLog.append({
        actorUserId: session.userId,
        action: existing.closed_at === null ? "ticket.close" : "ticket.update",
        entity: "appointment_finance",
        entityId: financeId,
        before: {
          performed_service_id: existing.performed_service_id,
          discount: existing.discount,
          tip: existing.tip,
          amount_charged: existing.amount_charged,
          is_house_courtesy: existing.is_house_courtesy,
          payments: existingPayments.map((payment) => ({
            method: payment.method,
            amount: payment.amount,
          })),
          closed_at: existing.closed_at,
          gift_card_code: previousCode,
        },
        after: {
          ...patch,
          giftCard: usedGift,
          advent: usedAdvent,
          // Lo disponible en adelantos al cerrar; el pago `abono` va en `payments`.
          deposit,
          clientRequestId: data.clientRequestId,
          // Las comisiones en borrador que se soltaron al reescribir los
          // renglones: "Recalcular" las vuelve a crear.
          commissionsReleased: draftCommissions.map((entry) => entry.id),
          // Qué promo se aplicó y con qué datos, para que una cuenta con
          // descuento automático se pueda explicar sin recalcular nada.
          promo:
            resolved?.promo == null
              ? null
              : {
                  slug: resolved.promo.slug,
                  discount: resolved.promo.discount,
                  date: pricing.promoDate ?? null,
                  firstVisitClaimed: draft.firstVisit,
                  firstVisitHistory: firstVisitCheck,
                },
        },
        reason: varianceReasonCode,
        at: now,
      });
      // Si la cuenta ya había llegado a Actual, la diferencia queda como
      // ajuste en la misma transacción: la corrección y su ajuste son una sola
      // cosa, o ninguna.
      if (synced) {
        // Sobre lo que viaja, no sobre lo cobrado: lo pagado con tarjeta
        // regalo nunca viajó desde esta cuenta.
        await recordEditAdjustment(trx, {
          financeId,
          before: pushedBefore,
          after: pushedAfter,
          actorUserId: session.userId,
          now,
        });
      }
    });
  } catch (error) {
    unstable_rethrow(error);
    console.error("[hoy] no se pudo guardar la cuenta", error);
    // La cuenta no quedó: la tarjeta tampoco. Se deshace lo que se hizo en
    // Stampee, en el orden inverso. Mejor esfuerzo: el reintento de la cola
    // vuelve a pasar por acá con la misma llave, que es idempotente.
    await undoStampee();
    if (releasedPrevious && previousCode !== null) {
      const again = await redeemGiftCard(previousCode, {
        externalRef: redeemRef,
        amountUsedCop: previousAmount,
        customer: null,
        date: pricing.promoDate ?? instantToEaLocal(now).slice(0, 10),
      });
      if (!again.ok) {
        console.error("[hoy] la tarjeta anterior quedó liberada sin la cuenta", previousCode, again.message);
      }
    }
    return masTarde("No se pudo guardar. Queda pendiente y se reintenta solo.");
  }

  // Una cuenta que ya estaba en el cierre de su día cambia los totales que
  // Caja muestra para cuadrar el cajón. Mejor esfuerzo: la cuenta ya quedó.
  if (existing.day_close_id !== null) {
    await refreshDayCloseTotals(db, existing.day_close_id);
  }

  await marcarCompletadaAlCerrar(ea, appointment);

  // --- La tarjeta que sigue: Golden Rosé ------------------------------------
  //
  // La visita gastó la tarjeta llena (con o sin el 15 %): si ganó otra promo,
  // la tarjeta se cierra igual en Stampee, y la clienta sale con la Golden Rosé
  // y sus 2 sellos de regalo. Esta visita no suma sello en ninguna. Mejor
  // esfuerzo: la cuenta ya quedó, y si Stampee falla se puede hacer a mano.
  if (spentCard !== null && savedSpentCard === null) {
    const today = pricing.promoDate ?? instantToEaLocal(now).slice(0, 10);
    if (spentCard.needsRedeem && resolved?.promo?.kind !== "premio") {
      const closedCard = await redeemCard(spentCard.cardId, {
        actorName: `${actorName} (al cobrar, ganó otra promo: el 15 % se pierde)`,
        today,
      });
      if (!closedCard.ok) {
        console.error("[hoy] Stampee no cerró la tarjeta llena", spentCard.cardId, closedCard.message);
      }
    }
    await darTarjetaSiguiente(ea, appointment, actorName, today);
  }

  revalidatePath("/hoy");

  return {
    ok: true,
    eaAppointmentId: data.eaAppointmentId,
    financeId,
    amountCharged: totals.amountCharged,
    tip: totals.tip,
    closedAt: instantToEaLocal(now),
  };
}

/**
 * El texto que acompaña al motivo `promo`: cuál fue, y —si fue el 10 % de
 * primera visita— si el historial lo respaldaba. `draftFromFinance()` lee el
 * prefijo para reabrir la cuenta con la casilla puesta, así que el slug va
 * siempre primero.
 */
function promoReasonText(slug: string, firstVisitCheck: FirstVisitStatus | null): string {
  if (slug !== FIRST_VISIT_SLUG || firstVisitCheck === null || firstVisitCheck === "primera") {
    return slug;
  }
  if (firstVisitCheck === "recuperacion") return `${slug} · te extrañamos`;
  return firstVisitCheck === "recurrente"
    ? `${slug} · marcada a mano: el historial dice que ya vino`
    : `${slug} · sin confirmar en el historial`;
}

/**
 * **¿Es su primera visita?**, para la hoja que se acaba de abrir.
 *
 * Se pregunta al abrir la cuenta y no al cargar Hoy: revisar el historial de
 * una clienta son varias lecturas a EA (una búsqueda por cada forma de escribir
 * su teléfono, más sus citas), y hacerlo para todas las citas del día en cada
 * recarga se comería el cupo de EA —100 peticiones cada 120 s para todo el
 * panel—. Lectura con caché: no decide ninguna escritura, solo el valor inicial
 * de una casilla que la técnica puede cambiar.
 *
 * Nunca lanza: cualquier duda es `desconocido`, que la hoja trata como no.
 */
export async function revisarPrimeraVisita(eaAppointmentId: number): Promise<FirstVisitStatus> {
  if (!Number.isSafeInteger(eaAppointmentId) || eaAppointmentId <= 0) return "desconocido";

  try {
    await requireCapability("cuenta:cerrar-propia");
    const ea = createCachedEaClient();
    const appointment = await ea.appointments.get(eaAppointmentId);
    await requireOwnProvider(appointment.providerId);
    return await detectFirstVisit(ea, appointment);
  } catch (error) {
    unstable_rethrow(error);
    return "desconocido";
  }
}

// ── Tarjeta regalo ──────────────────────────────────────────────────────────

type GiftLookup =
  | { kind: "later"; message: string }
  | { kind: "checked"; card: GiftCardDto | null; check: GiftCardCheck };

/**
 * Lee la tarjeta de Stampee y la valida contra esta cita. Si es promocional y
 * solo para clientas nuevas, pregunta al historial (la misma pregunta del 10 %).
 */
async function loadGiftCardFor(
  ea: ReturnType<typeof createEaClient>,
  appointment: { customerId: number | null; start: EaLocalDateTime },
  code: string,
  redeemRef: string,
): Promise<GiftLookup> {
  let card: GiftCardDto | null;
  try {
    card = await getGiftCardByCode(code);
  } catch (error) {
    console.error("[hoy] no se pudo leer la tarjeta regalo", code, error);
    return { kind: "later", message: "Stampee no respondió para revisar la tarjeta regalo. Se reintenta solo." };
  }
  if (card === null) {
    return {
      kind: "checked",
      card: null,
      check: { ok: false, message: `No hay ninguna tarjeta regalo con el código ${code}.` },
    };
  }

  let newOrDormant: boolean | null = null;
  if (!card.funded && card.rules?.recipient === "new_or_dormant") {
    const status = await detectFirstVisit(ea, appointment);
    newOrDormant =
      status === "primera" || status === "recuperacion" ? true : status === "desconocido" ? null : false;
  }

  const date = promoDateOf(appointment.start) ?? instantToEaLocal(new Date()).slice(0, 10);
  return { kind: "checked", card, check: checkGiftCard(card, { date, redeemRef, newOrDormant }) };
}

/** El nombre y el celular de la clienta, para que Stampee enlace la tarjeta. Mejor esfuerzo. */
async function customerOf(
  ea: ReturnType<typeof createEaClient>,
  customerId: number | null,
): Promise<{ name: string; phone: string } | null> {
  if (customerId === null) return null;
  try {
    const customer = await ea.customers.get(customerId);
    const name = [customer.firstName, customer.lastName].filter(Boolean).join(" ").trim();
    return customer.phone ? { name: name || customer.phone, phone: customer.phone } : null;
  } catch {
    return null;
  }
}

type LoyaltyRewardLookup =
  | { kind: "ok"; reward: LoyaltyRewardQuote }
  | { kind: "gone"; message: string }
  | { kind: "later"; message: string };

/**
 * El premio de la tarjeta `cardId`, si todavía le toca a esta cita. También
 * vale si la cuenta ya se había guardado con ese premio (`savedCardId`):
 * corregirla no puede quitárselo aunque la clienta haya vuelto después.
 */
async function loadLoyaltyRewardFor(
  ea: ReturnType<typeof createEaClient>,
  appointment: { customerId: number | null; start: EaLocalDateTime },
  cardId: string,
  savedCardId: string | null,
  db: ReturnType<typeof getDb>,
  eaAppointmentId: number,
): Promise<LoyaltyRewardLookup> {
  const customer = await customerOf(ea, appointment.customerId);
  if (customer === null) {
    return { kind: "later", message: "No se pudo leer la clienta para el premio de la tarjeta. Se reintenta solo." };
  }
  let byCard: Map<string, number>;
  try {
    byCard = await repositories(db).appointmentFinance.listLoyaltyRewardUses();
  } catch (error) {
    unstable_rethrow(error);
    console.error("[hoy] no se pudo leer qué premios ya se cobraron", error);
    return { kind: "later", message: "La base no respondió para el premio de la tarjeta. Se reintenta solo." };
  }
  invalidateLoyalty();
  const loyalty = await loadLoyalty();
  if (!loyalty.ok) {
    return { kind: "later", message: "Stampee no respondió para el premio de la tarjeta. Se reintenta solo." };
  }
  const cards = clientsForPhone(loyalty.data, customer.phone).flatMap((client) => client.cards);
  const day = appointment.start.slice(0, 10);
  const pending = pendingLoyaltyReward(cards, day, { byCard, appointmentId: eaAppointmentId });
  if (pending !== null && pending.cardId === cardId) return { kind: "ok", reward: pending };

  const card = cards.find((c) => c.id === cardId);
  const percent = rewardPercent(card?.rewardName);
  if (card !== undefined && percent !== null && savedCardId === cardId) {
    return {
      kind: "ok",
      reward: { cardId, percent, rewardName: card.rewardName, needsRedeem: card.stage === "lista" },
    };
  }
  return {
    kind: "gone",
    message:
      "El premio de la tarjeta de sellos ya no le toca a esta cita (ya se usó en otra visita). " +
      "Quita la promo de la cuenta y vuelve a guardar.",
  };
}

/** Emite la Golden Rosé tras gastar la tarjeta llena. Nunca lanza: solo deja log. */
async function darTarjetaSiguiente(
  ea: ReturnType<typeof createEaClient>,
  appointment: { customerId: number | null },
  actorName: string,
  today: string,
): Promise<void> {
  try {
    const customer = await customerOf(ea, appointment.customerId);
    if (customer === null || !customer.phone) {
      console.error("[hoy] sin celular de la clienta: no se emitió la Golden Rosé", appointment.customerId);
      return;
    }
    const issued = await issueNextCard({
      phone: customer.phone,
      name: customer.name,
      actorName: `${actorName} (al gastar la tarjeta llena)`,
      today,
    });
    if (!issued.ok && !("skipped" in issued)) {
      console.error("[hoy] Stampee no emitió la Golden Rosé", appointment.customerId, issued.message);
    }
  } catch (error) {
    unstable_rethrow(error);
    console.error("[hoy] no se pudo emitir la Golden Rosé", error);
  }
}

/**
 * La tarjeta que gasta esta visita aunque el 15 % no se aplique (ganó otra
 * promo, la promo va apagada, cortesía): la misma que el premio buscaría
 * (`pendingLoyaltyReward`). `null` si no hay, o si Stampee o la base no
 * responden: entonces la visita no gasta nada y la tarjeta sigue esperando.
 */
async function spentCardFor(
  db: ReturnType<typeof getDb>,
  ea: ReturnType<typeof createEaClient>,
  appointment: { customerId: number | null; start: EaLocalDateTime },
  eaAppointmentId: number,
): Promise<{ cardId: string; needsRedeem: boolean } | null> {
  try {
    const customer = await customerOf(ea, appointment.customerId);
    if (customer === null) return null;
    // Con tope: Stampee lento no puede trabar el cobro.
    const loyalty = await loadLoyaltyWithin(3_000);
    if (loyalty === null || !loyalty.ok) return null;
    const cards = clientsForPhone(loyalty.data, customer.phone).flatMap((client) => client.cards);
    if (cards.length === 0) return null;
    const byCard = await repositories(db).appointmentFinance.listLoyaltyRewardUses();
    const pending = pendingLoyaltyReward(cards, appointment.start.slice(0, 10), {
      byCard,
      appointmentId: eaAppointmentId,
    });
    return pending === null ? null : { cardId: pending.cardId, needsRedeem: pending.needsRedeem };
  } catch (error) {
    unstable_rethrow(error);
    console.error("[hoy] no se pudo ver si la visita gasta una tarjeta llena", error);
    return null;
  }
}

/** Deshace una redención hecha en esta misma llamada. Mejor esfuerzo, con log. */
async function compensateRedeem(code: string, redeemRef: string): Promise<void> {
  const undone = await unredeemGiftCard(code, { externalRef: redeemRef });
  if (!undone.ok) {
    console.error("[hoy] la tarjeta quedó redimida sin la cuenta", code, undone.message);
  }
}

/**
 * **"Revisar" la tarjeta regalo** desde la hoja: la tarjeta lista para
 * aplicarse, o por qué no. Solo lectura: no redime nada (eso pasa al guardar).
 *
 * Nunca lanza.
 */
export async function consultarTarjetaRegalo(
  eaAppointmentId: number,
  rawCode: string,
): Promise<GiftCardLookupResult> {
  if (!Number.isSafeInteger(eaAppointmentId) || eaAppointmentId <= 0) {
    return { ok: false, message: "La cita no es válida." };
  }
  const code = normalizeGiftCode(rawCode);
  if (code === null) {
    return { ok: false, message: "Ese código no es de una tarjeta regalo. Es TR- y ocho letras o números." };
  }

  try {
    const session = await requireCapability("cuenta:cerrar-propia");
    const ea = createEaClient();
    const appointment = await ea.appointments.get(eaAppointmentId);
    await requireOwnProvider(appointment.providerId);

    const lookup = await loadGiftCardFor(ea, appointment, code, giftCardRedeemRef(eaAppointmentId));
    if (lookup.kind === "later") return { ok: false, message: lookup.message };
    if (!lookup.check.ok) return lookup.check;
    if (lookup.check.quote.funded && !can(session.role, "cuenta:cobrar", { staffCobra: staffCobra() })) {
      return {
        ok: false,
        message: "Esta tarjeta regalo es un pago: la registra recepción al cobrar. Guarda la cuenta sin ella.",
      };
    }
    return lookup.check;
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ForbiddenError) return { ok: false, message: "Esta cita no es tuya." };
    console.error("[hoy] no se pudo revisar la tarjeta regalo", error);
    return { ok: false, message: "No se pudo revisar la tarjeta. Intenta de nuevo en un momento." };
  }
}

// ── Regalo de Adviento ──────────────────────────────────────────────────────

type AdventLookup =
  | { kind: "later"; message: string }
  | { kind: "checked"; reward: StudioAdventReward | null; check: AdventCouponCheck };

/** Lee el regalo fresco de Stampee y lo valida contra el día de esta cita. */
async function loadAdventFor(
  appointment: { start: EaLocalDateTime },
  code: string,
  usedByThisAccount: boolean,
): Promise<AdventLookup> {
  const listed = await listAdventRewards({ status: "all" });
  if (!listed.ok) {
    console.error("[hoy] no se pudo leer el regalo de Adviento", code, listed.message);
    return { kind: "later", message: "Stampee no respondió para revisar el regalo de Adviento. Se reintenta solo." };
  }
  const reward = listed.rewards.find((r) => r.code === code) ?? null;
  const date = promoDateOf(appointment.start) ?? promoDateOf(instantToEaLocal(new Date()));
  if (date === null) return { kind: "later", message: "No se sabe el día de la cita. Se reintenta solo." };
  return { kind: "checked", reward, check: checkAdventCoupon(reward, { code, date, usedByThisAccount }) };
}

/**
 * **Leer un regalo de Adviento** desde la hoja (el QR escaneado o el código
 * escrito): el regalo listo para aplicarse, o por qué no. Solo lectura: no lo
 * marca usado (eso pasa al guardar la cuenta). Nunca lanza.
 */
export async function consultarRegaloAdviento(
  eaAppointmentId: number,
  rawCode: string,
): Promise<AdventLookupResult> {
  if (!Number.isSafeInteger(eaAppointmentId) || eaAppointmentId <= 0) {
    return { ok: false, message: "La cita no es válida." };
  }
  const code = normalizeAdventCode(rawCode);
  if (code === null) {
    return { ok: false, message: "Ese código no es de un regalo de Adviento. Es GB- y cuatro letras o números." };
  }
  try {
    await requireCapability("cuenta:cerrar-propia");
    const ea = createEaClient();
    const appointment = await ea.appointments.get(eaAppointmentId);
    await requireOwnProvider(appointment.providerId);

    const finance = await repositories(getDb()).appointmentFinance.findByEaAppointmentId(eaAppointmentId);
    const previous =
      finance && finance.variance_reason_code === "promo" ? adventCodeFromReason(finance.variance_reason) : null;
    const lookup = await loadAdventFor(appointment, code, previous === code);
    if (lookup.kind === "later") return { ok: false, message: lookup.message };
    return lookup.check;
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ForbiddenError) return { ok: false, message: "Esta cita no es tuya." };
    console.error("[hoy] no se pudo revisar el regalo de Adviento", error);
    return { ok: false, message: "No se pudo revisar el regalo. Intenta de nuevo en un momento." };
  }
}

/**
 * `TICKET_STAFF_COBRA`, leído acá y no en `auth-policy.ts`, que es puro.
 *
 * Es la misma lectura que hace el DAL. Se repite en vez de exportarla porque
 * `lib/dal.ts` es de otro paquete y agregarle una función sería tocarlo; son
 * cinco caracteres y la semántica —ausente o distinto de `"true"` es **no**— es
 * la misma en los dos lugares.
 */
function staffCobra(): boolean {
  return process.env.TICKET_STAFF_COBRA === "true";
}
