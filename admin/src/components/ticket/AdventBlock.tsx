"use client";

/**
 * **Regalo de Adviento** en la hoja de la cuenta: el QR que la clienta muestra
 * en caja (o su código escrito, `GB-XXXX`).
 *
 * Se escanea con la cámara del celular o la tableta, se revisa en Stampee y
 * queda como su propio renglón, igual que la tarjeta regalo. El descuento lo
 * calcula `resolveDiscount()` con la regla de la puerta y compite con la promo
 * (gana el mayor). La hoja no marca nada: el regalo queda usado al guardar.
 *
 * El escáner también entiende el QR de una tarjeta regalo (`TR-…`): se lo pasa
 * a la tarjeta regalo, para que en caja haya un solo botón de escanear.
 */

import { useEffect, useRef, useState } from "react";

import { Button, Field, Icon, TextInput, formatCOP } from "@/components/ui";
import { normalizeGiftCode } from "@/lib/gift-cards";
import { normalizeAdventCode } from "@/lib/stampee/advent-coupons";
import type { AppliedAdvent } from "./draft";
import type { AdventLookupResult } from "./types";

const small = { margin: 0, fontSize: "var(--text-2xs)", color: "var(--color-ink-soft)" } as const;

export function AdventBlock({
  code,
  pendiente,
  result,
  applied,
  note,
  disabled,
  onApply,
  onLookup,
  onRemove,
  onGiftCardCode,
}: {
  code: string | null;
  pendiente: boolean;
  result: AdventLookupResult | null;
  applied: AppliedAdvent | null;
  note: string | null;
  disabled: boolean;
  onApply: (code: string, result: AdventLookupResult) => void;
  onLookup: (code: string) => Promise<AdventLookupResult>;
  onRemove: () => void;
  /** Se escaneó una tarjeta regalo. Sin esto, el escáner la rechaza. */
  onGiftCardCode?: (code: string) => void;
}) {
  const [abierto, setAbierto] = useState(false);
  const [escaneando, setEscaneando] = useState(false);
  const [texto, setTexto] = useState("");
  const [buscando, setBuscando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorCamara, setErrorCamara] = useState<string | null>(null);
  const [verTerminos, setVerTerminos] = useState(false);

  async function revisar(raw: string): Promise<void> {
    const gift = normalizeGiftCode(raw);
    if (gift !== null && onGiftCardCode) {
      cerrar();
      onGiftCardCode(gift);
      return;
    }
    const normalized = normalizeAdventCode(raw);
    if (normalized === null) {
      setError("Ese código no es de un regalo de Adviento. Es GB- y cuatro letras o números.");
      return;
    }
    setBuscando(true);
    setError(null);
    const found = await onLookup(normalized).catch(
      (): AdventLookupResult => ({ ok: false, message: "No se pudo revisar el regalo. Intenta de nuevo." }),
    );
    setBuscando(false);
    if (!found.ok) {
      setTexto(normalized);
      setError(found.message);
      return;
    }
    cerrar();
    onApply(normalized, found);
  }

  function cerrar(): void {
    setAbierto(false);
    setEscaneando(false);
    setTexto("");
    setError(null);
    setErrorCamara(null);
  }

  if (code !== null) {
    const quote = result?.ok === true ? result.quote : null;
    const fallo = result?.ok === false;
    return (
      <div style={{ display: "grid", gap: "0.375rem" }}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: "0.75rem",
            padding: "0.5rem 0.75rem",
            borderRadius: "var(--radius-md)",
            border: `1px solid ${fallo ? "var(--color-warn-line)" : "var(--color-gold-dark)"}`,
            background: fallo ? "var(--color-warn-tint)" : "var(--color-gold-pale)",
          }}
        >
          <Icon name="regalo" size={18} style={{ flex: "none" }} />
          <span style={{ flex: 1, minWidth: 0 }}>
            <span style={{ fontWeight: 600 }}>
              Adviento{quote ? ` día ${quote.dayLabel}` : ""} · {code}
            </span>
            {quote ? (
              <span style={{ display: "block", fontSize: "var(--text-2xs)", color: "var(--color-ink-soft)" }}>
                {quote.title} · de {quote.customerName}
              </span>
            ) : null}
          </span>
          {applied !== null ? (
            <span className="ui-num" style={{ fontWeight: 600 }}>
              −{formatCOP(applied.discount)}
            </span>
          ) : null}
          <button type="button" className="ui-btn ui-btn--ghost" disabled={disabled} onClick={onRemove}>
            Quitar
          </button>
        </div>
        {pendiente ? (
          <p style={small}>Revisando el regalo en Stampee…</p>
        ) : fallo ? (
          <p role="alert" style={{ ...small, color: "var(--color-warn-ink)" }}>
            {result.message}
          </p>
        ) : note !== null ? (
          <p style={applied === null ? { ...small, color: "var(--color-warn-ink)" } : small}>{note}</p>
        ) : (
          <p style={small}>Va como descuento y no se suma a otra promo (queda la mayor). Se marca usado al guardar.</p>
        )}
        {quote && quote.terms.length > 0 ? (
          <div>
            <button
              type="button"
              className="ui-btn ui-btn--ghost"
              style={{ padding: 0, minHeight: 0, fontSize: "var(--text-2xs)" }}
              onClick={() => setVerTerminos((v) => !v)}
              aria-expanded={verTerminos}
            >
              {verTerminos ? "Ocultar condiciones" : "Ver condiciones"}
            </button>
            {verTerminos ? (
              <ul style={{ ...small, margin: "0.25rem 0 0", paddingLeft: "1.1rem" }}>
                {quote.terms.map((t) => (
                  <li key={t}>{t}</li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
      </div>
    );
  }

  if (!abierto) {
    return (
      <button
        type="button"
        className="ui-btn ui-btn--ghost"
        disabled={disabled}
        onClick={() => {
          setAbierto(true);
          setEscaneando(true);
        }}
        style={{ justifySelf: "start" }}
      >
        <Icon name="qr" size={16} /> Escanear regalo
      </button>
    );
  }

  return (
    <div
      style={{
        display: "grid",
        gap: "0.5rem",
        padding: "0.75rem",
        borderRadius: "var(--radius-md)",
        border: "1px dashed var(--hair-strong)",
        background: "var(--color-paper)",
      }}
    >
      {escaneando ? (
        <QrCamera
          paused={buscando}
          onCode={(value) => void revisar(value)}
          onUnavailable={(message) => {
            setEscaneando(false);
            setErrorCamara(message);
          }}
        />
      ) : errorCamara !== null ? (
        <p style={small}>{errorCamara}</p>
      ) : null}
      <Field
        label="O escribe el código"
        hint="Está debajo del QR, en el regalo que la clienta abre en su tarjeta: GB-XXXX."
        error={error ?? undefined}
      >
        {({ id, describedBy, invalid }) => (
          <TextInput
            id={id}
            describedBy={describedBy}
            invalid={invalid}
            value={texto}
            disabled={disabled || buscando}
            autoCapitalize="characters"
            autoComplete="off"
            spellCheck={false}
            placeholder="GB-XXXX"
            onChange={(e) => setTexto(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void revisar(texto);
              }
            }}
          />
        )}
      </Field>
      <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
        <Button
          variant="secondary"
          loading={buscando}
          loadingLabel="Revisando"
          disabled={disabled || texto.trim() === ""}
          onClick={() => void revisar(texto)}
        >
          Aplicar regalo
        </Button>
        {!escaneando ? (
          <button
            type="button"
            className="ui-btn ui-btn--ghost"
            disabled={buscando}
            onClick={() => {
              setErrorCamara(null);
              setEscaneando(true);
            }}
          >
            <Icon name="qr" size={16} /> Usar la cámara
          </button>
        ) : null}
        <button type="button" className="ui-btn ui-btn--ghost" disabled={buscando} onClick={cerrar}>
          Cancelar
        </button>
      </div>
    </div>
  );
}

/**
 * La cámara de atrás, leyendo QR. `qr-scanner` se carga al abrirla (no pesa en
 * la hoja) y se apaga al desmontar: una cámara prendida de fondo gasta batería
 * y deja el punto verde del celular encendido.
 */
function QrCamera({
  paused,
  onCode,
  onUnavailable,
}: {
  paused: boolean;
  onCode: (value: string) => void;
  onUnavailable: (message: string) => void;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const onCodeRef = useRef(onCode);
  const onUnavailableRef = useRef(onUnavailable);
  const pausedRef = useRef(paused);
  const lastRef = useRef<{ value: string; at: number } | null>(null);

  useEffect(() => {
    onCodeRef.current = onCode;
    onUnavailableRef.current = onUnavailable;
    pausedRef.current = paused;
  });

  useEffect(() => {
    const video = videoRef.current;
    if (video === null) return;
    let scanner: { start(): Promise<void>; destroy(): void } | null = null;
    let vivo = true;

    void (async () => {
      try {
        const { default: QrScanner } = await import("qr-scanner");
        if (!vivo) return;
        scanner = new QrScanner(
          video,
          (result) => {
            if (pausedRef.current) return;
            const value = result.data.trim();
            const now = Date.now();
            // El mismo QR se lee varias veces por segundo: una sola vez cada 3 s.
            if (lastRef.current && lastRef.current.value === value && now - lastRef.current.at < 3000) return;
            lastRef.current = { value, at: now };
            onCodeRef.current(value);
          },
          { preferredCamera: "environment", highlightScanRegion: true, highlightCodeOutline: true, maxScansPerSecond: 8 },
        );
        await scanner.start();
      } catch (error) {
        console.warn("[adviento] cámara no disponible", error);
        if (vivo) {
          onUnavailableRef.current(
            "No se pudo abrir la cámara. Revisa el permiso de cámara del navegador, o escribe el código.",
          );
        }
      }
    })();

    return () => {
      vivo = false;
      scanner?.destroy();
    };
  }, []);

  return (
    <div style={{ display: "grid", gap: "0.375rem" }}>
      <div
        style={{
          position: "relative",
          width: "100%",
          maxWidth: 360,
          aspectRatio: "1 / 1",
          justifySelf: "center",
          borderRadius: "var(--radius-md)",
          overflow: "hidden",
          background: "#000",
        }}
      >
        <video ref={videoRef} muted playsInline style={{ width: "100%", height: "100%", objectFit: "cover" }} />
      </div>
      <p style={{ ...small, textAlign: "center" }}>
        {paused ? "Revisando…" : "Apunta la cámara al QR del regalo en el celular de la clienta."}
      </p>
    </div>
  );
}
