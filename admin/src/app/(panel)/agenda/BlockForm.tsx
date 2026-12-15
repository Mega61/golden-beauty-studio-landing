"use client";

import { useMemo, useState } from "react";

import styles from "@/components/calendar/calendar.module.css";
import type { ProviderOption } from "@/components/calendar/types";
import { Button } from "@/components/ui/Button";
import { Checkbox, Field, FormErrorSummary, TextInput } from "@/components/ui/Field";
import { DateField, TimeField } from "@/components/ui/Pickers";
import type { EaLocalDate } from "@/lib/ea/datetime";
import {
  describePlan,
  modeOf,
  planBlock,
  type BlockForm as BlockFormValues,
  type BlockFormMode,
} from "./block-resource";

/**
 * "Bloquear": **un botón y un formulario** para los tres recursos de EA.
 *
 * EA obliga a saber si lo que se quiere es un `blocked_period`, una
 * `unavailability` o una `working_plan_exception`. Este formulario no pregunta
 * eso: pregunta **quién** y **cuándo**, y `planBlock()` elige. Es una de las
 * pocas partes donde el panel es estrictamente mejor que EA.
 *
 * Lo que no se hace es esconder la consecuencia: debajo del botón hay una línea
 * que dice en voz alta qué se va a escribir ("Se van a registrar 2 ausencias de
 * la profesional"). Esconder el nombre técnico no puede significar que la
 * usuaria no sepa qué firmó.
 *
 * ## Bloquear o abrir
 *
 * El mismo botón sirve para lo contrario: **abrir un horario especial** un día
 * (un domingo de diciembre, un día que se atiende hasta las 9 p. m.). Por
 * debajo es la misma `working_plan_exception` de "ese día trabaja en otro
 * horario", pero escondida detrás de "Solo algunas profesionales" nadie la
 * encontraba. En modo `habilitar` el formulario pregunta solo quién atiende,
 * qué día y de qué hora a qué hora.
 */


export type BlockFormProps = {
  providers: readonly ProviderOption[];
  /** Prellenado desde la grilla: el día que se estaba mirando. */
  date: EaLocalDate;
  /** Prellenado cuando se abrió desde la columna de alguien. */
  providerId?: number | null;
  /** Una técnica solo puede bloquearse a sí misma. */
  lockedProviderId?: number | null;
  /** Con valores, el formulario **edita** ese bloqueo en vez de crear uno. */
  initial?: BlockFormValues | null;
  saving: boolean;
  error: string | null;
  onSubmit: (values: BlockFormValues) => void;
  onCancel: () => void;
};

export function BlockForm({
  providers,
  date,
  providerId = null,
  lockedProviderId = null,
  initial = null,
  saving,
  error,
  onSubmit,
  onCancel,
}: BlockFormProps) {
  const preset = lockedProviderId ?? providerId;
  const [values, setValues] = useState<BlockFormValues>(() => initial ?? {
    scope: preset !== null ? "profesional" : "estudio",
    providerIds: preset !== null ? [preset] : [],
    kind: "ausencia",
    startDate: date,
    endDate: date,
    allDay: false,
    startTime: "09:00",
    endTime: "13:00",
    reason: "",
  });
  const editing = initial !== null;
  const [submitted, setSubmitted] = useState(false);
  const [mode, setMode] = useState<BlockFormMode>(() => modeOf(initial));
  const opening = mode === "habilitar";

  const changeMode = (next: BlockFormMode) => {
    setMode(next);
    setSubmitted(false);
    setValues((current) =>
      next === "habilitar"
        ? {
            ...current,
            scope: "profesional",
            kind: "horario",
            allDay: false,
            // Las horas del bloqueo por defecto (9 a 1) no son una jornada.
            endTime:
              current.startTime === "09:00" && current.endTime === "13:00" ? "18:00" : current.endTime,
            // Abrir un día casi siempre es para todo el estudio: sin nadie
            // preelegido, quedan todas marcadas.
            providerIds:
              current.providerIds.length > 0 ? current.providerIds : providers.map((p) => p.id),
          }
        : {
            ...current,
            scope: preset !== null ? "profesional" : "estudio",
            kind: "ausencia",
            providerIds: preset !== null ? [preset] : [],
          },
    );
  };

  const toggleProvider = (id: number, on: boolean) =>
    setValues((current) => ({
      ...current,
      providerIds: on
        ? [...current.providerIds.filter((p) => p !== id), id]
        : current.providerIds.filter((p) => p !== id),
    }));

  const allPicked = providers.length > 0 && providers.every((p) => values.providerIds.includes(p.id));

  const set = <K extends keyof BlockFormValues>(key: K, value: BlockFormValues[K]) =>
    setValues((current) => ({ ...current, [key]: value }));

  const planned = useMemo(() => planBlock(values), [values]);
  const errors = planned.ok ? [] : planned.errors;

  return (
    <form
      className={styles.form}
      onSubmit={(event) => {
        event.preventDefault();
        setSubmitted(true);
        if (planned.ok) onSubmit(values);
      }}
    >
      {error ? (
        <div className={`${styles.conflictItem} ${styles.conflictHard}`}>
          <p className={styles.conflictHead}>{error}</p>
        </div>
      ) : null}

      {submitted && errors.length > 0 ? (
        <FormErrorSummary
          errors={errors.map((e) => ({ id: `campo-${e.field}`, message: e.message }))}
        />
      ) : null}

      {/* Editar no cambia de modo: un bloqueo no se vuelve un horario. */}
      {!editing ? (
        <fieldset style={{ border: 0, margin: 0, padding: 0 }}>
          <legend className="ui-label" style={{ marginBottom: "0.375rem" }}>
            ¿Qué quieres hacer?
          </legend>
          <div className={styles.choices}>
            <label className={styles.choice}>
              <input
                type="radio"
                name="modo"
                checked={!opening}
                onChange={() => changeMode("bloquear")}
              />
              <span className={styles.choiceText}>
                <span className={styles.choiceTitle}>Bloquear</span>
                <span className={styles.choiceHint}>
                  Cerrar el estudio o tapar un rato en que alguien no está.
                </span>
              </span>
            </label>
            <label className={styles.choice}>
              <input
                type="radio"
                name="modo"
                checked={opening}
                onChange={() => changeMode("habilitar")}
              />
              <span className={styles.choiceText}>
                <span className={styles.choiceTitle}>Abrir un horario especial</span>
                <span className={styles.choiceHint}>
                  Atender un día que normalmente no se abre, o más temprano o más tarde.
                </span>
              </span>
            </label>
          </div>
        </fieldset>
      ) : null}

      {/* La primera pregunta es la que decide el recurso, y por eso es la que
          tiene el tamaño. */}
      {!opening ? (
      <fieldset style={{ border: 0, margin: 0, padding: 0 }}>
        <legend className="ui-label" style={{ marginBottom: "0.375rem" }}>
          ¿A quién le aplica?
        </legend>
        <div className={styles.choices}>
          {lockedProviderId === null ? (
            <label className={styles.choice}>
              <input
                type="radio"
                name="alcance"
                checked={values.scope === "estudio"}
                onChange={() => setValues((c) => ({ ...c, scope: "estudio" }))}
              />
              <span className={styles.choiceText}>
                <span className={styles.choiceTitle}>Todo el estudio</span>
                <span className={styles.choiceHint}>
                  Un festivo, vacaciones, una obra. Tapa a todas las profesionales.
                </span>
              </span>
            </label>
          ) : null}

          <label className={styles.choice}>
            <input
              type="radio"
              name="alcance"
              checked={values.scope === "profesional"}
              onChange={() => setValues((c) => ({ ...c, scope: "profesional" }))}
            />
            <span className={styles.choiceText}>
              <span className={styles.choiceTitle}>
                {lockedProviderId === null ? "Solo algunas profesionales" : "Solo yo"}
              </span>
              <span className={styles.choiceHint}>
                {lockedProviderId === null
                  ? "Una o varias. No están un rato, o ese día trabajan en otro horario."
                  : "No estás un rato, o ese día trabajas en otro horario."}
              </span>
            </span>
          </label>
        </div>
      </fieldset>
      ) : null}

      {values.scope === "profesional" ? (
        <>
          {lockedProviderId === null ? (
            <Anchored field="providerIds">
              <fieldset
                style={{ border: 0, margin: 0, padding: 0 }}
                aria-describedby={
                  submitted && errorFor(errors, "providerIds", submitted) ? "error-profesionales" : undefined
                }
              >
                <legend className="ui-label" style={{ marginBottom: "0.375rem" }}>
                  {opening ? "¿Quiénes atienden?" : "¿Quiénes?"}
                </legend>
                <div className={styles.choices}>
                  {/* "Todas" marca a cada una, no cierra el estudio: sigue
                      siendo una ausencia por profesional, que se puede quitar
                      de a una el día que alguien sí venga. */}
                  {providers.length > 1 ? (
                    <label className={styles.choice}>
                      <input
                        type="checkbox"
                        checked={allPicked}
                        onChange={(e) =>
                          set("providerIds", e.target.checked ? providers.map((p) => p.id) : [])
                        }
                      />
                      <span className={styles.choiceText}>
                        <span className={styles.choiceTitle}>Todas</span>
                      </span>
                    </label>
                  ) : null}
                  {providers.map((provider) => (
                    <label key={provider.id} className={styles.choice}>
                      <input
                        type="checkbox"
                        checked={values.providerIds.includes(provider.id)}
                        onChange={(e) => toggleProvider(provider.id, e.target.checked)}
                      />
                      <span className={styles.choiceText}>
                        <span className={styles.choiceTitle}>{provider.name}</span>
                      </span>
                    </label>
                  ))}
                </div>
                {submitted && errorFor(errors, "providerIds", submitted) ? (
                  <p id="error-profesionales" className="ui-error" role="alert">
                    {errorFor(errors, "providerIds", submitted)}
                  </p>
                ) : null}
              </fieldset>
            </Anchored>
          ) : null}

          {!opening ? (
          <fieldset style={{ border: 0, margin: 0, padding: 0 }}>
            <legend className="ui-label" style={{ marginBottom: "0.375rem" }}>
              ¿Qué pasa?
            </legend>
            <div className={styles.choices}>
              <label className={styles.choice}>
                <input
                  type="radio"
                  name="tipo"
                  checked={values.kind === "ausencia"}
                  onChange={() => set("kind", "ausencia")}
                />
                <span className={styles.choiceText}>
                  <span className={styles.choiceTitle}>No está en ese rato</span>
                  <span className={styles.choiceHint}>
                    Su jornada sigue siendo la de siempre; ese tramo queda ocupado.
                  </span>
                </span>
              </label>
              <label className={styles.choice}>
                <input
                  type="radio"
                  name="tipo"
                  checked={values.kind === "horario"}
                  onChange={() => set("kind", "horario")}
                />
                <span className={styles.choiceText}>
                  <span className={styles.choiceTitle}>Ese día trabaja en otro horario</span>
                  <span className={styles.choiceHint}>
                    Entra o sale a otra hora. Con «todo el día» marcado, es día libre.
                  </span>
                </span>
              </label>
            </div>
          </fieldset>
          ) : null}
        </>
      ) : null}

      <div className={`${styles.formRow} ${styles.formRow2}`}>
        <Anchored field="startDate">
          <Field label="Desde el día" required error={errorFor(errors, "startDate", submitted)}>
            {(wired) => (
              <DateField
                {...wired}
                value={values.startDate}
                onChange={(date) =>
                  setValues((current) => ({
                    ...current,
                    startDate: date as EaLocalDate,
                    // El fin sigue al inicio mientras no se haya separado a mano:
                    // el caso de un solo día es el 90 % y no debería costar dos
                    // gestos.
                    endDate: current.endDate < date ? (date as EaLocalDate) : current.endDate,
                  }))
                }
              />
            )}
          </Field>
        </Anchored>
        <Anchored field="endDate">
          <Field label="Hasta el día" required error={errorFor(errors, "endDate", submitted)}>
            {(wired) => (
              <DateField
                {...wired}
                value={values.endDate}
                min={values.startDate}
                onChange={(date) => set("endDate", date as EaLocalDate)}
              />
            )}
          </Field>
        </Anchored>
      </div>

      {!opening ? (
      <Checkbox
        label={values.kind === "horario" && values.scope === "profesional" ? "Día libre" : "Todo el día"}
        hint={
          values.kind === "horario" && values.scope === "profesional"
            ? "Ese día no trabaja."
            : undefined
        }
        checked={values.allDay}
        onChange={(e) => set("allDay", e.target.checked)}
      />
      ) : null}

      {!values.allDay ? (
        <div className={`${styles.formRow} ${styles.formRow2}`}>
          <Anchored field="startTime">
            <Field label={opening ? "Abre a las" : "Desde las"} required error={errorFor(errors, "startTime", submitted)}>
              {(wired) => (
                <TimeField
                  {...wired}
                  value={values.startTime ?? ""}
                  onChange={(time) => set("startTime", time)}
                />
              )}
            </Field>
          </Anchored>
          <Anchored field="endTime">
            <Field label={opening ? "Cierra a las" : "Hasta las"} required error={errorFor(errors, "endTime", submitted)}>
              {(wired) => (
                <TimeField
                  {...wired}
                  value={values.endTime ?? ""}
                  onChange={(time) => set("endTime", time)}
                />
              )}
            </Field>
          </Anchored>
        </div>
      ) : null}

      {opening ? (
        <p className={styles.formPreview}>
          Ese día este horario reemplaza al de siempre, sin descanso de almuerzo. Si solo
          quieres abrir más temprano, pon la hora nueva de apertura y la de cierre de
          siempre. La reserva en línea ofrece estas horas sola.
        </p>
      ) : null}

      {/* El horario especial no guarda motivo en EA: el campo no se ofrece
          para no prometer algo que no se va a ver. */}
      {!(values.scope === "profesional" && values.kind === "horario") ? (
      <Field label="Motivo" hint="Se ve en la agenda. Opcional.">
        {(wired) => (
          <TextInput
            {...wired}
            value={values.reason}
            placeholder="Festivo, cita médica, capacitación…"
            onChange={(e) => set("reason", e.target.value)}
          />
        )}
      </Field>
      ) : null}

      {planned.ok ? (
        <p className={styles.formPreview}>{describePlan(planned.plan, planned.days)}</p>
      ) : null}

      <div className={styles.formRow}>
        <Button type="submit" variant="primary" loading={saving} block>
          {editing ? "Guardar cambios" : opening ? "Abrir horario" : "Bloquear"}
        </Button>
        <Button variant="ghost" onClick={onCancel} block>
          Cancelar
        </Button>
      </div>
    </form>
  );
}

/**
 * Un ancla para el resumen de errores.
 *
 * `Field` genera su propio `id` con `useId()` y se lo da al input, así que el
 * `<label for>` apunta ahí; pisarlo desde afuera rompería esa asociación, que es
 * justo lo que hace que el campo sea utilizable con lector de pantalla. El
 * resumen enlaza entonces al **contenedor** del campo, que sí tiene un id
 * estable, y el navegador desplaza igual hasta él.
 */
function Anchored({ field, children }: { field: string; children: React.ReactNode }) {
  return <div id={`campo-${field}`}>{children}</div>;
}

function errorFor(
  errors: ReadonlyArray<{ field: string; message: string }>,
  field: string,
  submitted: boolean,
): string | undefined {
  if (!submitted) return undefined;
  return errors.find((e) => e.field === field)?.message;
}
