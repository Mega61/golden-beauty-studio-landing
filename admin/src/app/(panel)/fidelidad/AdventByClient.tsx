import Link from "next/link";

import { Icon } from "@/components/ui";
import {
  groupAdventByClient,
  type StudioAdventReward,
} from "@/lib/stampee/advent";

import { AdventGiftList } from "./AdventGiftList";
import styles from "./fidelidad.module.css";

/**
 * Los regalos de Adviento en Fidelidad, una fila por clienta: su nombre y
 * cuántos tiene. Al tocarla se abre la lista de sus regalos, con "Marcar
 * usado" en cada cupón. Pedido de la dueña (2026-12-15): con decenas de
 * cupones, la lista suelta repetía a la misma clienta una y otra vez.
 */
export function AdventByClient({
  rewards,
  today,
  canRedeem,
  fichaHrefs,
  countLabel,
}: {
  rewards: readonly StudioAdventReward[];
  /** `YYYY-MM-DD` de Bogotá. */
  today: string;
  canRedeem: boolean;
  fichaHrefs: ReadonlyMap<string, string | null>;
  /** "por usar" / "usados": lo que se cuenta al lado del nombre. */
  countLabel: (n: number) => string;
}) {
  return (
    <ul className={styles.list}>
      {groupAdventByClient(rewards).map((group) => {
        const href = fichaHrefs.get(group.customerId) ?? null;
        return (
          <li key={group.customerId} className={styles.advClient}>
            <details>
              <summary className={styles.advClientHead}>
                <span className={styles.name}>{group.customerName}</span>
                <span className={styles.advCount}>
                  {countLabel(group.rewards.length)}
                </span>
                <Icon
                  name="chevron-abajo"
                  size={18}
                  className={styles.advChevron}
                />
              </summary>
              <div className={styles.advClientBody}>
                {href ? (
                  <Link href={href} className={styles.advFicha}>
                    Ver la ficha de {group.customerName}
                  </Link>
                ) : null}
                <AdventGiftList
                  rewards={group.rewards}
                  today={today}
                  canRedeem={canRedeem}
                />
              </div>
            </details>
          </li>
        );
      })}
    </ul>
  );
}
