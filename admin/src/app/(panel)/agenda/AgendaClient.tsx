"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  useTransition,
} from "react";

import {
  AgendaList,
  DaySheet,
  RangeBar,
  ResourceGrid,
  buildAgendaList,
  datesFor,
  visibleWindow,
  type AgendaView,
  type MovePick,
  type RangeMode,
  type ResizePick,
  type SlotPick,
} from "@/components/calendar";
import styles from "@/components/calendar/calendar.module.css";
import { unmappedStatuses } from "@/components/calendar/status-map";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { EmptyState } from "@/components/ui/EmptyState";
import { formatCOP } from "@/components/ui/format";
import { Panel, PanelInline } from "@/components/ui/Panel";
import { StatusPill } from "@/components/ui/StatusPill";
import { formatDateLong, formatTimeRange } from "@/components/ui/format";
import { useConfirm } from "@/components/ui/Confirm";
import { useToast } from "@/components/ui/Toast";
import { WhatsAppLink } from "@/components/ui/WhatsAppLink";
import { WaSentLabels } from "@/components/ui/WaSentLabels";
import { buildDayGrid, type DayGrid } from "@/lib/calendar-layout";
import type { ConflictReport } from "@/lib/conflict";
import { addMinutes, eaDatePart, type EaLocalDate, type EaLocalDateTime } from "@/lib/ea/datetime";
import type { Appointment } from "@/lib/ea/types";
import { cancelAppointment, removeBlock, saveAppointment, saveBlock } from "./actions";
import { enviarConfirmacion } from "../recordatorios/actions";
import { openWhatsappAfter } from "../recordatorios/open-whatsapp";
import { AttendanceControl } from "../hoy/AttendanceControl";
import { mapEaStatus } from "@/components/calendar/status-map";
import { AdelantosCita } from "../caja/adelantos/DepositForms";
import { AppointmentForm, type AppointmentDraft } from "./AppointmentForm";
import { BlockDetail, describeBlock } from "./BlockDetail";
import { BlockForm } from "./BlockForm";
import {
  blockKey,
  blockProviderId,
  blocksOnDay,
  findBlock,
  formFromBlock,
  type BlockForm as BlockFormValues,
  type BlockRef,
} from "./block-resource";
import type { AgendaData } from "./data";
import {
  isLegacyAgendaId,
  LEGACY_KIND_LABEL,
  LEGACY_LANE_ID,
  legacyHistoryIndex,
  legacyIndex,
  legacyLayerForDay,
  legacyMeta,
  type LegacyAgendaItem,
} from "./legacy";

/**
 * La pantalla de la agenda, del lado del navegador.
 *
 * Lo que hace, y en este orden de importancia:
 *
 * 1. **Rearma la grilla con `buildDayGrid()`** cada vez que llegan datos
 *    nuevos. El servidor manda datos crudos, no una grilla ya hecha: así hay un
 *    solo camino —el mismo en el primer render y en el refresco número
 *    cuarenta— y la agenda no puede verse distinta según por dónde llegó el
 *    dato.
 * 2. **Refresca sola.** Polling del rango visible cada 30 s y refetch al
 *    recuperar el foco de la ventana. Que dos personas editen a la vez es el
 *    caso normal de este estudio, no el raro.
 * 3. **Escribe optimista y revierte.** El bloque se mueve al instante; si el PUT
 *    falla vuelve a su sitio y un toast explica por qué. Y como la escritura ya
 *    ocurrió cuando sale el toast, "Deshacer" **revierte** en vez de retrasar
 *    (la regla de A3): retrasar dejaría la agenda mintiendo seis segundos.
 * 4. **Muestra lo que no se ve.** Citas huérfanas, ocultas antes o después de la
 *    jornada, y estados que el panel no supo traducir. Una cita que desaparece
 *    sin aviso es el peor modo de falla de esta pantalla.
 */

export type AgendaClientProps = {
  initial: AgendaData;
  mode: RangeMode;
  /** Grilla o lista (`?vista=lista`). */
  view: AgendaView;
  anchor: EaLocalDate;
  today: EaLocalDate;
  /** `null` si EA respondió. Con texto, la pantalla está en solo lectura. */
  eaFailure: string | null;
  /** La técnica solo puede bloquearse a sí misma. `null` en dueña y recepción. */
  ownProviderId: number | null;
  canWrite: boolean;
  /** ¿Está prendida la confirmación por WhatsApp (Cloud API)? */
  whatsappConfirmation: boolean;
  /**
   * ¿Puede quien mira mandar la confirmación a mano (`recordatorios:enviar`)?
   * Con eso aparece "Enviar por WhatsApp" en el aviso de cita creada y "Enviar
   * confirmación por WhatsApp" en el detalle de la cita.
   */
  canConfirmByHand: boolean;
  /** `cuenta:cobrar`: registrar, devolver y pasar adelantos desde el detalle. */
  canTakeDeposits?: boolean;
  /** Cita a abrir al entrar (`?cita=`, desde el enlace de un aviso push). */
  openAppointmentId?: number | null;
};

/** Cada cuánto se vuelve a pedir el rango visible. */
const POLL_MS = 30_000;

/** A partir de acá el detalle cabe al lado de la grilla sin taparla. */
const SIDE_PANEL_QUERY = "(min-width: 90rem)";

type PanelState =
  | { kind: "none" }
  | { kind: "detail"; appointment: Appointment }
  /** Una cita del historial de Agenda Pro: solo se mira. */
  | { kind: "legacy"; item: LegacyAgendaItem }
  | { kind: "form"; draft: AppointmentDraft }
  /** Con `editing`, el formulario reemplaza ese bloqueo en vez de sumar uno. */
  | { kind: "block"; date: EaLocalDate; providerId: number | null; editing?: BlockRef }
  /** Un bloqueo ya guardado: se mira, se edita o se quita. */
  | { kind: "blockDetail"; block: BlockRef };

export function AgendaClient({
  initial,
  mode: initialMode,
  view: initialView,
  anchor: initialAnchor,
  today,
  eaFailure,
  ownProviderId,
  canWrite,
  whatsappConfirmation,
  canConfirmByHand,
  canTakeDeposits = false,
  openAppointmentId = null,
}: AgendaClientProps) {
  const { toast } = useToast();
  const confirm = useConfirm();

  const [mode, setMode] = useState<RangeMode>(initialMode);
  const [view, setView] = useState<AgendaView>(initialView);
  // Si al pasar a Lista el rango era Día, la lista se abre en la semana —una
  // lista de un día es la grilla con otra forma— y al volver a la grilla se
  // devuelve el Día. Solo si fue la lista quien lo cambió.
  const [weekForList, setWeekForList] = useState(false);
  const [anchor, setAnchor] = useState<EaLocalDate>(initialAnchor);
  const [data, setData] = useState<AgendaData>(initial);
  const [failure, setFailure] = useState<string | null>(eaFailure);
  const [expand, setExpand] = useState({ before: 0, after: 0 });
  const [panel, setPanel] = useState<PanelState>({ kind: "none" });
  const [movingId, setMovingId] = useState<number | null>(null);
  const [pendingIds, setPendingIds] = useState<number[]>([]);
  const [report, setReport] = useState<ConflictReport | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [sidePanel, setSidePanel] = useState(false);
  const [saving, startSave] = useTransition();
  const now = useNow();

  const dates = useMemo(() => datesFor(mode, anchor), [mode, anchor]);
  const dateKey = dates.join(",");

  useEffect(() => {
    const query = window.matchMedia(SIDE_PANEL_QUERY);
    const sync = () => setSidePanel(query.matches);
    sync();
    query.addEventListener("change", sync);
    return () => query.removeEventListener("change", sync);
  }, []);

  // ── Refresco ─────────────────────────────────────────────────────────────

  const refresh = useCallback(
    async (signal?: AbortSignal) => {
      try {
        // **Absoluta, no relativa.** `fetch("datos?…")` desde `/admin/agenda`
        // —sin barra final— resuelve contra `/admin/`, no contra
        // `/admin/agenda/`: pedía `/admin/datos`, que no existe. El fallo era
        // invisible porque el `catch` de abajo se traga los errores de red a
        // propósito, así que la agenda simplemente no se actualizaba nunca:
        // una cita recién creada no aparecía hasta recargar a mano, y el
        // sondeo de 30 s tampoco traía nada.
        //
        // `basePath` va explícito porque `fetch` no lo agrega —solo lo hacen
        // `<Link>` y el router— y la app entera vive bajo `/admin`.
        const response = await fetch(`/admin/agenda/datos?dias=${dateKey}`, {
          signal,
          cache: "no-store",
        });

        if (response.status === 503) {
          const body = (await response.json()) as { error?: string };
          setFailure(body.error ?? "Easy!Appointments no responde.");
          return;
        }
        if (!response.ok) return;

        setData((await response.json()) as AgendaData);
        setFailure(null);
      } catch {
        // Un `AbortError` al cambiar de día no es una falla, y un fallo de red
        // suelto tampoco tiene por qué borrar lo que ya se está viendo: el
        // siguiente intento llega en treinta segundos.
      }
    },
    [dateKey],
  );

  // Al cambiar el rango se pide de inmediato: el servidor solo trajo el rango
  // con el que se abrió la pantalla.
  const firstRange = useRef(dateKey);
  useEffect(() => {
    if (firstRange.current === dateKey) return;
    const controller = new AbortController();
    void refresh(controller.signal);
    return () => controller.abort();
  }, [dateKey, refresh]);

  // Polling + refetch al recuperar el foco. El intervalo se pausa con la
  // pestaña escondida: treinta consultas por minuto a EA desde diez pestañas
  // olvidadas es carga real sobre una VM chica.
  useEffect(() => {
    const controller = new AbortController();

    const tick = () => {
      if (document.visibilityState === "hidden") return;
      void refresh(controller.signal);
    };

    const timer = setInterval(tick, POLL_MS);
    window.addEventListener("focus", tick);
    document.addEventListener("visibilitychange", tick);

    return () => {
      controller.abort();
      clearInterval(timer);
      window.removeEventListener("focus", tick);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [refresh]);

  // Un aviso push llegó con el panel abierto: algo cambió en la agenda, así que
  // se pide ya en vez de esperar al siguiente sondeo. El service worker manda
  // el mensaje (`public/sw.js`); el aviso del sistema sale igual.
  useEffect(() => {
    const sw = typeof navigator === "undefined" ? undefined : navigator.serviceWorker;
    if (sw === undefined) return;
    const onMessage = (event: MessageEvent) => {
      const message = event.data as { type?: unknown } | null;
      if (message?.type === "gbs:push") void refresh();
    };
    sw.addEventListener("message", onMessage);
    return () => sw.removeEventListener("message", onMessage);
  }, [refresh]);

  // `?cita=` (el enlace de un aviso): abre el detalle de esa cita una vez, en
  // cuanto está en los datos, y se borra de la URL para que recargar o
  // compartir el enlace de la agenda no la vuelva a abrir. Si la cita no está
  // —cancelada, o de una columna que quien mira no ve— se abre solo el día.
  const toOpen = useRef(openAppointmentId);
  useEffect(() => {
    const id = toOpen.current;
    if (id === null) return;
    toOpen.current = null;
    const url = new URL(window.location.href);
    url.searchParams.delete("cita");
    window.history.replaceState(null, "", url.toString());
    const appointment = data.appointments.find((a) => a.id === id);
    if (appointment) setPanel({ kind: "detail", appointment });
  }, [data.appointments]);

  // La URL sigue al estado sin volver al servidor: `history.replaceState` deja
  // el enlace compartible y no dispara una navegación que pediría los mismos
  // datos que el polling ya trae.
  useEffect(() => {
    const url = new URL(window.location.href);
    url.searchParams.set("rango", mode);
    url.searchParams.set("dia", anchor);
    if (view === "lista") url.searchParams.set("vista", "lista");
    else url.searchParams.delete("vista");
    window.history.replaceState(null, "", url.toString());
  }, [mode, anchor, view]);

  const changeView = (next: AgendaView) => {
    if (next === view) return;
    if (next === "lista" && mode === "dia") {
      setMode("semana");
      setWeekForList(true);
    } else if (next === "grilla" && weekForList && mode === "semana") {
      setMode("dia");
      setWeekForList(false);
    } else {
      setWeekForList(false);
    }
    setView(next);
  };

  // ── La grilla ────────────────────────────────────────────────────────────

  const window_ = useMemo(
    () => visibleWindow(data.providers, dates, expand.before, expand.after),
    [data.providers, dates, expand],
  );

  // El historial de Agenda Pro entra **solo** a la entrada de la grilla, como
  // citas sintéticas de id negativo (ver `legacy.ts`). `data.appointments` no
  // se toca: el formulario, los avisos y las escrituras nunca las ven.
  const legacyById = useMemo(() => legacyIndex(data.legacy ?? []), [data.legacy]);
  const history = useMemo(() => legacyHistoryIndex(data.legacy ?? []), [data.legacy]);
  const gridMeta = useMemo(
    () => ({ ...data.meta, ...legacyMeta(data.legacy ?? []) }),
    [data.meta, data.legacy],
  );

  const grids: DayGrid[] = useMemo(
    () =>
      dates.map((date) => {
        const legacy = legacyLayerForDay(data.legacy ?? [], data.providers, date);
        return buildDayGrid({
          range: {
            date,
            startMinute: window_.startMinute,
            endMinute: window_.endMinute,
            // 15 minutos es la rejilla de EA y la del estudio. No sale de un
            // servicio concreto a propósito: la grilla es una sola y no puede
            // cambiar de paso según qué cita se mire.
            slotMinutes: 15,
          },
          providers: legacy.providers,
          appointments: [...data.appointments, ...legacy.appointments],
          unavailabilities: data.unavailabilities,
          blockedPeriods: data.blockedPeriods,
          now,
        });
      }),
    [dates, window_, data, now],
  );

  // La lista lee lo mismo que la grilla —citas de EA más el historial de Agenda
  // Pro como citas sintéticas— pero sin la ventana de horas: en una lista no hay
  // "antes de las 8" que esconder.
  const listDays = useMemo(
    () =>
      buildAgendaList(
        dates,
        new Map(
          dates.map((date) => {
            const legacy = legacyLayerForDay(data.legacy ?? [], data.providers, date);
            return [
              date,
              {
                providers: legacy.providers,
                appointments: [...data.appointments, ...legacy.appointments],
              },
            ];
          }),
        ),
      ),
    [dates, data],
  );

  const legacyVisible = useMemo(() => {
    const visible = new Set<string>(dates);
    return (data.legacy ?? []).filter((item) => visible.has(item.start.slice(0, 10))).length;
  }, [data.legacy, dates]);

  const orphans = grids[0]?.orphanAppointments ?? [];
  const unknown = useMemo(
    () => unmappedStatuses(data.appointments.map((a) => a.status)),
    [data.appointments],
  );

  // ── Escrituras ───────────────────────────────────────────────────────────

  /**
   * Aplica un cambio en local antes de que el servidor conteste, y devuelve
   * cómo deshacerlo.
   *
   * Es el corazón del "optimista con rollback": el bloque se mueve al instante y
   * si el PUT falla vuelve exactamente a donde estaba, porque el estado anterior
   * quedó capturado acá y no reconstruido después.
   */
  const applyLocal = useCallback((id: number, patch: Partial<Appointment>) => {
    let previous: Appointment | null = null;
    setData((current) => ({
      ...current,
      appointments: current.appointments.map((appointment) => {
        if (appointment.id !== id) return appointment;
        previous = appointment;
        return { ...appointment, ...patch };
      }),
    }));
    return () => {
      if (!previous) return;
      const restore = previous;
      setData((current) => ({
        ...current,
        appointments: current.appointments.map((a) => (a.id === id ? restore : a)),
      }));
    };
  }, []);

  const commitMove = useCallback(
    (appointment: Appointment, start: EaLocalDateTime, end: EaLocalDateTime, providerId: number) => {
      const rollback = applyLocal(appointment.id, { start, end, providerId });
      setPendingIds((ids) => [...ids, appointment.id]);
      setMovingId(null);

      startSave(async () => {
        const result = await saveAppointment({
          id: appointment.id,
          providerId,
          serviceId: appointment.serviceId ?? 0,
          customerId: appointment.customerId ?? 0,
          start,
          end,
        });

        setPendingIds((ids) => ids.filter((id) => id !== appointment.id));

        if (result.status === "ok") {
          toast({
            message: "Cita movida.",
            tone: "ok",
            undo: {
              // La escritura ya ocurrió: Deshacer revierte, no cancela. Se
              // manda `force` porque el sitio original acaba de quedar libre
              // pero el motor podría ver algo que entró en el medio, y en un
              // deshacer la intención es explícita.
              onUndo: () => {
                rollback();
                void saveAppointment({
                  id: appointment.id,
                  providerId: appointment.providerId ?? providerId,
                  serviceId: appointment.serviceId ?? 0,
                  customerId: appointment.customerId ?? 0,
                  start: appointment.start,
                  end: appointment.end,
                  force: true,
                });
              },
            },
          });
          void refresh();
          return;
        }

        rollback();

        if (result.status === "conflict") {
          // Un choque al arrastrar no abre un diálogo encima de la grilla: el
          // bloque vuelve y el toast dice qué pasó. El diálogo con "Guardar de
          // todas formas" es del formulario, donde hay sitio para leerlo.
          toast({
            message: `No se movió: ${result.report.conflicts[0]?.message ?? "hay un choque."}`,
            tone: "warn",
            duration: 0,
          });
          return;
        }

        toast({ message: result.message, tone: "error" });
      });
    },
    [applyLocal, refresh, toast],
  );

  const onMove = useCallback(
    ({ appointment, providerId, date, minute }: MovePick) => {
      const length = lengthMinutes(appointment);
      const start = atMinute(date, minute);
      commitMove(appointment, start, addMinutes(start, length), providerId);
    },
    [commitMove],
  );

  const onResize = useCallback(
    ({ appointment, endMinute }: ResizePick) => {
      const date = eaDatePart(appointment.start);
      commitMove(
        appointment,
        appointment.start,
        atMinute(date, endMinute),
        appointment.providerId ?? 0,
      );
    },
    [commitMove],
  );

  const onPickSlot = useCallback(
    ({ providerId, date, minute }: SlotPick) => {
      // Con "Mover" armado, tocar un hueco es soltar. Es el gesto táctil que
      // reemplaza al arrastre.
      if (movingId !== null) {
        const appointment = data.appointments.find((a) => a.id === movingId);
        if (appointment) onMove({ appointment, providerId, date, minute });
        return;
      }

      setReport(null);
      setFormError(null);
      setPanel({
        kind: "form",
        draft: {
          providerId,
          serviceId: null,
          customerId: null,
          customerName: null,
          date,
          startTime: hhmm(minute),
          endTime: hhmm(minute + 60),
          notes: "",
          status: "Reservada",
          // Arranca apagado siempre: forzar el horario es una decisión de ese
          // turno, no una preferencia que se quede pegada al formulario.
          allowOutsideHours: false,
          sendWhatsappConfirmation: true,
          extraServiceIds: [],
        },
      });
    },
    [data.appointments, movingId, onMove],
  );

  /**
   * Confirmarle a la clienta por WhatsApp, a mano. Queda registrada igual que
   * desde Recordatorios (`registerManualConfirmation`), así "Reservas nuevas" la
   * muestra confirmada. Tiene que llamarse dentro del clic: abre la pestaña.
   */
  const confirmByWhatsapp = (appointmentId: number) => {
    openWhatsappAfter(() => enviarConfirmacion({ eaAppointmentId: appointmentId }))
      .then(({ result, opened }) => {
        if (!result.ok) {
          toast({ message: result.message, tone: "error", duration: 0 });
          return;
        }
        toast({
          message: result.already
            ? `Ya estaba confirmada. ${result.sentLabel}.`
            : opened
              ? "Confirmación registrada. Dale enviar en WhatsApp."
              : "Confirmación registrada, pero el navegador no abrió WhatsApp. Ábrela desde Recordatorios.",
          tone: opened || result.already ? "ok" : "warn",
        });
      })
      .catch(() => {
        toast({ message: "No se pudo conectar con el panel. Intenta de nuevo.", tone: "error" });
      });
  };

  const submitAppointment = (draft: AppointmentDraft, force: boolean) => {
    setFormError(null);
    startSave(async () => {
      const result = await saveAppointment({
        id: draft.id,
        providerId: draft.providerId,
        serviceId: draft.serviceId ?? 0,
        customerId: draft.customerId ?? 0,
        start: `${draft.date} ${draft.startTime}:00`,
        end: `${draft.date} ${draft.endTime}:00`,
        notes: draft.notes,
        status: draft.status,
        allowOutsideHours: draft.allowOutsideHours,
        sendWhatsappConfirmation:
          whatsappConfirmation && draft.id === undefined && draft.sendWhatsappConfirmation,
        extraServiceIds: draft.extraServiceIds,
        force,
      });

      if (result.status === "ok") {
        setPanel({ kind: "none" });
        setReport(null);
        // Una cita nueva se confirma a la clienta. Si la Cloud API ya la mandó
        // sola, no se ofrece; si no, el botón del aviso la abre en WhatsApp.
        const autoSent = whatsappConfirmation && draft.sendWhatsappConfirmation;
        const createdId = result.appointmentId;
        if (draft.id === undefined && canConfirmByHand && !autoSent && createdId !== undefined) {
          toast({
            message: "Cita creada.",
            tone: "ok",
            duration: 15_000,
            undo: {
              // Corto: el aviso ya dice "Cita creada." y el botón cabe al lado.
              label: "Enviar por WhatsApp",
              icon: "mensaje",
              onUndo: () => confirmByWhatsapp(createdId),
            },
          });
        } else {
          toast({ message: draft.id ? "Cita guardada." : "Cita creada.", tone: "ok" });
        }
        void refresh();
        return;
      }

      if (result.status === "conflict") {
        setReport(result.report);
        return;
      }

      setFormError(result.message);
    });
  };

  const submitBlock = (values: BlockFormValues) => {
    setFormError(null);
    const editing = panel.kind === "block" ? panel.editing : undefined;
    startSave(async () => {
      const result = await saveBlock(values, editing ? blockKey(editing) : undefined);

      if (result.status === "ok") {
        setPanel({ kind: "none" });
        const opening = values.scope === "profesional" && values.kind === "horario" && !values.allDay;
        toast({
          message: opening
            ? editing
              ? "Horario especial actualizado."
              : result.created === 1
                ? "Horario especial guardado."
                : `${result.created} horarios especiales guardados.`
            : editing
              ? "Bloqueo actualizado."
              : result.created === 1
                ? "Bloqueo guardado."
                : `${result.created} bloqueos guardados.`,
          tone: "ok",
        });
        void refresh();
        return;
      }

      // Un fallo a medias ya escribió algo: la agenda tiene que mostrarlo.
      void refresh();

      setFormError(
        result.status === "invalid"
          ? (result.errors[0]?.message ?? "Revisa el formulario.")
          : result.message,
      );
    });
  };

  const doRemoveBlock = async (block: BlockRef) => {
    // Confirma porque no hay "Deshacer": volver a crearlo le daría otro id, y
    // para entonces la reserva web ya pudo haber ofrecido ese hueco.
    const ok = await confirm({
      title: "¿Eliminar el bloqueo?",
      body: "Ese rato vuelve a quedar libre para agendar, también en la reserva en línea.",
      confirmLabel: "Eliminar",
      tone: "danger",
    });
    if (!ok) return;

    startSave(async () => {
      const result = await removeBlock(blockKey(block));
      if (result.status === "ok") {
        setPanel({ kind: "none" });
        toast({ message: "Bloqueo eliminado.", tone: "ok" });
        void refresh();
        return;
      }
      toast({
        message: result.status === "error" ? result.message : "No se pudo eliminar el bloqueo.",
        tone: "error",
      });
      void refresh();
    });
  };

  const doCancel = async (appointment: Appointment) => {
    // La única acción destructiva que **sí** confirma: cancelar notifica a la
    // clienta, y una notificación no se deshace (§ Interacción).
    const ok = await confirm({
      title: "¿Cancelar la cita?",
      body: "Le llega un aviso a quien reservó, y ese aviso no se deshace.",
      confirmLabel: "Cancelar la cita",
      tone: "danger",
    });
    if (!ok) return;

    startSave(async () => {
      const result = await cancelAppointment(appointment.id, appointment.providerId ?? 0);
      if (result.status === "ok") {
        setPanel({ kind: "none" });
        toast({ message: "Cita cancelada.", tone: "ok" });
        void refresh();
        return;
      }
      toast({
        message: result.status === "error" ? result.message : "No se pudo cancelar.",
        tone: "error",
      });
    });
  };

  // ── Render ───────────────────────────────────────────────────────────────

  const readOnly = !canWrite || failure !== null;

  const pickAppointment = (appointment: Appointment) => {
    // Un bloque de historial abre su detalle de solo lectura, nunca el de una
    // cita de EA (que trae Editar, Mover y Cancelar).
    if (isLegacyAgendaId(appointment.id)) {
      const item = legacyById[appointment.id];
      if (item) setPanel({ kind: "legacy", item });
      return;
    }
    setPanel({ kind: "detail", appointment });
  };

  const providerNames = useMemo(
    () => new Map(data.providers.map((p) => [p.id, p.name])),
    [data.providers],
  );

  /** Una técnica maneja solo los suyos; dueña y recepción, todos. */
  const canManageBlock = (block: BlockRef) =>
    !readOnly && (ownProviderId === null || blockProviderId(block) === ownProviderId);

  const pickBlock = (block: BlockRef) => setPanel({ kind: "blockDetail", block });

  const pickBand = (origin: string, sourceId: number | null) => {
    const block = findBlock(origin, sourceId, data);
    if (block) {
      pickBlock(block);
      return;
    }
    // Otro lo quitó entre dos refrescos: se dice, y se trae lo de ahora.
    toast({ message: "Ese bloqueo ya no existe.", tone: "neutral" });
    void refresh();
  };

  const listBlocks = useMemo(
    () => new Map(dates.map((date) => [date, blocksOnDay(date, data)])),
    [dates, data],
  );

  const selectedId =
    panel.kind === "detail" ? panel.appointment.id : panel.kind === "legacy" ? panel.item.id : null;

  const detail =
    panel.kind === "legacy" ? (
      <LegacyDetail item={panel.item} />
    ) : panel.kind === "detail" ? (
      <AppointmentDetail
        appointment={panel.appointment}
        meta={data.meta}
        readOnly={readOnly}
        moving={movingId === panel.appointment.id}
        onMove={() => {
          setMovingId(panel.appointment.id);
          setPanel({ kind: "none" });
          toast({ message: "Toca el hueco de destino.", tone: "neutral", duration: 6000 });
        }}
        onEdit={() => {
          setReport(null);
          setFormError(null);
          setPanel({
            kind: "form",
            draft: draftFrom(panel.appointment, data.meta, data.planned),
          });
        }}
        onCancelAppointment={() => doCancel(panel.appointment)}
        depositsToday={canTakeDeposits ? today : null}
        onConfirmByWhatsapp={
          canConfirmByHand && !readOnly
            ? () => confirmByWhatsapp(panel.appointment.id)
            : null
        }
        onAttendance={(status) => {
          // EA ya lo aceptó: la grilla y el panel se ponen al día sin esperar
          // al sondeo de 30 s.
          applyLocal(panel.appointment.id, { status });
          setPanel({ kind: "detail", appointment: { ...panel.appointment, status } });
          void refresh();
        }}
      />
    ) : null;

  const body =
    panel.kind === "form" ? (
      <AppointmentForm
        // El borrador es estado interno del formulario; cuando cambia la cita
        // que se está editando, el formulario se **remonta** en vez de
        // sincronizarse con un efecto. Es el patrón que recomienda React y el
        // que evita el render en cascada de un `setState` dentro de un efecto.
        key={formKey(panel.draft)}
        draft={panel.draft}
        providers={data.providers.map((p) => ({ id: p.id, name: p.name }))}
        services={data.services}
        combos={data.combos}
        combosReason={data.combosReason}
        meta={data.meta}
        report={report}
        error={formError}
        saving={saving}
        canConfirmByWhatsapp={whatsappConfirmation}
        onSubmit={submitAppointment}
        onCancel={() => setPanel({ kind: "none" })}
      />
    ) : panel.kind === "block" ? (
      <BlockForm
        // Como el de la cita: otro bloqueo a editar es otro formulario.
        key={panel.editing ? `${panel.editing.resource}:${panel.editing.item.id}` : "nuevo"}
        providers={data.providers.map((p) => ({ id: p.id, name: p.name }))}
        date={panel.date}
        providerId={panel.providerId}
        lockedProviderId={ownProviderId}
        initial={panel.editing ? formFromBlock(panel.editing) : null}
        saving={saving}
        error={formError}
        onSubmit={submitBlock}
        onCancel={() =>
          setPanel(panel.editing ? { kind: "blockDetail", block: panel.editing } : { kind: "none" })
        }
      />
    ) : panel.kind === "blockDetail" ? (
      <BlockDetail
        block={panel.block}
        providerNames={providerNames}
        canManage={canManageBlock(panel.block)}
        saving={saving}
        onEdit={() => {
          setFormError(null);
          setPanel({
            kind: "block",
            date: dates[0],
            providerId: blockProviderId(panel.block),
            editing: panel.block,
          });
        }}
        onRemove={() => doRemoveBlock(panel.block)}
      />
    ) : (
      detail
    );

  const panelTitle =
    panel.kind === "form"
      ? panel.draft.id === undefined
        ? "Nueva cita"
        : "Editar cita"
      : panel.kind === "block"
        ? panel.editing
          ? isSpecialHours(panel.editing)
            ? "Editar horario especial"
            : "Editar bloqueo"
          : "Bloquear o abrir horario"
        : panel.kind === "blockDetail"
          ? isSpecialHours(panel.block)
            ? "Horario especial"
            : "Bloqueo"
        : panel.kind === "legacy"
          ? "Cita de Agenda Pro"
          : "Cita";

  const newAppointment = () =>
    onPickSlot({
      providerId: data.providers[0]?.id ?? 0,
      // Con varios días a la vista, la cita nueva arranca hoy si hoy está
      // entre ellos: en Semana, el lunes casi nunca es el día.
      date: dates.includes(today) ? today : dates[0],
      minute: window_.startMinute,
    });

  return (
    <div className={styles.frame}>
      <RangeBar
        mode={mode}
        anchor={anchor}
        today={today}
        onMode={(next) => {
          setMode(next);
          setWeekForList(false);
        }}
        onAnchor={setAnchor}
        view={view}
        onView={changeView}
        actions={
          <>
            <span className={styles.barSpacer} />
            {/* Imprimir la hoja de ruta es cosa del mostrador: en el celular
                no se ofrece. */}
            <span className="ui-only-wide">
              <Button size="sm" variant="ghost" onClick={() => globalThis.print()}>
                Imprimir
              </Button>
            </span>
            {/* En el celular queda el candado solo: con Lista y los tres
                rangos, la palabra empujaba el botón a una tercera fila. */}
            <Button
              size="sm"
              icon="candado"
              aria-label="Bloquear o abrir horario"
              disabled={readOnly}
              onClick={() => {
                setFormError(null);
                setPanel({ kind: "block", date: dates[0], providerId: ownProviderId });
              }}
            >
              <span className="ui-text-wide">Bloqueos y horarios</span>
            </Button>
            <span className="ui-only-wide">
              <Button
                size="sm"
                variant="primary"
                icon="mas-signo"
                disabled={readOnly || data.providers.length === 0}
                onClick={newAppointment}
              >
                Nueva cita
              </Button>
            </span>
          </>
        }
      />

      {/* En el celular, la acción principal flota donde llega el pulgar. */}
      <button
        type="button"
        className="ui-fab"
        disabled={readOnly || data.providers.length === 0}
        onClick={newAppointment}
      >
        <Icon name="mas-signo" size={20} />
        Nueva cita
      </button>

      <Notices
        failure={failure}
        orphans={orphans.length}
        unknown={unknown}
        moving={movingId !== null}
        onCancelMove={() => setMovingId(null)}
        legacy={legacyVisible}
      />

      {data.providers.length === 0 ? (
        <EmptyState
          icon="equipo"
          title="Todavía no hay profesionales"
          body="La agenda dibuja una columna por profesional de Easy!Appointments. Sin ninguna, no hay dónde agendar."
        />
      ) : (
        <div className={styles.row}>
          <div className={styles.rowMain}>
            {view === "lista" ? (
              <AgendaList
                days={listDays}
                meta={gridMeta}
                history={history}
                today={today}
                selectedId={selectedId}
                onPickAppointment={pickAppointment}
                blocks={listBlocks}
                describeBlock={(block) => describeBlock(block, providerNames)}
                onPickBlock={pickBlock}
              />
            ) : (
              <ResourceGrid
                days={grids}
                meta={gridMeta}
                history={history}
                readOnlyColumns={[LEGACY_LANE_ID]}
                today={today}
                selectedId={selectedId}
                movingId={movingId}
                pendingIds={pendingIds}
                readOnly={readOnly}
                onPickSlot={onPickSlot}
                onPickAppointment={pickAppointment}
                onPickBand={(band) => pickBand(band.origin, band.sourceId)}
                onMove={onMove}
                onResize={onResize}
                onRevealHidden={(direction) =>
                  setExpand((current) =>
                    direction === -1
                      ? { ...current, before: current.before + 1 }
                      : { ...current, after: current.after + 1 },
                  )
                }
              />
            )}
          </div>

          {/* ≥1440: el panel vive al lado y no tapa la grilla. Es la diferencia
              entre consultar una cita y perder de vista la tarde. */}
          {sidePanel && panel.kind !== "none" ? (
            <div className={styles.rowSide}>
              <PanelInline title={panelTitle} onClose={() => setPanel({ kind: "none" })}>
                {body}
              </PanelInline>
            </div>
          ) : null}
        </div>
      )}

      {!sidePanel ? (
        <Panel
          open={panel.kind !== "none"}
          onClose={() => setPanel({ kind: "none" })}
          title={panelTitle}
          dismissable={
            panel.kind === "detail" || panel.kind === "legacy" || panel.kind === "blockDetail"
          }
        >
          {body}
        </Panel>
      ) : null}

      <DaySheet days={grids} meta={gridMeta} history={history} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Avisos
// ---------------------------------------------------------------------------

function Notices({
  failure,
  orphans,
  unknown,
  moving,
  onCancelMove,
  legacy,
}: {
  failure: string | null;
  orphans: number;
  unknown: readonly string[];
  moving: boolean;
  onCancelMove: () => void;
  /** Cuántas citas del historial de Agenda Pro hay en los días visibles. */
  legacy: number;
}) {
  if (!failure && orphans === 0 && unknown.length === 0 && !moving && legacy === 0) return null;

  return (
    <div className={styles.notices}>
      {/* Dicho en texto y no solo con el atenuado: sin esta línea, alguien
          que vea un bloque rayado va a intentar editarlo y no va a saber por
          qué no puede. */}
      {legacy > 0 ? (
        <div className={styles.notice} role="status">
          <span>
            <strong>
              {legacy === 1
                ? "1 cita del historial de Agenda Pro"
                : `${legacy} citas del historial de Agenda Pro`}
            </strong>{" "}
            en estos días. Se ven rayadas y son de solo lectura: no se editan, no se mueven y no
            pasan por caja.
          </span>
        </div>
      ) : null}

      {moving ? (
        <div className={styles.notice} role="status">
          <span style={{ flex: 1 }}>
            <strong>Moviendo una cita.</strong> Toca el hueco de destino.
          </span>
          <Button size="sm" variant="ghost" onClick={onCancelMove}>
            Cancelar
          </Button>
        </div>
      ) : null}

      {failure ? (
        <div className={styles.notice} role="status">
          <span>
            <strong>{failure}</strong> La agenda está en solo lectura: se ve lo último que se pudo
            leer y no se puede guardar nada.
          </span>
        </div>
      ) : null}

      {/* Citas sin columna donde vivir. El motor las reporta en vez de
          descartarlas, y por eso acá se muestran: una cita que desaparece de la
          agenda sin aviso es el peor modo de falla de esta pantalla. */}
      {orphans > 0 ? (
        <div className={styles.notice} role="status">
          <span>
            <strong>
              {orphans} {orphans === 1 ? "cita no tiene profesional" : "citas no tienen profesional"}
            </strong>{" "}
            asignada, o la tienen fuera de la lista. No se dibujan en ninguna columna; hay que
            arreglarlas en Easy!Appointments.
          </span>
        </div>
      ) : null}

      {unknown.length > 0 ? (
        <div className={styles.notice} role="status">
          <span>
            <strong>Hay estados que el panel no reconoce.</strong> Se dibujan punteados. Revisa la
            lista de estados en Easy!Appointments:
            <ul className={styles.noticeList}>
              {unknown.map((raw) => (
                <li key={raw}>{raw === "" ? "(sin estado)" : `«${raw}»`}</li>
              ))}
            </ul>
          </span>
        </div>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Detalle
// ---------------------------------------------------------------------------

function AppointmentDetail({
  appointment,
  meta,
  readOnly,
  moving,
  onMove,
  onEdit,
  onCancelAppointment,
  onAttendance,
  onConfirmByWhatsapp,
  depositsToday,
}: {
  appointment: Appointment;
  meta: AgendaData["meta"];
  readOnly: boolean;
  moving: boolean;
  onMove: () => void;
  onEdit: () => void;
  onCancelAppointment: () => void;
  onAttendance: (eaStatus: string) => void;
  /** `null` = quien mira no manda mensajes por WhatsApp. */
  onConfirmByWhatsapp: (() => void) | null;
  /** El día de hoy si quien mira registra adelantos (`cuenta:cobrar`); `null` si no. */
  depositsToday: string | null;
}) {
  const info = meta[appointment.id];

  return (
    <div className={styles.detail}>
      <div className={styles.detailRows}>
        <span className={styles.detailKey}>Cliente</span>
        <span className={styles.detailValue}>{info?.customer ?? "Sin cliente"}</span>

        {info?.phone ? (
          <>
            <span className={styles.detailKey}>Teléfono</span>
            <span className={styles.detailValue}>
              {/* El teléfono de EA llega como lo tecleó alguien: el componente
                  lo normaliza antes de armar el `wa.me` y el `tel:`. */}
              <WhatsAppLink phone={info.phone} customerName={info.customer} withCall />
            </span>
          </>
        ) : null}

        {info?.waSent && info.waSent.length > 0 ? (
          <>
            <span className={styles.detailKey}>Mensajes</span>
            <span className={styles.detailValue}>
              <WaSentLabels labels={info.waSent} />
            </span>
          </>
        ) : null}

        {info?.deposit && depositsToday === null ? (
          <>
            <span className={styles.detailKey}>Adelanto</span>
            <span className={styles.detailValue}>{formatCOP(info.deposit)} ya pagado</span>
          </>
        ) : null}

        <span className={styles.detailKey}>Servicio</span>
        <span className={styles.detailValue}>{info?.service ?? "Sin servicio"}</span>

        <span className={styles.detailKey}>Cuándo</span>
        <span className={styles.detailValue}>
          {formatDateLong(appointment.start)} · {formatTimeRange(appointment.start, appointment.end)}
        </span>

        <span className={styles.detailKey}>Estado</span>
        <span className={styles.detailValue}>
          <StatusPill status={mapEaStatus(appointment.status)} size="sm" />
        </span>

        {appointment.notes ? (
          <>
            <span className={styles.detailKey}>Notas</span>
            <span className={styles.detailValue}>{appointment.notes}</span>
          </>
        ) : null}
      </div>

      {/* La agenda no lee la plata: `closed` desconocido. Si la cuenta está
          cerrada, la acción lo sabe y no deja deshacer ni acusar. */}
      <AttendanceControl
        eaAppointmentId={appointment.id}
        start={appointment.start}
        status={appointment.status}
        closed={null}
        readOnly={readOnly}
        onMarked={({ eaStatus }) => onAttendance(eaStatus)}
      />

      {depositsToday !== null ? (
        <AdelantosCita
          key={appointment.id}
          eaAppointmentId={appointment.id}
          today={depositsToday}
          readOnly={readOnly}
        />
      ) : null}

      {onConfirmByWhatsapp ? (
        <Button icon="mensaje" onClick={onConfirmByWhatsapp} block>
          Enviar confirmación por WhatsApp
        </Button>
      ) : null}

      {!readOnly ? (
        <div className={styles.formRow}>
          <Button variant="primary" onClick={onEdit} block>
            Editar
          </Button>
          <Button onClick={onMove} disabled={moving} block>
            Mover
          </Button>
          <Button variant="danger" onClick={onCancelAppointment} block>
            Cancelar cita
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/**
 * El detalle de una cita de Agenda Pro. Sin un solo botón de acción, a
 * propósito: no existe en EA, ya se cobró en su momento y su plata ya está en
 * Actual Budget. Lo único que se puede hacer es mirarla.
 */
function LegacyDetail({ item }: { item: LegacyAgendaItem }) {
  return (
    <div className={styles.detail}>
      <div className={styles.detailRows}>
        <span className={styles.detailKey}>Origen</span>
        <span className={styles.detailValue}>Historial de Agenda Pro · solo lectura</span>

        <span className={styles.detailKey}>Cliente</span>
        <span className={styles.detailValue}>{item.clientName ?? "Sin cliente"}</span>

        {item.phone ? (
          <>
            <span className={styles.detailKey}>Teléfono</span>
            <span className={styles.detailValue}>
              <WhatsAppLink phone={item.phone} customerName={item.clientName} withCall />
            </span>
          </>
        ) : null}

        <span className={styles.detailKey}>Servicio</span>
        <span className={styles.detailValue}>{item.serviceName}</span>

        <span className={styles.detailKey}>Quien atendió</span>
        <span className={styles.detailValue}>{item.providerName ?? "Sin registrar"}</span>

        <span className={styles.detailKey}>Cuándo</span>
        <span className={styles.detailValue}>
          {formatDateLong(item.start)} · {formatTimeRange(item.start, item.end)}
          {item.durationDerived ? null : (
            <>
              {" "}
              <em>(duración supuesta: Agenda Pro no guardó la hora de fin)</em>
            </>
          )}
        </span>

        <span className={styles.detailKey}>Estado</span>
        <span className={styles.detailValue}>
          {LEGACY_KIND_LABEL[item.kind]}
          {item.status ? ` · «${item.status}» en Agenda Pro` : ""}
        </span>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// El reloj
// ---------------------------------------------------------------------------

/** Se suscribe al minuto. Ver `useNow()`. */
function subscribeToMinute(onChange: () => void): () => void {
  const timer = setInterval(onChange, 60_000);
  return () => clearInterval(timer);
}

/** Minuto actual desde la época. Estable dentro del mismo minuto. */
function currentMinute(): number {
  return Math.floor(Date.now() / 60_000);
}

/**
 * "Ahora", redondeado al minuto, y `null` en el servidor.
 *
 * El reloj es un sistema externo, no estado de React, y por eso va con
 * `useSyncExternalStore` y no con un `useEffect` que llame a `setState`: la
 * versión con efecto produce un render en cascada en cada montaje y React lo
 * marca como tal.
 *
 * El `null` del servidor es deliberado: renderizar la línea de "ahora" en el
 * servidor la dibujaría a la hora del proceso —que puede estar en otra zona— y
 * la haría saltar al hidratar. Sin línea hasta que el navegador diga la hora.
 */
function useNow(): Date | null {
  const minute = useSyncExternalStore(subscribeToMinute, currentMinute, () => null);
  return minute === null ? null : new Date(minute * 60_000);
}

// ---------------------------------------------------------------------------
// Utilidades
// ---------------------------------------------------------------------------

function lengthMinutes(appointment: Appointment): number {
  const from = toMinutes(appointment.start);
  const till = toMinutes(appointment.end);
  const sameDay = appointment.start.slice(0, 10) === appointment.end.slice(0, 10);
  // Una cita que cruza la medianoche conserva su duración sumando el día. No es
  // el caso de este estudio, pero mover una y que se acorte a −600 minutos sí
  // sería un dato destruido.
  return sameDay ? till - from : till + 24 * 60 - from;
}

function toMinutes(wall: string): number {
  return Number(wall.slice(11, 13)) * 60 + Number(wall.slice(14, 16));
}

function atMinute(date: EaLocalDate, minute: number): EaLocalDateTime {
  return `${date} ${hhmm(minute)}:00` as EaLocalDateTime;
}

function hhmm(minute: number): string {
  const clamped = Math.max(0, Math.min(24 * 60 - 1, Math.round(minute)));
  return `${String(Math.floor(clamped / 60)).padStart(2, "0")}:${String(clamped % 60).padStart(2, "0")}`;
}

/** Identidad de un borrador: la cita, o el hueco desde el que se abrió. */
function formKey(draft: AppointmentDraft): string {
  return draft.id !== undefined
    ? `cita-${draft.id}`
    : `nueva-${draft.providerId}-${draft.date}-${draft.startTime}`;
}

function draftFrom(
  appointment: Appointment,
  meta: AgendaData["meta"],
  planned: AgendaData["planned"] | undefined,
): AppointmentDraft {
  return {
    id: appointment.id,
    providerId: appointment.providerId ?? 0,
    serviceId: appointment.serviceId,
    customerId: appointment.customerId,
    customerName: meta[appointment.id]?.customer ?? null,
    date: appointment.start.slice(0, 10),
    startTime: appointment.start.slice(11, 16),
    endTime: appointment.end.slice(11, 16),
    notes: appointment.notes ?? "",
    status: appointment.status,
    allowOutsideHours: false,
    sendWhatsappConfirmation: false,
    extraServiceIds: planned?.[appointment.id] ?? [],
  };
}

/** Un horario especial con horas: se nombra como horario, no como bloqueo. */
function isSpecialHours(block: BlockRef): boolean {
  return (
    block.resource === "working_plan_exceptions" &&
    block.item.startTime !== null &&
    block.item.endTime !== null
  );
}
