/**
 * Tipos de Kysely del esquema `gbs_admin`.
 *
 * Esto es el espejo en TypeScript de `src/db/migrations/**`. Cuando cambia una
 * migración cambia este archivo, y no al revés: la base es la que manda. El
 * test de integración compara ambas cosas contra un MySQL real, que es la única
 * forma de que no se separen en silencio.
 *
 * Tres convenciones que valen para todo el archivo:
 *
 * 1. **El dinero son pesos enteros.** Colombia no tiene centavos. Cada columna
 *    de plata es `INT`/`BIGINT` y el tipo acá es `Cop`. Nunca `FLOAT`, nunca
 *    `DECIMAL` con escala — un `DECIMAL(10,2)` invita a que alguien meta 0.5
 *    pesos y a que el total del día no cuadre por un redondeo que nadie pidió.
 *    El día que haga falta escala será una migración explícita, no una
 *    suposición.
 * 2. **Las tasas son puntos básicos (`_bp`), no porcentajes.** 1250 = 12,5 %.
 *    El plan las describe como "percent (0–100)", pero un entero 0–100 no puede
 *    expresar 12,5 % y una tasa fraccionaria es perfectamente posible; guardarla
 *    en `bp` no pierde nada y sigue siendo entero. Ver el reporte de A2.
 * 3. **`DATE` viaja como `"YYYY-MM-DD"`, `DATETIME` como `Date`.** El driver
 *    está configurado con `dateStrings: ["DATE"]` (ver `client.ts`) justamente
 *    para esto: un `DATE` convertido a `Date` queda a medianoche *local*, y en
 *    America/Bogota eso corre el día entero cinco horas cuando algo lo
 *    serializa a UTC. Los cortes de quincena y la fecha de cierre son
 *    calendario, no instantes; se tratan como texto.
 */

import type {
  ColumnType,
  Generated,
  Insertable,
  JSONColumnType,
  Selectable,
  Updateable,
} from "kysely";

// ── Alias de columna ────────────────────────────────────────────────────────

/** Pesos colombianos, enteros. Ver la convención 1 arriba. */
export type Cop = number;

/** Puntos básicos: 10000 = 100 %. Ver la convención 2 arriba. */
export type BasisPoints = number;

/** Fecha de calendario `"YYYY-MM-DD"`. Ver la convención 3 arriba. */
export type SqlDate = ColumnType<string, string, string>;

/** Instante. Se lee como `Date` en la zona del proceso (America/Bogota). */
export type SqlDateTime = ColumnType<Date, Date | string, Date | string>;

/**
 * `DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP`: opcional al insertar,
 * inmutable después. Que no se pueda actualizar es a propósito — reescribir un
 * `created_at` es reescribir historia.
 */
export type CreatedAt = ColumnType<Date, Date | string | undefined, never>;

/** `DATETIME ... ON UPDATE CURRENT_TIMESTAMP`: MySQL lo mantiene solo. */
export type UpdatedAt = ColumnType<Date, Date | string | undefined, Date | string | undefined>;

/** Id de Better Auth. Cadena, no autoincremental: la genera la librería. */
export type AuthId = string;

// ── Enums ───────────────────────────────────────────────────────────────────

export type UserRole = "owner" | "admin" | "staff";

/** Igual al enum `Payment.method` de Strapi. No inventar valores nuevos acá. */
export type PaymentMethod = "efectivo" | "transferencia" | "otro";

/**
 * Con qué se pagó **una cuenta** (`appointment_payment.method`, migración
 * `033`): los tres de Strapi más `bono`, la tarjeta regalo pagada. `bono` no
 * es un método de Strapi y **nunca viaja**: esa plata ya entró a Actual el día
 * en que se vendió la tarjeta (`gift_card_sale`). `lib/ingest-payload.ts` lo
 * saca del lote.
 *
 * `abono` (migración `034`) es lo mismo para un **adelanto**: la plata entró
 * a Actual el día en que la clienta lo pagó (`appointment_deposit`), y al
 * cobrar la cita no viaja otra vez.
 */
export type AccountPaymentMethod = PaymentMethod | "bono" | "abono";

/**
 * De dónde salió el snapshot de precio.
 *
 * `fallback` **es** la marca de "esta cita se valoró al precio de lista de hoy
 * porque no había snapshot". Sin ella, un cero silencioso es indistinguible de
 * un cero correcto — es el mismo principio que la comisión sin regla aplicable.
 */
export type SnapshotSource = "webhook" | "reconcile" | "fallback";

export type FinanceItemKind = "servicio" | "adicional" | "manual";

/** Lista corta del flujo de "Cerrar servicio". Texto libre aparte. */
export type VarianceReasonCode =
  | "cambio_servicio"
  | "adicionales"
  | "cortesia"
  | "correccion"
  | "otro"
  /**
   * La promo del día o el 10 % de primera visita (migración `027`). Solo lo
   * pone el servidor al cerrar la cuenta, nunca la técnica: en
   * `variance_reason` va cuál promo fue.
   */
  | "promo";

export type CommissionAppliesTo = "principal" | "adicionales" | "ambos";

export type CommissionRuleKind = "percent" | "fixed";

export type CommissionEntryStatus = "pending" | "paid";

/** Una vez `pagada`, la liquidación es inmutable. Lo cuida el repositorio. */
export type CommissionRunStatus = "borrador" | "revisada" | "pagada";

// ── Better Auth ─────────────────────────────────────────────────────────────
//
// Los nombres de columna son camelCase porque los fija Better Auth, no
// nosotros: su adaptador de Kysely mapea el nombre del campo directo a la
// columna. Renombrarlos a snake_case obligaría a un mapa de campos en
// `lib/auth.ts` y a mantenerlo sincronizado con cada versión de la librería.
// El resto del esquema sí es snake_case.

export interface UserTable {
  id: AuthId;
  name: string;
  email: string;
  emailVerified: ColumnType<number, number | undefined, number>;
  image: string | null;
  createdAt: CreatedAt;
  updatedAt: UpdatedAt;
}

export interface SessionTable {
  id: AuthId;
  userId: AuthId;
  token: string;
  expiresAt: SqlDateTime;
  ipAddress: string | null;
  userAgent: string | null;
  createdAt: CreatedAt;
  updatedAt: UpdatedAt;
}

export interface AccountTable {
  id: AuthId;
  userId: AuthId;
  accountId: string;
  providerId: string;
  accessToken: string | null;
  refreshToken: string | null;
  idToken: string | null;
  accessTokenExpiresAt: SqlDateTime | null;
  refreshTokenExpiresAt: SqlDateTime | null;
  scope: string | null;
  password: string | null;
  createdAt: CreatedAt;
  updatedAt: UpdatedAt;
}

export interface VerificationTable {
  id: AuthId;
  identifier: string;
  value: string;
  expiresAt: SqlDateTime;
  createdAt: CreatedAt;
  updatedAt: UpdatedAt;
}

// ── Dominio ─────────────────────────────────────────────────────────────────

/**
 * La allowlist: correo → rol → provider de EA opcional.
 *
 * Existe **antes** que la fila de `user`: la dueña autoriza un correo y la fila
 * de Better Auth aparece recién cuando esa persona entra por primera vez. Por
 * eso no hay FK hacia `user` — la tendría al revés de como se puebla.
 *
 * `ea_provider_id` es el puente entre las dos identidades que conviven a
 * propósito: la cuenta de Workspace con la que la persona entra al panel, y la
 * cuenta de EA que usa el sync de Google Calendar. Nadie necesita saber su
 * contraseña de EA para trabajar.
 */
export interface AllowedUserTable {
  id: Generated<number>;
  email: string;
  role: UserRole;
  ea_provider_id: number | null;
  /** Migración 024. `dev:seed`, la suite E2E y la entrada de desarrollo. Ver `lib/test-accounts.ts`. */
  is_test_account: Generated<number>;
  created_at: CreatedAt;
  updated_at: UpdatedAt;
}

/**
 * Una fila por cita de EA. Es el encabezado de la cuenta y **es** el libro de
 * caja: EA no guarda dinero.
 *
 * `ea_appointment_id` es UNIQUE y esa unicidad es la llave de idempotencia del
 * webhook. El handler inserta ignorando el duplicado; si EA reenvía el mismo
 * evento, o el reconcile pasa por una cita que el webhook ya trajo, no aparece
 * una segunda fila. La invariante vive en el esquema y no en el handler porque
 * el handler tiene dos caminos de entrada (webhook y reconcile) y el esquema
 * uno solo.
 */
export interface AppointmentFinanceTable {
  id: Generated<number>;
  ea_appointment_id: number;

  /**
   * Copia local del provider y del inicio de la cita.
   *
   * No es cache por comodidad: `gbs_admin` y `easyappointments` se leen con
   * **usuarios distintos** (RW sobre el nuestro, solo lectura sobre el de EA),
   * así que un JOIN cross-schema no está disponible desde esta conexión. Sin
   * estas dos columnas, "la liquidación de la quincena de Fulana" o "la agenda
   * de esta semana" no se pueden indexar.
   */
  ea_provider_id: number | null;
  secondary_ea_provider_id: number | null;
  appointment_start_at: SqlDateTime | null;

  /**
   * Agendado y realizado son campos distintos y los dos se guardan: la
   * diferencia entre ambos *es* un dato de negocio. Si la mitad de los press-on
   * terminan en forrado, eso no es un error de la técnica, es el menú pidiendo
   * un ajuste.
   */
  booked_service_id: number | null;
  performed_service_id: number | null;

  /** Precio de lista congelado al agendar. `null` ⇒ ver `snapshot_source`. */
  service_price_snapshot: Cop | null;
  snapshot_source: SnapshotSource;

  discount: Generated<Cop>;
  /** `null` hasta que la técnica cierra la cuenta. */
  amount_charged: Cop | null;
  /** Va aparte y **nunca** entra a la base de comisión ni al ingreso. */
  tip: Generated<Cop>;

  /**
   * Migración `026`. **Cortesía de la casa**: la clienta no paga (`amount_charged
   * = 0`, sin pagos, sin propina) y la profesional cobra su comisión sobre el
   * precio de lista de los renglones, no sobre lo cobrado. No entra a Caja, al
   * cierre diario ni al push a Strapi/Actual. `1`/`0`, como todo `TINYINT`.
   * Ver `lib/ticket.ts` (`houseCourtesyTicket`, `commissionBasesOf`).
   */
  is_house_courtesy: Generated<number>;

  /**
   * ⚠ **Ya no se lee. La fuente del método de pago es `appointment_payment`.**
   *
   * Sobrevive porque el set de migraciones es forward-only y porque el rollback
   * por digest necesita que la imagen anterior encuentre su columna. El código
   * nuevo la escribe como shim: con un solo método, su método; con dos, `null`.
   * Leerla de vuelta sería concluir "sin cobrar" sobre una cuenta dividida.
   */
  payment_method: PaymentMethod | null;
  /** Se cobra siempre el mismo día: cae en la fecha de la cita. */
  paid_at: SqlDateTime | null;

  /** Observaciones internas. **No** viajan a las notas de la cita en EA. */
  service_notes: string | null;

  variance_reason_code: VarianceReasonCode | null;
  variance_reason: string | null;

  closed_by: AuthId | null;
  closed_at: SqlDateTime | null;

  day_close_id: number | null;
  pushed_to_ingest_at: SqlDateTime | null;

  /**
   * Migración `033`. La tarjeta regalo redimida en esta cuenta (`TR-XXXX-XXXX`),
   * pagada o promocional. Es lo que deja deshacer la redención en Stampee si
   * alguien corrige la cuenta y la quita. `null` = ninguna.
   */
  gift_card_code: Generated<string | null>;
  /**
   * Migración `033`. El método de la propina **solo** cuando una tarjeta
   * regalo pagó toda la cuenta y no hay otro pago donde llevarla. `null` en
   * cualquier otro caso: la propina viaja en el primer pago.
   */
  tip_method: Generated<PaymentMethod | null>;
  /**
   * Migración `035`. El id en Stampee de la tarjeta de sellos que **gastó**
   * esta cuenta: la visita que sigue a la tarjeta llena, con o sin el 15 %.
   * `null` = ninguna.
   */
  loyalty_card_id: Generated<string | null>;

  created_at: CreatedAt;
  updated_at: UpdatedAt;
}

/**
 * Los renglones de la cuenta. Una cita no tiene *un* precio: tiene una cuenta.
 *
 * `qty` y `line_total` son **con signo** a propósito. Un renglón `manual` en
 * cero cubre el retoque de garantía (queda contado en ocupación y en la ficha
 * de la clienta sin cobrar), y una corrección posterior al cierre entra como
 * renglón nuevo — que puede ser negativo — nunca como edición en sitio.
 */
export interface AppointmentFinanceItemTable {
  id: Generated<number>;
  appointment_finance_id: number;
  kind: FinanceItemKind;
  ea_service_id: number | null;
  /** Id de `src/data/pricing.ts`. Los adicionales salen de la categoría `extras`. */
  pricing_id: string | null;
  qty: Generated<number>;
  unit_price_snapshot: Cop;
  line_total: Cop;
  /** Obligatoria para `kind = 'manual'`: lo valida `lib/ticket.ts`. */
  note: string | null;
  created_at: CreatedAt;
}

/**
 * Los pagos de una cuenta. **Es la única fuente de verdad del método de pago.**
 *
 * Una cuenta se puede cobrar con más de un método: una parte en efectivo y el
 * resto por transferencia es un caso real del estudio, confirmado el
 * 2026-09-17. Antes de la migración `019` eso no se podía registrar sin mentir
 * en uno de los dos, y la mentira salía por el cierre del día, descuadrando el
 * efectivo contra lo que hay en el cajón.
 *
 * ⚠ **`AppointmentFinanceTable.payment_method` ya no se lee.** Sigue existiendo
 * porque el set de migraciones es forward-only y porque el rollback por digest
 * necesita que el código viejo encuentre su columna; se escribe como shim (un
 * solo método ⇒ su método, dos ⇒ `null`). Leerla es un bug: una cuenta dividida
 * la deja en `null` y el lector concluiría "sin cobrar" sobre plata cobrada.
 *
 * La invariante `Σ amount == amount_charged` cruza dos tablas, así que no es un
 * CHECK: vive en `lib/ticket.ts`, junto a la de los renglones.
 */
export interface AppointmentPaymentTable {
  id: Generated<number>;
  appointment_finance_id: number;
  /**
   * `bono` = tarjeta regalo pagada (migración `033`); `abono` = adelanto
   * (migración `034`). Ninguno de los dos viaja a Strapi.
   */
  method: AccountPaymentMethod;
  /** Siempre > 0. Una devolución sería un ajuste con id propio, no un negativo. */
  amount: Cop;
  /** El código de la tarjeta cuando `method = 'bono'`. */
  gift_card_code: Generated<string | null>;
  created_at: CreatedAt;
}

/**
 * El cierre diario. Congela las cuentas del día y es **la unidad de push** a
 * ingest — no la cita.
 *
 * Los totales por método son tres columnas y no una tabla hija porque
 * `PaymentMethod` tiene exactamente tres valores fijados por el enum de Strapi:
 * una tabla hija agregaría un join a la consulta más frecuente del panel para
 * ganar una flexibilidad que el contrato aguas abajo no permite usar.
 */
export interface DayCloseTable {
  id: Generated<number>;
  close_date: SqlDate;
  total_efectivo: Generated<Cop>;
  total_transferencia: Generated<Cop>;
  total_otro: Generated<Cop>;
  total_tips: Generated<Cop>;
  appointment_count: Generated<number>;
  /**
   * `null` = lo armó la sincronización nocturna (migración `030`). Desde
   * 2026-11-09 es el caso normal: nadie cierra el día a mano.
   */
  closed_by: AuthId | null;
  closed_at: SqlDateTime;
  pushed_to_ingest_at: SqlDateTime | null;
  created_at: CreatedAt;
}

/**
 * Cada POST recibido de EA.
 *
 * EA **no reintenta**: un panel caído diez minutos pierde los eventos de esos
 * diez minutos. Esta tabla no es para deduplicar los reintentos de EA (no
 * existen) sino los **nuestros** — el reconcile nocturno y el reproceso manual.
 * Y es el rastro con el que se depura un evento perdido, que con un webhook sin
 * reintentos es el modo de falla esperado, no el raro.
 *
 * `(action, ea_entity_id, body_hash)` es UNIQUE. Un cuerpo malformado deja
 * `ea_entity_id` en `null`, y como MySQL admite varios `NULL` en un índice
 * único, esos nunca se deduplican entre sí: cada cuerpo roto merece su propia
 * fila de rastro.
 */
export interface WebhookEventTable {
  id: Generated<number>;
  action: string;
  ea_entity_id: number | null;
  /** sha256 hex del cuerpo crudo. El cuerpo no se guarda: ver el reporte de A2. */
  body_hash: string;
  received_at: SqlDateTime;
  processed_at: SqlDateTime | null;
  error: string | null;
}

/**
 * Una regla de comisión: a quién aplica, sobre qué, cuánto, y desde cuándo.
 *
 * `null` en `ea_provider_id` / `category_id` / `ea_service_id` significa
 * "todas". La precedencia (provider+service ▶ provider+category ▶ provider ▶
 * service ▶ category ▶ global) se resuelve en `lib/commission.ts`, no acá: es
 * una función pura sobre las reglas vigentes, y como tal se testea.
 *
 * El solape de reglas se valida **al guardar**, en el editor, no al liquidar.
 * No hay constraint que lo exprese: MySQL no tiene exclusión por rango.
 *
 * `valid_to` es **inclusivo**: una regla que termina el 15 aplica al día 15
 * completo.
 */
export interface CommissionRuleTable {
  id: Generated<number>;
  ea_provider_id: number | null;
  /** Categoría de `pricing.ts`: montajes, retoques, forrados, sencillos, combos, extras. */
  category_id: string | null;
  ea_service_id: number | null;
  applies_to: CommissionAppliesTo;
  kind: CommissionRuleKind;
  /** Exactamente uno de los dos según `kind`. Lo garantiza un CHECK. */
  percent_bp: BasisPoints | null;
  fixed_amount: Cop | null;
  valid_from: SqlDate;
  valid_to: SqlDate | null;
  created_by: AuthId | null;
  created_at: CreatedAt;
  updated_at: UpdatedAt;
}

/**
 * La liquidación de una quincena para una técnica.
 *
 * Una vez `pagada` es inmutable — así se trabaja hoy y el sistema lo respalda
 * en vez de pelearlo. Lo hace cumplir `CommissionRunRepository`, no un trigger:
 * un trigger sería invisible desde el código y no se puede crear de forma
 * idempotente en MySQL (`CREATE TRIGGER IF NOT EXISTS` no existe).
 */
export interface CommissionRunTable {
  id: Generated<number>;
  ea_provider_id: number;
  period_start: SqlDate;
  period_end: SqlDate;
  total: Generated<Cop>;
  status: Generated<CommissionRunStatus>;
  reviewed_by: AuthId | null;
  reviewed_at: SqlDateTime | null;
  paid_by: AuthId | null;
  paid_at: SqlDateTime | null;
  created_at: CreatedAt;
  updated_at: UpdatedAt;
}

/**
 * La comisión de **un renglón** de cuenta, congelada.
 *
 * Se guarda la regla aplicada, la base y la tasa, no solo el monto: recalcular
 * una comisión vieja con las reglas de hoy da un número distinto y equivocado,
 * igual que revalorar una cita vieja al precio de hoy.
 *
 * `commission_rule_id = null` significa **cero marcado**, no cero calculado.
 * Sin regla aplicable el motor no adivina; deja la marca para que se vea en
 * revisión. Un cero silencioso es indistinguible de un cero correcto.
 *
 * La UNIQUE es `(appointment_finance_item_id, ea_provider_id)` y no solo el
 * renglón: un combo trabajado por dos técnicas reparte ese mismo renglón entre
 * las dos por `allocation_hands_bp`. La clave hace idempotente el recálculo de
 * un periodo en borrador sin impedir el reparto.
 */
export interface CommissionEntryTable {
  id: Generated<number>;
  appointment_finance_item_id: number;
  ea_provider_id: number;
  commission_rule_id: number | null;
  /** Lo cobrado en ese renglón, con el descuento del ticket ya prorrateado. */
  base_amount: Cop;
  /** Tasa congelada, si la regla era `percent`. */
  rate_bp: BasisPoints | null;
  amount: Cop;
  period_start: SqlDate;
  period_end: SqlDate;
  status: Generated<CommissionEntryStatus>;
  commission_run_id: number | null;
  created_at: CreatedAt;
  updated_at: UpdatedAt;
}

/**
 * Un combo es **un servicio de EA**, no dos citas enlazadas.
 *
 * Precio y duración son criterio de la dueña, *menores* que la suma de las
 * partes, y nunca se auto-calculan. Esta fila registra la composición para que
 * los reportes puedan seguir atribuyendo ingreso a los servicios de manos y
 * pies subyacentes, y el reparto de comisión cuando lo trabajan dos técnicas.
 */
export interface ComboTable {
  id: Generated<number>;
  /** El servicio de EA publicado en la categoría "Combos". */
  ea_service_id: number;
  hands_ea_service_id: number;
  feet_ea_service_id: number;
  price: Cop;
  duration_min: number;
  /** Qué parte del combo cuenta como manos. El resto es pies. */
  allocation_hands_bp: BasisPoints;
  created_at: CreatedAt;
  updated_at: UpdatedAt;
}

/**
 * `pricing_id` (la vitrina) ↔ `ea_service_id` (lo que se cobra).
 *
 * Sin esto, la vitrina y el catálogo operativo son dos listas que se separan en
 * silencio. Ambas columnas son NOT NULL y únicas: esta tabla es *el mapeo*, no
 * un inventario. Un servicio "solo vitrina" simplemente no tiene fila acá — la
 * marca de que eso es deliberado vive en `src/data/pricing.ts`, que es la
 * fuente de verdad de la vitrina, y es donde `scripts/check-pricing.mjs` la
 * puede leer sin conectarse a la base.
 */
export interface ServiceMapTable {
  pricing_id: string;
  ea_service_id: number;
  /** Último `PUT /services/{id}` exitoso. Alimenta la pantalla de diff. */
  last_published_at: SqlDateTime | null;
  created_at: CreatedAt;
  updated_at: UpdatedAt;
}

/**
 * Los puestos físicos del estudio. Se siembra con dos filas.
 *
 * EA no tiene ningún concepto de sala, puesto o equipo — `attendantsNumber` es
 * capacidad por servicio, no por local. Con tres técnicas en agenda, tres citas
 * simultáneas siguen siendo físicamente imposibles, y esa es la restricción que
 * produce el peor error posible: vender por la web una hora en la que no hay
 * silla.
 *
 * `allows` es un array JSON de categorías de `pricing.ts`, o `null` = cualquiera.
 * Queda por confirmar si las dos estaciones son intercambiables o si una es de
 * manos y otra de pies; el modelo aguanta las dos respuestas — cambian las
 * filas, no el código.
 */
export interface StationTable {
  id: Generated<number>;
  name: string;
  allows: JSONColumnType<string[] | null, string | null, string | null>;
  created_at: CreatedAt;
  updated_at: UpdatedAt;
}

/**
 * Segundo camino de login, para las técnicas: usan correo personal, así que la
 * compuerta de Workspace las deja afuera por diseño.
 *
 * `secret_encrypted` es VARBINARY porque el secreto va cifrado con
 * `TOTP_ENC_KEY` y **nunca** en claro. `last_used_step` es la anti-repetición
 * obligatoria: un código vive 30 segundos y alguien que lo vea por encima del
 * hombro podría reusarlo dentro de la ventana.
 *
 * `first_failed_at` no está en el plan y hace falta: "5 fallos en 15 minutos"
 * es una ventana, y un contador solo no puede expresar una ventana — sin la
 * marca de cuándo empezó la racha, cinco fallos repartidos en un mes bloquean
 * la cuenta.
 */
export interface StaffTotpTable {
  user_id: AuthId;
  secret_encrypted: Buffer;
  confirmed_at: SqlDateTime | null;
  last_used_step: number | null;
  failed_attempts: Generated<number>;
  first_failed_at: SqlDateTime | null;
  locked_until: SqlDateTime | null;
  created_at: CreatedAt;
  updated_at: UpdatedAt;
}

/**
 * Histórico de Agenda Pro, para continuidad de reportes sin ensuciar el
 * calendario de EA.
 *
 * **Forma provisional.** El plan no especifica sus campos y depende de una
 * decisión pendiente: qué trae realmente el export de Agenda Pro, y si hay
 * dinero por cita. `amount_charged` es nullable justamente por eso — `null`
 * significa "el export no traía la plata", no "la cita fue gratis". Ver el
 * reporte de A2.
 *
 * `source_id` es UNIQUE: el import se puede correr dos veces sin duplicar.
 * Los servicios y las técnicas se guardan por **nombre**, no por id: Agenda Pro
 * no comparte identificadores con EA y fabricar una correspondencia sería
 * inventar datos.
 */
export interface LegacyAppointmentTable {
  id: Generated<number>;
  source_id: string;
  started_at: SqlDateTime;
  ended_at: SqlDateTime | null;
  /** La identidad de la clienta es el teléfono, nunca un correo inventado. */
  client_phone_e164: string | null;
  client_name: string | null;
  service_name: string;
  provider_name: string | null;
  amount_charged: Cop | null;
  status: string | null;
  imported_at: CreatedAt;
}

/**
 * Un pago del historial de Agenda Pro (migración `025`): cómo se pagó una
 * venta, con su propina. Sale de los reportes de ventas y transacciones de
 * Agenda Pro, no del de reservas.
 *
 * `legacy_appointment_id` es un enlace **sin FK** a la reserva que le
 * corresponde, decidido por el importador; `null` = no casó con ninguna.
 * Lectura para pantalla: nunca alimenta caja, ingest ni comisiones.
 */
export interface LegacyPaymentTable {
  id: Generated<number>;
  source_tx_id: string;
  /** `0` salvo en un pago partido en dos medios (`0`, `1`). */
  part: Generated<number>;
  sale_id: string | null;
  paid_at: SqlDateTime;
  amount: Cop;
  tip: Generated<Cop>;
  /** El medio **real** (corregido). Es el que leen los reportes. */
  method: PaymentMethod;
  /** El que dijo Agenda Pro, para auditar la corrección. */
  method_agendapro: PaymentMethod;
  method_raw: string | null;
  /** Cortesía: no entró plata. Fuera de ventas, reparto y ticket. */
  is_courtesy: Generated<number>;
  client_name: string | null;
  service_name: string | null;
  provider_name: string | null;
  booked_at: SqlDateTime | null;
  legacy_appointment_id: number | null;
  imported_at: CreatedAt;
}

/**
 * Quién cambió qué desde el panel.
 *
 * **Sin llaves foráneas, a propósito.** Es un log append-only: una FK hacia
 * `user` podría bloquear un borrado legítimo, o peor, borrar en cascada el
 * rastro de lo que esa persona hizo. `actor_user_id` en `null` significa "el
 * sistema" — el webhook, el reconcile, el cron de cierre.
 *
 * La cuenta se puede corregir; lo que no se puede es corregirla sin dejar
 * huella.
 */
export interface AuditLogTable {
  id: Generated<number>;
  actor_user_id: AuthId | null;
  action: string;
  entity: string;
  entity_id: string;
  /**
   * `ColumnType` a mano y no `JSONColumnType`: el helper de Kysely exige que
   * el tipo leído sea `object | null`, y acá el documento puede ser cualquier
   * cosa que quepa en un JSON. mysql2 lo parsea al leer y espera un string al
   * escribir, que es exactamente esta forma.
   */
  before_json: ColumnType<Record<string, unknown> | null, string | null, string | null>;
  after_json: ColumnType<Record<string, unknown> | null, string | null, string | null>;
  reason: string | null;
  created_at: CreatedAt;
}

/**
 * Una corrida de un trabajo programado: el reconcile, el push del cierre.
 *
 * **Una fila por corrida, escrita al terminar.** No hay filas "en curso": un
 * trabajo que muere a la mitad no deja fila, y eso se lee como "no corrió", que
 * es lo correcto. `ok = 0` es una corrida que falló, que es información
 * distinta de que no haya fila.
 *
 * Existe para que Diagnóstico pueda distinguir **"corrió y no había nada que
 * hacer"** de **"no corrió"**. Antes leía la marca de tiempo de la última fila
 * que el reconcile había escrito, y una noche sin trabajo no deja ninguna.
 *
 * Sin llaves foráneas, como `audit_log`: el cron no es un `user`, y esta tabla
 * tiene que poder escribirse la noche en que lo demás está roto.
 */
export interface JobRunTable {
  id: Generated<number>;
  /** Namespace corto y estable: `reconcile`, `day-close-push`. */
  job: string;
  started_at: SqlDateTime;
  finished_at: SqlDateTime;
  /** `0` = la corrida falló. Es un `TINYINT(1)`, como `user.emailVerified`. */
  ok: ColumnType<number, number, number>;
  /** Resumen legible del job. Lectura humana; nada se calcula sobre esto. */
  summary: string | null;
  created_at: CreatedAt;
}

/**
 * El libro de migraciones aplicadas.
 *
 * `checksum` existe porque el esquema es forward-only: editar una migración ya
 * aplicada deja la base y el archivo diciendo cosas distintas, y el runner
 * prefiere gritar a seguir. Corregir se hace con una migración nueva.
 */
export interface SchemaMigrationTable {
  id: string;
  checksum: string;
  applied_at: CreatedAt;
}

// ── El esquema completo ─────────────────────────────────────────────────────

/** Qué mensaje es. Define la plantilla y cuándo se manda. */
export type WaMessageKind = "recordatorio_24h" | "recordatorio_2h" | "confirmacion";

/**
 * Estado de un mensaje.
 *
 * `enviado` significa **que Meta lo aceptó**, no que llegó. La diferencia entre
 * `enviado` y `entregado` es exactamente la pregunta que se hace alguien cuando
 * una clienta dice que no le avisaron.
 */
/**
 * Por dónde salió un mensaje.
 *
 * `manual` es una persona abriendo `wa.me` con el texto listo: el paliativo de
 * X7 mientras Meta no apruebe las plantillas. Comparten la `UNIQUE (cita,
 * tipo)` a propósito — un recordatorio manual es uno que el emisor automático
 * ya no tiene que mandar.
 */
export type WaMessageChannel = "cloud_api" | "manual";

export type WaMessageStatus =
  | "pendiente"
  | "enviado"
  | "entregado"
  | "leido"
  | "fallido"
  | "omitido";

/**
 * Un recordatorio de WhatsApp. **El texto no se guarda**, solo qué plantilla y
 * para qué cita: el mensaje lleva el nombre de la clienta y la hora de su cita,
 * y una tabla de log sin retención no es lugar para eso.
 */
export interface WaMessageTable {
  id: Generated<number>;
  ea_appointment_id: number;
  kind: WaMessageKind;
  /** Migración `021`. Por defecto `cloud_api`; el botón de `wa.me` escribe `manual`. */
  channel: Generated<WaMessageChannel>;
  /** Quién tocó el botón, en `manual`. Sin FK, como `audit_log.actor_user_id`. */
  sent_by_user_id: AuthId | null;
  phone_e164: string;
  template_name: string;
  status: Generated<WaMessageStatus>;
  provider_message_id: string | null;
  error: string | null;
  skip_reason: string | null;
  scheduled_for: SqlDateTime;
  sent_at: SqlDateTime | null;
  updated_at: UpdatedAt;
  created_at: CreatedAt;
}

/** La baja. Es de la persona —del número— y no de un mensaje ni de una ficha. */
export interface WaOptoutTable {
  phone_e164: string;
  reason: string | null;
  created_at: CreatedAt;
}

/**
 * Un navegador suscrito a Web Push (migración `022`). Una fila por
 * dispositivo, no por persona. El `endpoint` es una capacidad —quien lo tiene
 * y la llave VAPID le puede escribir a ese celular— y no sale nunca a un log.
 */
export interface PushSubscriptionTable {
  id: Generated<number>;
  user_id: AuthId;
  endpoint: string;
  p256dh: string;
  auth: string;
  user_agent: string | null;
  last_success_at: SqlDateTime | null;
  failure_count: Generated<number>;
  last_failure_at: SqlDateTime | null;
  created_at: CreatedAt;
  updated_at: UpdatedAt;
}

/** Por dónde salió la plata de la pauta (migración `023`). */
export type AdChannel = "meta" | "google" | "otro";

/**
 * La inversión en anuncios de un mes y un canal (migración `023`). `month` es
 * `"YYYY-MM"` en texto: un mes es calendario, no un instante.
 */
export interface AdSpendTable {
  month: string;
  channel: Generated<AdChannel>;
  amount_cop: Cop;
  notes: string | null;
  updated_by: AuthId | null;
  updated_at: UpdatedAt;
}

/**
 * Ajustes del panel por ficha de clienta de EA (migración `026`).
 *
 * Vive en `gbs_admin` y no en EA a propósito: "a esta clienta no se le cobra"
 * no es un dato de la agenda. Sin llave foránea: la ficha vive en otro esquema.
 */
export interface CustomerSettingTable {
  ea_customer_id: number;
  /** "Cortesía de la casa por defecto": la hoja de la cuenta la trae marcada. */
  house_courtesy_default: Generated<number>;
  updated_by: AuthId | null;
  updated_at: UpdatedAt;
}

/**
 * Los servicios de una cita además del principal (migración `028`): el "+ pies"
 * de un par que no es combo. No lleva plata — la cuenta pone el precio al cerrar.
 */
export interface AppointmentPlannedServiceTable {
  ea_appointment_id: number;
  position: number;
  ea_service_id: number;
  created_at: Generated<Date>;
}

/**
 * Las tarjetas de sellos de Stampee cuyo link ya se le mandó a la clienta por
 * WhatsApp (migración `029`). Sin FK: la tarjeta vive en Stampee.
 */
export interface StampeeCardShareTable {
  stampee_card_id: string;
  sent_by_user_id: AuthId | null;
  sent_at: Date;
}

/**
 * De dónde llegó una reserva hecha desde la página (migración `031`): los
 * `utm_*` y el dominio referente, crudos. El canal lo decide
 * `lib/booking-attribution.ts` al leer.
 */
export interface BookingAttributionTable {
  ea_appointment_id: number;
  utm_source: string | null;
  utm_medium: string | null;
  utm_campaign: string | null;
  utm_content: string | null;
  referrer_host: string | null;
  landing_path: string | null;
  /** `fbclid` / `gclid` / … : solo cuál vino, nunca el valor. */
  click_id: string | null;
  created_at: Generated<Date>;
}

/**
 * La configuración de "Te extrañamos" (migración `032`): una sola fila, `id = 1`.
 * `stampee_campaign_id` `null` = todavía no se eligió campaña y no se puede mandar.
 */
export interface WinbackConfigTable {
  id: number;
  stampee_campaign_id: string | null;
  message_template: string | null;
  discount_enabled: Generated<number>;
  valid_days: number | null;
  lapsed_days: Generated<number>;
  updated_by_user_id: AuthId | null;
  updated_at: Date;
}

/**
 * A quién ya se le mandó el regalo de "Te extrañamos" (migración `032`). Una
 * fila por teléfono. `discount_percent` es lo prometido al mandarlo.
 */
export interface WinbackOfferTable {
  phone_e164: string;
  client_name: string | null;
  stampee_customer_id: string | null;
  stampee_card_id: string | null;
  stampee_card_unique_id: string | null;
  gifted_stamps: Generated<number>;
  discount_percent: Generated<number>;
  expires_on: SqlDate | null;
  sent_by_user_id: AuthId | null;
  sent_at: Date;
  last_sent_at: Date;
}

/**
 * Una tarjeta regalo vendida (migración `033`). Es **ingreso del día del
 * pago**, y viaja al CRM como `bono:<código>` en la sincronización nocturna.
 */
export interface GiftCardSaleTable {
  id: Generated<number>;
  stampee_gift_card_id: string;
  code: string;
  tier_name: string | null;
  amount: Cop;
  method: PaymentMethod;
  /** Instante del pago; el día de caja es su fecha en Bogotá. */
  paid_at: Date;
  paid_ref: string | null;
  buyer_name: string | null;
  buyer_phone: string | null;
  created_by: AuthId | null;
  created_at: CreatedAt;
  voided_at: Date | null;
  voided_by: AuthId | null;
  void_reason: string | null;
  /** `null` = todavía no viajó al CRM. */
  pushed_to_ingest_at: Date | null;
  /** El ajuste negativo de una anulación posterior al envío (`:adj1`). */
  void_pushed_at: Date | null;
}

/**
 * Un adelanto de una cita (migración `034`). Es **ingreso del día en que
 * entró**, y viaja al CRM como `abono:<id>` en la sincronización nocturna.
 */
export interface AppointmentDepositTable {
  id: Generated<number>;
  ea_appointment_id: number;
  /** Copia de la hora de la cita al registrar (o pasar) el adelanto. Solo un rótulo. */
  appointment_start_at: Date | null;
  amount: Cop;
  method: PaymentMethod;
  /** Instante del pago; el día de caja es su fecha en Bogotá. */
  paid_at: Date;
  paid_ref: string | null;
  customer_name: string | null;
  /** E.164. Es lo que deja pasar un adelanto a otra cita de la misma clienta. */
  customer_phone: string | null;
  created_by: AuthId | null;
  created_at: CreatedAt;
  /** Lo devuelto, parcial o total. `null` = nada. */
  refunded_amount: Cop | null;
  refund_method: PaymentMethod | null;
  /** Instante de la devolución; su día de caja es el del ajuste negativo. */
  refunded_at: Date | null;
  refunded_by: AuthId | null;
  refund_reason: string | null;
  /** `null` = todavía no viajó al CRM. */
  pushed_to_ingest_at: Date | null;
  /** El ajuste negativo de la devolución (`:adj1`). */
  refund_pushed_at: Date | null;
}

export interface Database {
  // Better Auth
  user: UserTable;
  session: SessionTable;
  account: AccountTable;
  verification: VerificationTable;

  // Dominio
  allowed_user: AllowedUserTable;
  appointment_finance: AppointmentFinanceTable;
  appointment_finance_item: AppointmentFinanceItemTable;
  appointment_payment: AppointmentPaymentTable;
  day_close: DayCloseTable;
  webhook_event: WebhookEventTable;
  commission_rule: CommissionRuleTable;
  commission_run: CommissionRunTable;
  commission_entry: CommissionEntryTable;
  combo: ComboTable;
  service_map: ServiceMapTable;
  station: StationTable;
  staff_totp: StaffTotpTable;
  legacy_appointment: LegacyAppointmentTable;
  legacy_payment: LegacyPaymentTable;
  audit_log: AuditLogTable;
  job_run: JobRunTable;
  wa_message: WaMessageTable;
  wa_optout: WaOptoutTable;
  push_subscription: PushSubscriptionTable;
  ad_spend: AdSpendTable;
  customer_setting: CustomerSettingTable;
  appointment_planned_service: AppointmentPlannedServiceTable;
  stampee_card_share: StampeeCardShareTable;
  booking_attribution: BookingAttributionTable;
  winback_config: WinbackConfigTable;
  winback_offer: WinbackOfferTable;
  gift_card_sale: GiftCardSaleTable;
  appointment_deposit: AppointmentDepositTable;

  // Infraestructura
  schema_migration: SchemaMigrationTable;
}

// ── Filas listas para usar ──────────────────────────────────────────────────
//
// Los paquetes siguientes consumen estos, no `Database` directo: `Selectable`
// resuelve los `Generated`/`ColumnType` a lo que realmente vuelve de la base.

export type AllowedUser = Selectable<AllowedUserTable>;
export type NewAllowedUser = Insertable<AllowedUserTable>;
export type AllowedUserUpdate = Updateable<AllowedUserTable>;

export type AppointmentFinance = Selectable<AppointmentFinanceTable>;
export type NewAppointmentFinance = Insertable<AppointmentFinanceTable>;
export type AppointmentFinanceUpdate = Updateable<AppointmentFinanceTable>;

export type AppointmentFinanceItem = Selectable<AppointmentFinanceItemTable>;
export type NewAppointmentFinanceItem = Insertable<AppointmentFinanceItemTable>;

export type AppointmentPayment = Selectable<AppointmentPaymentTable>;
export type GiftCardSale = Selectable<GiftCardSaleTable>;
export type NewGiftCardSale = Insertable<GiftCardSaleTable>;
export type AppointmentDeposit = Selectable<AppointmentDepositTable>;
export type NewAppointmentDeposit = Insertable<AppointmentDepositTable>;
export type NewAppointmentPayment = Insertable<AppointmentPaymentTable>;

export type WaMessage = Selectable<WaMessageTable>;
export type NewWaMessage = Insertable<WaMessageTable>;
export type WaMessageUpdate = Updateable<WaMessageTable>;

export type PushSubscriptionRow = Selectable<PushSubscriptionTable>;

export type AdSpendRow = Selectable<AdSpendTable>;

export type BookingAttributionRow = Selectable<BookingAttributionTable>;

export type CustomerSetting = Selectable<CustomerSettingTable>;

export type WaOptout = Selectable<WaOptoutTable>;
export type NewWaOptout = Insertable<WaOptoutTable>;

export type DayClose = Selectable<DayCloseTable>;
export type NewDayClose = Insertable<DayCloseTable>;

export type WebhookEvent = Selectable<WebhookEventTable>;
export type NewWebhookEvent = Insertable<WebhookEventTable>;

export type CommissionRule = Selectable<CommissionRuleTable>;
export type NewCommissionRule = Insertable<CommissionRuleTable>;

export type CommissionRun = Selectable<CommissionRunTable>;
export type NewCommissionRun = Insertable<CommissionRunTable>;

export type CommissionEntry = Selectable<CommissionEntryTable>;
export type NewCommissionEntry = Insertable<CommissionEntryTable>;

export type Combo = Selectable<ComboTable>;
export type NewCombo = Insertable<ComboTable>;

export type ServiceMap = Selectable<ServiceMapTable>;
export type NewServiceMap = Insertable<ServiceMapTable>;

export type Station = Selectable<StationTable>;

export type StaffTotp = Selectable<StaffTotpTable>;
export type NewStaffTotp = Insertable<StaffTotpTable>;

export type LegacyAppointment = Selectable<LegacyAppointmentTable>;
export type NewLegacyAppointment = Insertable<LegacyAppointmentTable>;

export type LegacyPayment = Selectable<LegacyPaymentTable>;
export type NewLegacyPayment = Insertable<LegacyPaymentTable>;

export type AuditLogRow = Selectable<AuditLogTable>;
export type NewAuditLog = Insertable<AuditLogTable>;

export type JobRunRow = Selectable<JobRunTable>;
export type NewJobRun = Insertable<JobRunTable>;
