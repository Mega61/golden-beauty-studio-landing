/**
 * El set completo de migraciones de `gbs_admin`, en orden.
 *
 * **Todas juntas en un solo paquete (A2), y ningún otro paquete escribe
 * migraciones.** Si cada paquete trajera la suya, los números chocarían al
 * mergear cuatro ramas en paralelo y el orden real de aplicación dependería del
 * orden de los merges. Si a un paquete le falta una columna, la pide.
 *
 * El orden es el de este array, no el alfabético de los archivos, aunque hoy
 * coincidan. Las dependencias que lo fijan son las llaves foráneas:
 *
 * ```text
 * 001 better-auth ──┬─▶ 003 day_close ──┐
 *                   ├─▶ 008 commission_run
 *                   └─▶ 013 staff_totp  │
 *                                       ▼
 *                        004 appointment_finance
 *                                       │
 *                                       ▼
 *                        005 appointment_finance_item ──┐
 *                                                       ▼
 *                        007 commission_rule ──▶ 009 commission_entry ◀── 008
 * ```
 *
 * Las demás (`002`, `006`, `010`–`012`, `014`, `015`, `017`) no tienen FK y
 * podrían ir en cualquier posición; van donde están para agrupar por tema.
 *
 * **La regla de "solo A2 escribe migraciones" se abrió dos veces, con número
 * asignado de antemano** para que dos ramas en paralelo no eligieran el mismo:
 * `016` (arreglo de Better Auth), `017` (`job_run`, de la consolidación WP-E1),
 * `018` (la regla de comisión del 40 %, que siembra datos sobre la tabla que ya
 * creó la `007`) y `019` (`appointment_payment`, el pago dividido de X1) y `020` (`wa_message`,
 * los recordatorios de X7) y `021` (canal y autora de un recordatorio, para el
 * paliativo manual por `wa.me` de X7) y `022` (`push_subscription`, el aviso al
 * celular cuando alguien reserva desde la página) y `023` (`ad_spend`, la
 * inversión mensual en anuncios del reporte de costo por clienta nueva), `025`
 * (`legacy_payment`, cómo se pagó cada venta del historial de Agenda Pro) y
 * `026` (cortesía de la casa: `appointment_finance.is_house_courtesy` y
 * `customer_setting`) y `027` (el motivo de variación `promo`, para las promos
 * que la cuenta aplica sola al cerrarse) y `029` (`stampee_card_share`, a quién
 * ya se le mandó el link de su tarjeta de sellos) y `030` (`day_close.closed_by`
 * acepta `NULL`: el cierre lo arma la sincronización nocturna) y `031`
 * (`booking_attribution`, de dónde llegó cada reserva hecha desde la página) y `032`
 * (`winback_config` + `winback_offer`, el regalo "Te extrañamos" para las
 * clientas que no vuelven) y `033` (tarjetas regalo: `gift_card_sale`, el
 * método de pago `bono` y el código de la tarjeta en la cuenta) y `034`
 * (adelantos: `appointment_deposit` y el método de pago `abono`) y `035`
 * (`appointment_finance.loyalty_card_id`, la tarjeta de sellos que gastó la cuenta).
 * El mecanismo sigue siendo el mismo — el número lo reparte quien coordina, no
 * el paquete— y el libro `schema_migration` con checksum sigue siendo el que
 * detecta que alguien editó una migración ya aplicada.
 */

import type { Migration } from "./migration";

import { migration as m001 } from "./001-better-auth";
import { migration as m002 } from "./002-allowed-user";
import { migration as m003 } from "./003-day-close";
import { migration as m004 } from "./004-appointment-finance";
import { migration as m005 } from "./005-appointment-finance-item";
import { migration as m006 } from "./006-webhook-event";
import { migration as m007 } from "./007-commission-rule";
import { migration as m008 } from "./008-commission-run";
import { migration as m009 } from "./009-commission-entry";
import { migration as m010 } from "./010-combo";
import { migration as m011 } from "./011-service-map";
import { migration as m012 } from "./012-station";
import { migration as m013 } from "./013-staff-totp";
import { migration as m014 } from "./014-legacy-appointment";
import { migration as m015 } from "./015-audit-log";
import { migration as m016 } from "./016-account-issuer";
import { migration as m017 } from "./017-job-run";
import { migration as m018 } from "./018-commission-rule";
import { migration as m019 } from "./019-appointment-payment";
import { migration as m020 } from "./020-wa-message";
import { migration as m021 } from "./021-wa-message-manual";
import { migration as m022 } from "./022-push-subscription";
import { migration as m023 } from "./023-ad-spend";
import { migration as m024 } from "./024-allowed-user-test-account";
import { migration as m025 } from "./025-legacy-payment";
import { migration as m026 } from "./026-house-courtesy";
import { migration as m027 } from "./027-variance-promo";
import { migration as m028 } from "./028-appointment-planned-service";
import { migration as m029 } from "./029-stampee-card-share";
import { migration as m030 } from "./030-day-close-system";
import { migration as m031 } from "./031-booking-attribution";
import { migration as m032 } from "./032-winback";
import { migration as m033 } from "./033-gift-cards";
import { migration as m034 } from "./034-appointment-deposits";
import { migration as m035 } from "./035-loyalty-card-used";

export const MIGRATIONS: readonly Migration[] = [
  m001,
  m002,
  m003,
  m004,
  m005,
  m006,
  m007,
  m008,
  m009,
  m010,
  m011,
  m012,
  m013,
  m014,
  m015,
  m016,
  m017,
  m018,
  m019,
  m020,
  m021,
  m022,
  m023,
  m024,
  m025,
  m026,
  m027,
  m028,
  m029,
  m030,
  m031,
  m032,
  m033,
  m034,
  m035,
];

/**
 * Las tablas que el set deja creadas, para que un test pueda afirmar el
 * inventario sin leer las migraciones una por una. Ordenadas como en el plan.
 */
export const EXPECTED_TABLES: readonly string[] = [
  // Better Auth
  "user",
  "session",
  "account",
  "verification",
  // Dominio
  "allowed_user",
  "appointment_finance",
  "appointment_finance_item",
  "appointment_payment",
  "day_close",
  "webhook_event",
  "commission_rule",
  "commission_entry",
  "commission_run",
  "combo",
  "service_map",
  "station",
  "staff_totp",
  "legacy_appointment",
  "legacy_payment",
  "audit_log",
  "job_run",
  "wa_message",
  "wa_optout",
  "push_subscription",
  "ad_spend",
  "customer_setting",
  "appointment_planned_service",
  "stampee_card_share",
  "booking_attribution",
  "winback_config",
  "winback_offer",
  "gift_card_sale",
  "appointment_deposit",
  // Infraestructura
  "schema_migration",
];

export type { Migration } from "./migration";
