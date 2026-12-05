import { describe, expect, it } from "vitest";

import {
  can,
  checkWorkspaceClaims,
  findAllowedEntry,
  isAllowedIdentity,
  normalizeEmail,
  ownsProvider,
  type AllowedIdentity,
  type Capability,
} from "./auth-policy";

import type { UserRole } from "@/db/types";

/**
 * AUDITORÍA ADVERSARIAL — `gbs-money-auditor`, paquete B2.
 */

const DOMINIO = "goldenbeautystudio.com.co";

const ALLOWLIST: AllowedIdentity[] = [
  { email: "duena@goldenbeautystudio.com.co", role: "owner", ea_provider_id: null },
  { email: "recepcion@goldenbeautystudio.com.co", role: "admin", ea_provider_id: null },
  { email: "lina@gmail.com", role: "staff", ea_provider_id: 7 },
];

const TODAS: Capability[] = [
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
];

/**
 * La matriz **transcrita del plan**, no del código: § Cuenta de servicio (tabla
 * "Quién puede qué") y § Navegación ("Rol `staff`: ve Hoy (su día), Agenda (su
 * columna), cierra la cuenta de sus propias citas y ve su liquidación […]. No ve
 * totales del día, ni reportes, ni a las demás profesionales, ni puede hacer el
 * cierre diario").
 */
const DEL_PLAN: Record<UserRole, Record<Capability, boolean | "segun-cobra">> = {
  owner: Object.fromEntries(TODAS.map((c) => [c, true])) as Record<Capability, boolean>,
  admin: {
    "cuenta:cerrar-propia": true,
    "cuenta:cerrar-ajena": true,
    "cuenta:cobrar": true,
    "cuenta:corregir-tras-cierre": false,
    "caja:ver": true,
    "caja:cerrar-dia": true,
    "reportes:ver": true,
    "agenda:ver-todas": true,
    "liquidacion:ver-propia": false,
    "liquidacion:ver-todas": false,
    "comisiones:administrar": false,
    "equipo:administrar": false,
    // Recepción crea y corrige clientas: es trabajo de mostrador, con la
    // clienta enfrente. Fusionar no, porque borra una fila de EA.
    "clientes:crear": true,
    "clientes:editar": true,
    "clientes:fusionar": false,
    "catalogo:publicar": false,
    "diagnostico:ver": true,
    "ea:avanzado": false,
    // Recordatorios por `wa.me` (X7): recepción atiende el WhatsApp del
    // estudio, así que manda los avisos y registra las bajas.
    "recordatorios:enviar": true,
    "recordatorios:baja": true,
    // Reservas de la página (push): recepción confirma y acomoda la agenda,
    // así que es quien tiene que enterarse en el momento.
    "avisos:reservas-web": true,
    // Lo de su propia columna, si atiende: el filtro por `ea_provider_id` es del envío.
    "avisos:mis-citas": true,
    // Recepción **ve** el costo por clienta nueva (es un reporte), pero no
    // escribe la inversión en anuncios: es plata y decisión de la dueña.
    "pauta:registrar": false,
    // La lista para Meta es una exportación masiva de datos personales hacia
    // un tercero. Va cifrada, y aun así es de la dueña sola.
    "clientes:exportar": false,
    // Cortesía de la casa: regalar un servicio es decisión de la dueña.
    "cortesia:otorgar": false,
    // Las tarjetas de sellos y el canje del premio son de mostrador.
    "fidelidad:ver": true,
    "fidelidad:canjear": true,
    "recuperar:enviar": true,
    "recuperar:configurar": false,
    // Confirmar el pago de una tarjeta regalo es registrar plata: mostrador.
    "regalos:vender": true,
  },
  staff: {
    "cuenta:cerrar-propia": true,
    "cuenta:cerrar-ajena": false,
    "cuenta:cobrar": "segun-cobra",
    "cuenta:corregir-tras-cierre": false,
    "caja:ver": false,
    "caja:cerrar-dia": false,
    "reportes:ver": false,
    "agenda:ver-todas": false,
    "liquidacion:ver-propia": true,
    "liquidacion:ver-todas": false,
    "comisiones:administrar": false,
    "equipo:administrar": false,
    // Agenda en su columna: una clienta que llega por primera vez hay que
    // crearla para poder agendarla. Corregir o fusionar, no.
    "clientes:crear": true,
    "clientes:editar": false,
    "clientes:fusionar": false,
    "catalogo:publicar": false,
    "diagnostico:ver": false,
    "ea:avanzado": false,
    // El aviso sale del WhatsApp del estudio, no del celular de la técnica: es
    // a ese número a donde la clienta responde para reprogramar.
    "recordatorios:enviar": false,
    "recordatorios:baja": false,
    // El aviso nombra clienta y técnica de cualquier columna: es agenda de
    // todo el equipo, que la técnica no ve.
    "avisos:reservas-web": false,
    // Pero sí lo de **su** columna: el envío filtra por su `ea_provider_id`,
    // así que nunca le llega la clienta de otra.
    "avisos:mis-citas": true,
    "pauta:registrar": false,
    "clientes:exportar": false,
    // La técnica no regala servicios: una cortesía le paga comisión sobre un
    // trabajo que nadie cobró, así que marcarla sería decidir su propia plata.
    "cortesia:otorgar": false,
    // El premio es un descuento sobre su propio servicio; lo aplica el mostrador.
    "fidelidad:ver": false,
    "fidelidad:canjear": false,
    "recuperar:enviar": false,
    "recuperar:configurar": false,
    "regalos:vender": false,
  },
};

describe("AUDIT · la matriz completa, celda por celda, contra el plan", () => {
  it("90 celdas × las tres posiciones de TICKET_STAFF_COBRA", () => {
    for (const role of ["owner", "admin", "staff"] as UserRole[]) {
      for (const capability of TODAS) {
        const esperado = DEL_PLAN[role][capability];

        for (const staffCobra of [undefined, false, true]) {
          const real = can(role, capability, { staffCobra });
          const debe =
            esperado === "segun-cobra" ? staffCobra === true : esperado;

          expect(real, `${role} · ${capability} · cobra=${staffCobra}`).toBe(debe);
        }
      }
    }
  });

  it("`staffCobra` solo concede con el booleano exacto, nunca con una verdad blanda", () => {
    for (const blando of ["true", 1, "1", "yes", {}, []] as unknown[]) {
      expect(can("staff", "cuenta:cobrar", { staffCobra: blando as boolean })).toBe(false);
    }
  });

  it("`cuenta:cobrar` de owner y admin no depende de la env var", () => {
    for (const staffCobra of [undefined, false, true]) {
      expect(can("owner", "cuenta:cobrar", { staffCobra })).toBe(true);
      expect(can("admin", "cuenta:cobrar", { staffCobra })).toBe(true);
    }
  });
});

describe("AUDIT · ownsProvider, exhaustivo", () => {
  it("una staff solo alcanza su propio provider; owner y admin, cualquiera", () => {
    const ids: (number | null)[] = [null, 0, 1, 7, 8, 999];

    for (const sesion of ids) {
      for (const target of ids) {
        expect(ownsProvider("owner", sesion, target)).toBe(true);
        expect(ownsProvider("admin", sesion, target)).toBe(true);
        expect(ownsProvider("staff", sesion, target)).toBe(
          sesion !== null && sesion === target,
        );
      }
    }
  });
});

describe("AUDIT · las compuertas de Workspace", () => {
  it("producto cartesiano de hd × email_verified × allowlist", () => {
    const emails = [
      "duena@goldenbeautystudio.com.co",
      "ajeno@goldenbeautystudio.com.co",
      "lina@gmail.com",
      "",
      "sin-arroba",
      123,
      null,
    ];
    const hds = [DOMINIO, "GoldenBeautyStudio.com.co", " goldenbeautystudio.com.co ", "otro.com", "gmail.com", "", null, 123];
    const verificados = [true, false, "true", "false", 1, 0, null, undefined];

    for (const email of emails) {
      for (const hd of hds) {
        for (const email_verified of verificados) {
          const d = isAllowedIdentity(
            { email, hd, email_verified } as never,
            ALLOWLIST,
            DOMINIO,
          );

          const normalizado = normalizeEmail(email);
          const emailOk = normalizado !== null;
          const hdOk =
            typeof hd === "string" && hd.trim().toLowerCase() === DOMINIO;
          // El dominio del correo tiene que ser el de Workspace, no solo el
          // claim `hd`. Esta línea es el arreglo de H6 expresado como
          // expectativa: sin ella, este barrido afirmaba que
          // `lina@gmail.com` + `hd` del estudio **debía** entrar, que es
          // exactamente el agujero que el hallazgo H6 reportó. El barrido
          // codificaba el comportamiento observado; el test dirigido de H6
          // codificaba la intención. Mandaba la intención.
          const dominioCorreoOk =
            normalizado !== null &&
            normalizado.slice(normalizado.lastIndexOf("@") + 1) === DOMINIO;
          const verifOk = email_verified === true;
          const enLista = findAllowedEntry(email, ALLOWLIST) !== null;

          expect(d.ok, JSON.stringify({ email, hd, email_verified })).toBe(
            emailOk && hdOk && dominioCorreoOk && verifOk && enLista,
          );
        }
      }
    }
  });

  it("un dominio de Workspace vacío no puede volverse 'acepta cualquier cosa'", () => {
    for (const domain of ["", "   "]) {
      for (const hd of [DOMINIO, "", "   ", null]) {
        expect(
          checkWorkspaceClaims(
            { email: "duena@goldenbeautystudio.com.co", hd, email_verified: true } as never,
            domain,
          ).ok,
        ).toBe(false);
      }
    }
  });
});

/**
 * ────────────────────────────────────────────────────────────────────────────
 * HALLAZGO 9 — la compuerta `hd` no compara contra el dominio del correo.
 *
 * § Auth: "el claim `hd` del ID token debe igualar el dominio de Workspace **y**
 * `email_verified` debe ser true". `hd` es el *hosted domain* de la cuenta, y su
 * trabajo es afirmar que la identidad pertenece al Workspace del estudio. El
 * código lo lee como un valor suelto y nunca lo cruza con el correo, así que un
 * token con `email: "lina@gmail.com"` + `hd: "<dominio del estudio>"` pasa las
 * dos compuertas.
 *
 * No es teórico por dónde cae: las técnicas entran con **correo personal** y su
 * fila `staff` vive en la misma `allowed_user` que consulta esta función, así que
 * la tercera compuerta tampoco lo detiene. El test existente del builder se
 * llama "rechaza una cuenta @gmail.com por el claim hd" y solo pasa porque
 * Google no manda `hd` en un token de Gmail: la afirmación que su nombre hace no
 * es la que el código sostiene.
 * ────────────────────────────────────────────────────────────────────────────
 */
describe("AUDIT · el hd tiene que describir al correo que viene en el token", () => {
  it("un correo personal con el hd del estudio no es una identidad de Workspace", () => {
    const decision = isAllowedIdentity(
      { email: "lina@gmail.com", hd: DOMINIO, email_verified: true },
      ALLOWLIST,
      DOMINIO,
    );

    expect(decision).toEqual({ ok: false, reason: "dominio" });
  });
});
