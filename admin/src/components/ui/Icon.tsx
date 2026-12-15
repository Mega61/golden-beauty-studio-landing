import type { SVGProps } from "react";

/**
 * El set de iconos del panel.
 *
 * Dibujados, no tomados de una fuente de emoji ni de una librería: un emoji
 * cambia de forma en cada sistema operativo y no hereda el peso del trazo.
 * Todos comparten la misma retícula de 24, el mismo `stroke-width` de 1.6 y
 * remates redondos, así que a 20 px se leen como un solo alfabeto.
 *
 * Cada icono es `aria-hidden` por defecto: el nombre del destino viaja en el
 * texto de al lado o en el `aria-label` del control. Un icono no es una
 * etiqueta.
 */

export type IconName =
  | "hoy"
  | "agenda"
  | "caja"
  | "clientas"
  | "mas"
  | "cita"
  | "servicios"
  | "equipo"
  | "comisiones"
  | "reportes"
  | "regalo"
  | "diagnostico"
  | "externo"
  | "mas-signo"
  | "buscar"
  | "cerrar"
  | "chevron-izq"
  | "chevron-der"
  | "chevron-abajo"
  | "check"
  | "alerta"
  | "info"
  | "deshacer"
  | "actualizar"
  | "candado"
  | "reloj"
  | "mensaje"
  | "whatsapp"
  | "llamar"
  | "ajustes"
  | "salir"
  | "qr";

const PATHS: Record<IconName, React.ReactNode> = {
  // Hoy: el sol sobre el mesón. La pantalla que abre la recepción.
  hoy: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
    </>
  ),
  agenda: (
    <>
      <rect x="3" y="5" width="18" height="16" rx="2" />
      <path d="M3 10h18M8 3v4M16 3v4" />
    </>
  ),
  caja: (
    <>
      <rect x="3" y="6" width="18" height="13" rx="2" />
      <path d="M3 10h18M16 15h2" />
    </>
  ),
  clientas: (
    <>
      <circle cx="9" cy="8" r="3.2" />
      <path d="M3.5 20a5.5 5.5 0 0 1 11 0" />
      <path d="M16 5.6a3.2 3.2 0 0 1 0 6.3M17.5 14.6A5.5 5.5 0 0 1 20.5 20" />
    </>
  ),
  mas: (
    <>
      <circle cx="5" cy="12" r="1.4" />
      <circle cx="12" cy="12" r="1.4" />
      <circle cx="19" cy="12" r="1.4" />
    </>
  ),
  cita: (
    <>
      <rect x="4" y="4" width="16" height="16" rx="2" />
      <path d="M8 9h8M8 13h5" />
    </>
  ),
  servicios: (
    <>
      <path d="M12 3.5 13.7 9l5.3 1.7-5.3 1.7L12 18l-1.7-5.6L5 10.7 10.3 9z" />
      <path d="M18.5 16.5l.7 2 2 .7-2 .7-.7 2-.7-2-2-.7 2-.7z" />
    </>
  ),
  equipo: (
    <>
      <circle cx="10" cy="8" r="3.4" />
      <path d="M3.8 20a6.2 6.2 0 0 1 12.4 0" />
      <path d="M16.5 11.5l1.6 1.6 3.2-3.2" />
    </>
  ),
  comisiones: (
    <>
      <circle cx="7.5" cy="7.5" r="2.6" />
      <circle cx="16.5" cy="16.5" r="2.6" />
      <path d="M19 5 5 19" />
    </>
  ),
  reportes: (
    <>
      <path d="M4 20h16" />
      <path d="M7 20v-6M12 20V6M17 20v-9" />
    </>
  ),
  // Fidelidad: el premio que espera al final de la tarjeta de sellos.
  regalo: (
    <>
      <rect x="4" y="9" width="16" height="11" rx="1" />
      <path d="M3 9h18M12 9v11" />
      <path d="M12 9c-1.5-3-5-4-5.5-2S9 9 12 9c3 0 6-.5 5.5-2S13.5 6 12 9" />
    </>
  ),
  diagnostico: (    <>
      <path d="M3 12h4l2.5-6 4 12 2.5-6h5" />
    </>
  ),
  externo: (
    <>
      <path d="M14 4h6v6" />
      <path d="M20 4 11 13" />
      <path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />
    </>
  ),
  "mas-signo": <path d="M12 5v14M5 12h14" />,
  // QR: tres esquinas y un punto. El regalo de Adviento se escanea.
  qr: (
    <>
      <rect x="3" y="3" width="7" height="7" rx="1" />
      <rect x="14" y="3" width="7" height="7" rx="1" />
      <rect x="3" y="14" width="7" height="7" rx="1" />
      <path d="M14 14h3v3M21 14v.01M14 21h7v-4M17 21v.01" />
    </>
  ),
  buscar: (
    <>
      <circle cx="11" cy="11" r="6.2" />
      <path d="m15.6 15.6 4 4" />
    </>
  ),
  cerrar: <path d="m6 6 12 12M18 6 6 18" />,
  "chevron-izq": <path d="m14.5 5-7 7 7 7" />,
  "chevron-der": <path d="m9.5 5 7 7-7 7" />,
  "chevron-abajo": <path d="m5 9.5 7 7 7-7" />,
  check: <path d="m5 12.5 4.5 4.5L19 7" />,
  alerta: (
    <>
      <path d="M12 3.8 21 19.5H3z" />
      <path d="M12 10v4.2M12 17.2h.01" />
    </>
  ),
  info: (
    <>
      <circle cx="12" cy="12" r="8.6" />
      <path d="M12 11.2v5M12 7.9h.01" />
    </>
  ),
  deshacer: (
    <>
      <path d="M4 9h9.5a5.5 5.5 0 0 1 0 11H8" />
      <path d="M7.5 5 3.5 9l4 4" />
    </>
  ),
  actualizar: (
    <>
      <path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3" />
      <path d="M19.8 4.2v3.6h-3.6" />
    </>
  ),
  candado: (
    <>
      <rect x="4.5" y="10.5" width="15" height="9.5" rx="2" />
      <path d="M8 10.5V7.8a4 4 0 0 1 8 0v2.7" />
    </>
  ),
  reloj: (
    <>
      <circle cx="12" cy="12" r="8.6" />
      <path d="M12 7.2V12l3.2 2" />
    </>
  ),
  // Mensaje: el globo de conversación. Recordatorios por WhatsApp.
  mensaje: (
    <>
      <path d="M4 5.5h16a1 1 0 0 1 1 1v9.5a1 1 0 0 1-1 1H9.5L5 20.5V17H4a1 1 0 0 1-1-1V6.5a1 1 0 0 1 1-1Z" />
      <path d="M7.5 10h9M7.5 13h6" />
    </>
  ),
  // WhatsApp: el globo redondo con la cola abajo a la izquierda y el auricular
  // adentro. No es el logo de relleno —sería el único icono macizo del set—,
  // sino el mismo trazo de 1.6 que el resto: se reconoce por la silueta.
  whatsapp: (
    <>
      <path d="M4.6 16.3A8.5 8.5 0 1 1 7.8 19.4L3.5 20.5Z" />
      <path d="M9.2 8.2c-.5 3.4 3.2 7.1 6.6 6.6l.8-1.6-2.1-1-.9.8a5 5 0 0 1-2.4-2.4l.8-.9-1-2.1Z" />
    </>
  ),
  // Llamar: el auricular solo. Acompaña a WhatsApp donde ya había un `tel:`.
  llamar: (
    <path d="M5 4h3l1.5 4-2 1.2a11 11 0 0 0 5.3 5.3l1.2-2 4 1.5v3a2 2 0 0 1-2 2A14 14 0 0 1 3 6a2 2 0 0 1 2-2Z" />
  ),
  // Ajustes: dos perillas sobre sus rieles. Una tuerca dentada a 20 px se
  // vuelve una mancha; esto sigue leyéndose a ese tamaño.
  ajustes: (
    <>
      <path d="M4 8h9M17 8h3M4 16h3M11 16h9" />
      <circle cx="15" cy="8" r="2" />
      <circle cx="9" cy="16" r="2" />
    </>
  ),
  // Cerrar sesión: una puerta y la flecha que sale por ella.
  salir: (
    <>
      <path d="M14 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4" />
      <path d="m9 16-4-4 4-4M5 12h10" />
    </>
  ),
};

export type IconProps = Omit<SVGProps<SVGSVGElement>, "name"> & {
  name: IconName;
  /** Lado del cuadro, en px. 20 en navegación y botones, 16 en línea de texto. */
  size?: number;
  /**
   * Solo si el icono es el único contenido de un control **y** ese control no
   * trae `aria-label`. Lo normal es dejarlo vacío: el icono es decorativo y el
   * nombre lo pone el texto de al lado.
   */
  title?: string;
};

export function Icon({ name, size = 20, title, ...rest }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      focusable="false"
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      {PATHS[name]}
    </svg>
  );
}
