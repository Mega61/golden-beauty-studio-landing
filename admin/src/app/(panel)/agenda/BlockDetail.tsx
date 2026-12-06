"use client";

import styles from "@/components/calendar/calendar.module.css";
import { Button } from "@/components/ui/Button";
import { formatDateLong, formatTime, formatTimeRange } from "@/components/ui/format";
import { blockProviderId, type BlockRef } from "./block-resource";

/**
 * El detalle de un bloqueo: qué es, a quién tapa, cuándo y por qué, con
 * Editar y Eliminar.
 *
 * Existe porque, sin él, un bloqueo puesto desde el panel solo se podía quitar
 * desde el backend de Easy!Appointments, que en el celular no se puede usar.
 */
export function BlockDetail({
  block,
  providerNames,
  canManage,
  saving,
  onEdit,
  onRemove,
}: {
  block: BlockRef;
  providerNames: ReadonlyMap<number, string>;
  /** Falso en solo lectura, o para una técnica frente al bloqueo de otra. */
  canManage: boolean;
  saving: boolean;
  onEdit: () => void;
  onRemove: () => void;
}) {
  const summary = describeBlock(block, providerNames);

  return (
    <div className={styles.detail}>
      <div className={styles.detailRows}>
        <span className={styles.detailKey}>Qué es</span>
        <span className={styles.detailValue}>{summary.title}</span>

        <span className={styles.detailKey}>A quién</span>
        <span className={styles.detailValue}>{summary.who}</span>

        <span className={styles.detailKey}>Cuándo</span>
        <span className={styles.detailValue}>{summary.when}</span>

        {summary.reason ? (
          <>
            <span className={styles.detailKey}>Motivo</span>
            <span className={styles.detailValue}>{summary.reason}</span>
          </>
        ) : null}
      </div>

      {canManage ? (
        <div className={styles.formRow}>
          <Button variant="primary" onClick={onEdit} disabled={saving} block>
            Editar
          </Button>
          <Button variant="danger" onClick={onRemove} loading={saving} block>
            Eliminar
          </Button>
        </div>
      ) : null}
    </div>
  );
}

export type BlockSummary = {
  title: string;
  who: string;
  when: string;
  /** Solo la hora, para la fila de la lista, donde el día ya está arriba. */
  time: string;
  reason: string | null;
};

/** Cómo se dice un bloqueo en pantalla. Lo comparten el detalle y la lista. */
export function describeBlock(
  block: BlockRef,
  providerNames: ReadonlyMap<number, string>,
): BlockSummary {
  const providerId = blockProviderId(block);
  const who =
    providerId === null
      ? "Todo el estudio"
      : (providerNames.get(providerId) ?? "Una profesional que ya no está en la lista");

  if (block.resource === "working_plan_exceptions") {
    const { item } = block;
    const off = item.startTime === null || item.endTime === null;
    const from = item.startDate ?? item.endDate ?? "";
    const till = item.endDate ?? from;
    const days =
      from === till
        ? formatDateLong(`${from} 00:00:00`)
        : `${formatDateLong(`${from} 00:00:00`)} al ${formatDateLong(`${till} 00:00:00`)}`;
    const time = off
      ? "Día libre"
      : `Trabaja ${formatTimeRange(`${from} ${item.startTime}`, `${from} ${item.endTime}`)}`;
    return {
      title: off ? "Día libre" : "Horario especial",
      who,
      when: `${days} · ${time}`,
      time,
      reason: null,
    };
  }

  const { item } = block;
  const allDay = item.start.slice(11, 16) === "00:00" && item.end.slice(11) === "23:59:59";
  const sameDay = item.start.slice(0, 10) === item.end.slice(0, 10);
  const time = allDay ? "Todo el día" : formatTimeRange(item.start, item.end);

  let when: string;
  if (sameDay) {
    when = `${formatDateLong(item.start)} · ${time}`;
  } else if (allDay) {
    when = `${formatDateLong(item.start)} al ${formatDateLong(item.end)} · Todo el día`;
  } else {
    when = `${formatDateLong(item.start)}, ${formatTime(item.start)} al ${formatDateLong(item.end)}, ${formatTime(item.end)}`;
  }

  if (block.resource === "blocked_periods") {
    const name = block.item.name;
    return {
      title: "Estudio cerrado",
      who,
      when,
      time,
      reason: name && name !== "Cerrado" ? name : null,
    };
  }

  return { title: "No disponible", who, when, time, reason: block.item.notes };
}
