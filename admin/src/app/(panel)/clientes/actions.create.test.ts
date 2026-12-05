import { beforeEach, describe, expect, it, vi } from "vitest";

import { can } from "@/lib/auth-policy";
import type { UserRole } from "@/db/types";

/**
 * Crear una clienta desde el paso "Nueva clienta" de la agenda: la Server
 * Action, llamada directo y con la misma forma que manda `AppointmentForm`.
 *
 * La técnica agenda en su columna, así que tiene que poder dar de alta a la
 * clienta que llega por primera vez. Corregir una que ya existe sigue siendo de
 * mostrador. La matriz que decide es la real (`can()`), no un doble.
 */

let role: UserRole;
let eaProviderId: number | null;
let created: unknown[];

class ForbiddenError extends Error {}

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({ unstable_rethrow: () => {} }));

vi.mock("@/lib/dal", () => ({
  ForbiddenError,
  requireCapability: async (capability: Parameters<typeof can>[1]) => {
    if (!can(role, capability)) throw new ForbiddenError(capability);
    return { userId: `usr_${role}`, role, eaProviderId };
  },
}));

vi.mock("@/db/client", () => ({ getDb: () => ({}) }));
vi.mock("@/db/repositories", () => ({
  auditLogRepository: () => ({ append: async () => {} }),
  repositories: () => ({}),
}));
vi.mock("@/lib/ea/client", () => ({
  createEaClient: () => ({
    customers: {
      list: async () => [],
      create: async (payload: unknown) => {
        created.push(payload);
        return { id: 9001 };
      },
    },
  }),
}));

const { crearClienta, editarClienta } = await import("./actions");

/** Lo que manda el paso "Nueva clienta" de `AppointmentForm`. */
const DESDE_LA_AGENDA = {
  firstName: "Clienta",
  lastName: "Nueva",
  phone: "300 123 4567",
  email: "",
  notes: "",
};

beforeEach(() => {
  created = [];
});

describe("crearClienta desde la agenda", () => {
  it.each([
    ["staff", 4],
    ["staff", 156],
    ["admin", null],
    ["owner", null],
  ] as const)("%s (provider %s) crea la clienta y queda seleccionada", async (r, provider) => {
    role = r;
    eaProviderId = provider;

    const result = await crearClienta(DESDE_LA_AGENDA);

    expect(result.ok).toBe(true);
    expect(result.customer).toEqual({ id: 9001, name: "Clienta Nueva" });
    expect(created).toHaveLength(1);
  });

  it("la técnica sigue sin poder corregir una clienta que ya existe", async () => {
    role = "staff";
    eaProviderId = 156;

    const result = await editarClienta(9001, DESDE_LA_AGENDA);

    expect(result.ok).toBe(false);
  });
});
