/**
 * Las decisiones de autenticación y autorización del panel, como funciones
 * puras.
 *
 * **Por qué están acá y no adentro de `auth.ts` o de un componente.** Son las
 * dos preguntas que, contestadas mal, abren el panel: "¿esta identidad de
 * Google puede entrar?" y "¿este rol alcanza esta operación?". Una función pura
 * con el reloj y la allowlist inyectados se testea entera, incluidos los
 * caminos negativos, que son los que importan. Metidas en la configuración de
 * Better Auth o en un `if` de una pantalla, solo se pueden verificar a mano y
 * una sola vez.
 *
 * Nada de este archivo toca la red, la base ni `process.env`. Los valores que
 * dependen del entorno (`GOOGLE_WORKSPACE_DOMAIN`, `TICKET_STAFF_COBRA`) entran
 * como parámetro; leerlos acá haría que el resultado dependiera del proceso y
 * un test verde en local no diría nada del contenedor.
 */

import type { UserRole } from "@/db/types";

// ── Compuerta de Workspace ──────────────────────────────────────────────────

/**
 * Los claims del ID token de Google que nos importan.
 *
 * Están tipados como `unknown` a propósito. Vienen de un JSON de afuera, y la
 * diferencia entre `email_verified: false` y `email_verified: "false"` (que en
 * JavaScript es *verdadero*) es exactamente la clase de detalle que abre una
 * puerta. Acá se estrechan con comparaciones explícitas, no con coerción.
 *
 * Es un subconjunto de `GoogleProfile` de Better Auth: `email`, `email_verified`
 * y `hd`. No se declara como ese tipo porque el gate tiene que poder recibir un
 * objeto incompleto — un token sin `hd` es precisamente el caso que rechaza.
 */
export type WorkspaceClaims = {
  email?: unknown;
  email_verified?: unknown;
  hd?: unknown;
};

/**
 * Una fila de `allowed_user`, reducida a lo que la decisión necesita.
 *
 * Se acepta la forma de la tabla (`ea_provider_id` en snake_case) para que el
 * repositorio de A2 se pueda pasar tal cual, sin un mapeo intermedio que sería
 * un lugar más donde equivocarse.
 */
export type AllowedIdentity = {
  email: string;
  role: UserRole;
  ea_provider_id: number | null;
};

/**
 * Por qué se rechazó. Se distingue en el código y **no** en la pantalla: a
 * quien no puede entrar se le dice "esta cuenta no tiene acceso al panel" y
 * nada más. El motivo va al log del servidor, donde sirve para depurar sin
 * decirle a un desconocido si su correo está o no en la lista.
 */
export type IdentityRejection =
  /** El token no trae correo. */
  | "sin_email"
  /** El claim `hd` falta o no es el dominio de Workspace del estudio. */
  | "dominio"
  /** Google no da el correo por verificado. */
  | "email_sin_verificar"
  /** Identidad legítima de Workspace, pero nadie la autorizó. */
  | "fuera_de_allowlist";

export type IdentityDecision =
  | { ok: true; email: string; role: UserRole; eaProviderId: number | null }
  | { ok: false; reason: IdentityRejection };

/**
 * Normaliza un correo venido de un claim.
 *
 * Minúsculas y sin espacios porque la comparación contra `allowed_user` la hace
 * JavaScript, no MySQL: la colación `_ci` de la columna no ayuda cuando los dos
 * lados ya están en memoria. Devuelve `null` si no es una cadena con forma de
 * correo — un `email: 123` o un `email: ""` no pueden convertirse en una
 * identidad por accidente.
 */
export function normalizeEmail(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const email = raw.trim().toLowerCase();
  // Suficiente para descartar basura; la validación real la hizo Google al
  // emitir el token. Lo que se busca acá es que no pase una cadena vacía ni
  // algo sin arroba que después coincida con una fila mal cargada.
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  return email;
}

/**
 * Las **dos compuertas** de Workspace, sobre el claim firmado.
 *
 * 1. `hd` igual al dominio de Workspace del estudio.
 * 2. `email_verified === true`, estrictamente.
 *
 * Pasar `hd` como parámetro de la request de autorización es para UX — hace que
 * Google preseleccione la cuenta del dominio. **No es una compuerta**: cualquiera
 * puede pedir el mismo endpoint sin ese parámetro. La compuerta es el claim que
 * viene dentro del ID token que Google emitió y firmó, y es el que se compara
 * acá.
 *
 * El dominio también se normaliza: `GOOGLE_WORKSPACE_DOMAIN` lo escribe una
 * persona en un `.env`, y `Estudio.com` contra `estudio.com` sería un rechazo
 * silencioso imposible de diagnosticar.
 */
export function checkWorkspaceClaims(
  claims: WorkspaceClaims,
  workspaceDomain: string,
): { ok: true; email: string } | { ok: false; reason: IdentityRejection } {
  const email = normalizeEmail(claims.email);
  if (email === null) return { ok: false, reason: "sin_email" };

  const domain = workspaceDomain.trim().toLowerCase();
  const hd = typeof claims.hd === "string" ? claims.hd.trim().toLowerCase() : null;
  // Un dominio vacío en el entorno no puede volverse "acepta cualquier cosa":
  // sin dominio configurado no hay compuerta, y sin compuerta no se entra.
  if (domain === "" || hd === null || hd !== domain) {
    return { ok: false, reason: "dominio" };
  }

  // **El `hd` tiene que corresponderse con el correo.**
  //
  // Sin esta comprobación, un token con `email: lina@gmail.com` y
  // `hd: goldenbeautystudio.com.co` pasaba la compuerta: el código leía `hd`
  // como un valor suelto y nunca lo cruzaba con el dominio del correo. Hoy
  // Google no emite `hd` en cuentas de Gmail, así que no era explotable por el
  // camino normal — pero la defensa no estaba donde el resto del sistema cree
  // que está, y la tercera compuerta tampoco lo habría atajado: las técnicas
  // entran con correo personal y viven en la misma `allowed_user`.
  //
  // Encontrado por `gbs-money-auditor` (H6). El test que decía cubrirlo pasaba
  // solo porque Google no manda el claim, no porque el código lo verificara.
  const emailDomain = email.slice(email.lastIndexOf("@") + 1);
  if (emailDomain !== domain) {
    return { ok: false, reason: "dominio" };
  }

  // `=== true` y no una verdad blanda: la cadena `"false"` es verdadera en
  // JavaScript, y ese es justo el valor que un proveedor mal parseado manda.
  if (claims.email_verified !== true) {
    return { ok: false, reason: "email_sin_verificar" };
  }

  return { ok: true, email };
}

/**
 * Busca un correo en la allowlist. Devuelve `null` si no está.
 *
 * Es la **tercera** compuerta, y la única que aplica a las técnicas: entran por
 * TOTP con correo personal, así que las dos compuertas de Workspace no las
 * tocan, pero la fila de `allowed_user` sigue siendo lo que dice quiénes son y
 * qué alcanzan. Nadie entra al panel sin una fila que la dueña haya creado.
 */
export function findAllowedEntry(
  email: unknown,
  allowlist: readonly AllowedIdentity[],
): AllowedIdentity | null {
  const needle = normalizeEmail(email);
  if (needle === null) return null;
  return (
    allowlist.find((entry) => entry.email.trim().toLowerCase() === needle) ?? null
  );
}

/**
 * La decisión completa de entrada por Workspace: las dos compuertas del token
 * **y** la allowlist.
 *
 * Las tres son obligatorias y en este orden. Que el correo esté en
 * `allowed_user` no salva a una cuenta de fuera del dominio: la fila de la
 * allowlist dice qué rol tiene alguien, no de qué proveedor de identidad puede
 * venir.
 *
 * La allowlist se recibe completa en vez de como una función de búsqueda porque
 * son tres o cuatro filas y porque una lista es un valor: el test le pasa un
 * arreglo literal y no un doble de repositorio.
 */
export function isAllowedIdentity(
  claims: WorkspaceClaims,
  allowlist: readonly AllowedIdentity[],
  workspaceDomain: string,
): IdentityDecision {
  const gate = checkWorkspaceClaims(claims, workspaceDomain);
  if (!gate.ok) return gate;

  const row = findAllowedEntry(gate.email, allowlist);
  if (row === null) return { ok: false, reason: "fuera_de_allowlist" };

  return {
    ok: true,
    email: gate.email,
    role: row.role,
    eaProviderId: row.ea_provider_id,
  };
}

// ── Matriz de permisos ──────────────────────────────────────────────────────

/**
 * Lo que alguien puede hacer, nombrado por la operación y no por la pantalla.
 *
 * Sale de dos lugares del plan y de ninguno más: la tabla "Quién puede qué" de
 * § Cuenta de servicio y el párrafo del rol `staff` en § Navegación y pantallas.
 * **No se inventan permisos acá.** Cuando un paquete de la ola C necesite uno
 * que no está, se agrega con su fila de la matriz y su test; deducirlo sobre la
 * marcha es cómo una interfaz termina siendo más permisiva que su documento.
 *
 * - `cuenta:cerrar-propia` — cerrar la cuenta de **su** cita del día.
 * - `cuenta:cerrar-ajena` — cerrar (y editar) la cuenta de cualquiera.
 * - `cuenta:cobrar` — registrar el método de pago. Para `staff` depende de
 *   `TICKET_STAFF_COBRA`: en un estudio de dos personas la técnica cobra; con
 *   recepción de planta, no.
 * - `cuenta:corregir-tras-cierre` — corregir una cuenta que ya se sincronizó
 *   con Actual; la diferencia viaja sola como ajuste. Solo `owner`: los
 *   números ya salieron hacia Strapi y Actual Budget.
 * - `caja:ver` — totales del día y cuentas de las demás.
 * - `caja:cerrar-dia` — "Sincronizar ahora" en Caja y el aviso de citas sin
 *   cobrar. El nombre es de cuando existía el cierre diario (hasta 2026-11-09).
 * - `reportes:ver` — el set de reportes de la dueña.
 * - `agenda:ver-todas` — la grilla completa, no solo la columna propia.
 * - `liquidacion:ver-propia` — su liquidación y su ticket promedio.
 * - `liquidacion:ver-todas` — la quincena de todo el equipo.
 * - `comisiones:administrar` — reglas y `commission_run`.
 * - `equipo:administrar` — allowlist, enrolamiento TOTP, revocación de sesiones.
 * - `clientes:crear` — dar de alta una clienta nueva. Lo tiene también la
 *   técnica: puede agendar en su columna, y una clienta que llega por primera
 *   vez no se puede agendar sin crearla. Solo **agrega** una fila en EA.
 * - `clientes:editar` — corregir el teléfono o el nombre de una clienta que ya
 *   existe. Es trabajo de mostrador: recepción lo necesita con la clienta enfrente.
 * - `clientes:fusionar` — unir dos filas de EA en una. **Borra una fila de
 *   clienta**, así que es de la dueña: es la única operación del panel que
 *   destruye un registro de EA en vez de agregarle uno.
 * - `catalogo:publicar` — el diff `pricing.ts` ↔ EA en el sentido de escritura.
 * - `diagnostico:ver` — el tablero de estado del sistema.
 * - `ea:avanzado` — el link a la interfaz de EA.
 * - `recordatorios:enviar` — ver la lista de recordatorios de hoy y mañana y
 *   mandarlos a mano por `wa.me` (el paliativo de X7). Es trabajo de mostrador.
 *   **No es de la técnica**, aunque sean sus clientas: el aviso tiene que salir
 *   del WhatsApp del estudio, que es a donde la clienta va a responder "no
 *   puedo, ¿me cambias?". Desde el celular personal de la técnica, esa
 *   respuesta llega a un número que la recepción no ve, y la cita no se mueve.
 * - `recordatorios:baja` — registrar que un número no quiere más recordatorios.
 *   Corta todos los avisos futuros de esa persona, incluidos los automáticos,
 *   así que es de quien atiende el WhatsApp del estudio y queda en bitácora.
 * - `avisos:reservas-web` — recibir en el celular una notificación push cada
 *   vez que alguien reserva desde la página, y cada vez que otra persona del
 *   equipo agenda, mueve, reasigna o cancela una cita desde el panel (el nombre
 *   se quedó de cuando solo era lo primero). El aviso nombra a la clienta, el
 *   servicio, la hora **y la técnica**: es un pedazo de la agenda de todo el
 *   equipo. Por eso va con `agenda:ver-todas` y **no es de la técnica**: ella ve
 *   su columna, no la de las demás, y un aviso en su pantalla de bloqueo con la
 *   clienta de otra rompería ese alcance por la puerta de atrás. Si algún día
 *   se quiere que la técnica sepa de *sus* reservas, es otra capacidad con su
 *   propio filtro por `ea_provider_id`, no esta abierta a un rol más — y es
 *   `avisos:mis-citas`.
 * - `avisos:mis-citas` — recibir en el celular un aviso cuando agendan una
 *   cita **en la columna propia** (por la página o desde el panel), cuando la
 *   mueven, la cambian o la cancelan, y cuando pasa a otra columna — salvo lo
 *   que una misma hace. Lo tienen los tres roles, pero solo llega a quien
 *   tiene `ea_provider_id`, y el filtro va en el envío (`lib/push/send.ts`):
 *   una cita de la columna 4 avisa a quien es la 4 y a nadie más. Es como la
 *   técnica se entera de lo suyo sin ver la agenda de las demás.
 * - `pauta:registrar` — anotar cuánto se invirtió en anuncios en un mes (la
 *   tabla `ad_spend`, migración `023`). Es la cifra que convierte "clientas
 *   nuevas" en "costo por clienta nueva", y es plata que solo la dueña sabe y
 *   decide: recepción ve el reporte (tiene `reportes:ver`), pero no escribe el
 *   denominador de una decisión de inversión que no es suya.
 * - `clientes:exportar` — bajar la lista de clientas para una audiencia
 *   personalizada de Meta. Va **cifrada** (SHA-256), pero sigue siendo una
 *   exportación masiva de datos personales que sale del estudio hacia un
 *   tercero, así que es de la dueña sola, como `clientes:fusionar`: recepción
 *   corrige una ficha con la clienta enfrente; sacar a toda la clientela en un
 *   archivo no es trabajo de mostrador. Cada descarga queda en la bitácora.
 * - `cortesia:otorgar` — cerrar una cuenta como **cortesía de la casa** (la
 *   clienta no paga, la profesional cobra su comisión sobre el precio de lista)
 *   y marcar a una clienta como cortesía por defecto. Es regalar un servicio, y
 *   regalar es de la dueña: ni recepción ni la técnica. En la técnica además
 *   sería un conflicto directo —la cortesía le paga comisión sobre un trabajo
 *   que nadie cobró— y por eso no alcanza ni a mantener una cortesía que ya
 *   existe: tocarla, en cualquier sentido, es de la dueña.
 * - `fidelidad:ver` — la pantalla de Fidelidad: las tarjetas de sellos de
 *   Stampee de toda la clientela, por campaña. Es una lista de clientas, así
 *   que va con quien ve Clientes. El chip "premio listo" de Hoy no la necesita:
 *   la técnica tiene que enterarse de que a su clienta le toca el premio.
 * - `fidelidad:canjear` — marcar en Stampee que el premio de una tarjeta llena
 *   ya se aplicó. Es trabajo de mostrador, como en el kiosko de Stampee: la
 *   dueña y recepción. La técnica no, porque el premio es un descuento sobre
 *   su propio servicio.
 * - `recuperar:enviar` — "Te extrañamos": mandarle a una clienta que dejó de
 *   venir la tarjeta de sellos de regalo y el 10 % por WhatsApp. Emite una
 *   tarjeta en Stampee y promete un descuento, así que es de quien atiende el
 *   WhatsApp del estudio: la dueña y recepción.
 * - `recuperar:configurar` — elegir la campaña, el texto del mensaje y las
 *   condiciones del regalo. Es decidir qué se regala: de la dueña sola.
 * - `regalos:vender` — Caja → Tarjetas regalo: ver los pedidos de la página,
 *   **confirmar su pago** (es registrar plata que entró, como cobrar una
 *   cuenta), vender una en el estudio y mandársela a la compradora por
 *   WhatsApp. Es mostrador: la dueña y recepción. Anular una venta que ya
 *   llegó a Actual pide además `cuenta:corregir-tras-cierre` (la dueña).
 *   Redimir una tarjeta no es esto: es cobrar la cuenta (`cuenta:cobrar`).
 */
export type Capability =
  | "cuenta:cerrar-propia"
  | "cuenta:cerrar-ajena"
  | "cuenta:cobrar"
  | "cuenta:corregir-tras-cierre"
  | "caja:ver"
  | "caja:cerrar-dia"
  | "reportes:ver"
  | "agenda:ver-todas"
  | "liquidacion:ver-propia"
  | "liquidacion:ver-todas"
  | "comisiones:administrar"
  | "equipo:administrar"
  | "clientes:crear"
  | "clientes:editar"
  | "clientes:fusionar"
  | "catalogo:publicar"
  | "diagnostico:ver"
  | "ea:avanzado"
  | "recordatorios:enviar"
  | "recordatorios:baja"
  | "avisos:reservas-web"
  | "avisos:mis-citas"
  | "pauta:registrar"
  | "clientes:exportar"
  | "cortesia:otorgar"
  | "fidelidad:ver"
  | "fidelidad:canjear"
  | "recuperar:enviar"
  | "recuperar:configurar"
  | "regalos:vender";

/**
 * Contexto que hace variar una fila de la matriz.
 *
 * Hoy hay uno solo, y existe porque la respuesta cambia con la operación del
 * estudio, no con el código. Entra como parámetro para que `can()` siga siendo
 * pura.
 */
export type PolicyContext = {
  /** `TICKET_STAFF_COBRA`. Por defecto **no**: el permiso se concede, no se supone. */
  staffCobra?: boolean;
};

/**
 * La matriz, escrita como matriz.
 *
 * Una tabla literal y no una cadena de `if`: se lee al lado de la del plan y se
 * ve si coinciden. Un `switch` con `default: return true` en algún ramal es cómo
 * aparece un permiso que nadie concedió.
 *
 * `staff` no tiene `cuenta:cobrar` acá **a propósito**: es la única celda
 * condicional y se resuelve en `can()`, para que la tabla no mienta a medias.
 */
const MATRIX: Record<UserRole, ReadonlySet<Capability>> = {
  owner: new Set<Capability>([
    "cuenta:cerrar-propia",
    "cuenta:cerrar-ajena",
    "cuenta:cobrar",
    "cuenta:corregir-tras-cierre",
    "caja:ver",
    "caja:cerrar-dia",
    "reportes:ver",
    "agenda:ver-todas",
    "liquidacion:ver-propia",
    "liquidacion:ver-todas",
    "comisiones:administrar",
    "equipo:administrar",
    "clientes:crear",
    "clientes:editar",
    "clientes:fusionar",
    "catalogo:publicar",
    "diagnostico:ver",
    "ea:avanzado",
    "recordatorios:enviar",
    "recordatorios:baja",
    "avisos:reservas-web",
    "avisos:mis-citas",
    "pauta:registrar",
    "clientes:exportar",
    "cortesia:otorgar",
    "fidelidad:ver",
    "fidelidad:canjear",
    "recuperar:enviar",
    "recuperar:configurar",
    "regalos:vender",
  ]),

  // Recepción. Opera el día completo y cierra la caja, pero no corrige después
  // del cierre ni administra a las personas: eso es de la dueña.
  admin: new Set<Capability>([
    "cuenta:cerrar-propia",
    "cuenta:cerrar-ajena",
    "cuenta:cobrar",
    "caja:ver",
    "caja:cerrar-dia",
    "reportes:ver",
    "agenda:ver-todas",
    "clientes:crear",
    "clientes:editar",
    "diagnostico:ver",
    // Recepción es quien atiende el WhatsApp del estudio: manda los avisos y
    // registra a quien pide no recibir más.
    "recordatorios:enviar",
    "recordatorios:baja",
    // La reserva web llega sin que nadie la vea: recepción es quien confirma
    // por WhatsApp y acomoda la agenda, así que es quien tiene que enterarse.
    "avisos:reservas-web",
    // Si recepción también atiende (tiene columna), se entera de lo suyo.
    "avisos:mis-citas",
    // Las tarjetas de sellos y el canje del premio: mostrador, como Stampee.
    "fidelidad:ver",
    "fidelidad:canjear",
    // "Te extrañamos" sale por el WhatsApp del estudio, que atiende recepción.
    "recuperar:enviar",
    // Confirmar el pago de una tarjeta regalo es registrar plata, como cobrar.
    "regalos:vender",
  ]),

  // La técnica. Su alcance es su propio día, sus propias cuentas y su propia
  // liquidación — y eso es lo que hace aceptable que su factor de entrada sea
  // solo el TOTP (ver `totp.ts`).
  staff: new Set<Capability>([
    "cuenta:cerrar-propia",
    "liquidacion:ver-propia",
    // Agenda en su columna, y una clienta nueva hay que crearla para agendarla.
    "clientes:crear",
    // Solo de su columna: el filtro por `ea_provider_id` va en el envío.
    "avisos:mis-citas",
  ]),
};

/**
 * ¿Este rol alcanza esta operación?
 *
 * Se llama desde el DAL, no desde la pantalla. Esconder un botón es un gesto de
 * cortesía con la usuaria; **un botón escondido no es un permiso**, porque la
 * Server Action que había detrás sigue existiendo y se puede invocar sin él.
 */
export function can(
  role: UserRole,
  capability: Capability,
  ctx: PolicyContext = {},
): boolean {
  if (role === "staff" && capability === "cuenta:cobrar") {
    return ctx.staffCobra === true;
  }
  return MATRIX[role].has(capability);
}

/**
 * ¿Hay algún aviso push que le pueda llegar a esta persona?
 *
 * `avisos:reservas-web` le llega a quien lo tiene; `avisos:mis-citas` solo a
 * quien tiene columna (`ea_provider_id`). Sin ninguno de los dos, Ajustes no
 * ofrece el interruptor: un aviso que nunca va a llegar es peor que no tenerlo.
 */
export function receivesBookingPush(role: UserRole, eaProviderId: number | null): boolean {
  return (
    can(role, "avisos:reservas-web") || (can(role, "avisos:mis-citas") && eaProviderId !== null)
  );
}

/**
 * Lo que un `staff` alcanza **de sí mismo** y de nadie más.
 *
 * Es la segunda mitad del alcance: `can()` dice que la técnica puede cerrar una
 * cuenta, y esto dice *cuál*. Sin este chequeo, "cerrar la cuenta de su cita"
 * y "cerrar la cuenta de cualquiera" son el mismo permiso.
 *
 * `owner` y `admin` pasan siempre; para ellos la pregunta no aplica. Un `staff`
 * sin `ea_provider_id` no alcanza **nada**: es una fila a medio configurar, y
 * la respuesta segura ahí es que no.
 */
export function ownsProvider(
  role: UserRole,
  sessionEaProviderId: number | null,
  targetEaProviderId: number | null,
): boolean {
  if (role !== "staff") return true;
  if (sessionEaProviderId === null) return false;
  return sessionEaProviderId === targetEaProviderId;
}
