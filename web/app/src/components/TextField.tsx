import { useId, useLayoutEffect, useState } from "react";
import type { ComponentPropsWithRef } from "react";
import "./TextField.css";

export interface FieldDetails { label: string; help?: string; error?: string; validate?: (value: string) => string | undefined; initiallyTouched?: boolean; }
export type TextFieldProps = ComponentPropsWithRef<"input"> & FieldDetails;
// Preact only sets the autofocus attribute, and a page honours just its first one; React focused on mount.
export function useAutoFocus(autoFocus: boolean | undefined, id: string) {
  useLayoutEffect(() => { if (autoFocus) document.getElementById(id)?.focus(); }, []);
}
export function TextField({ label, help, error, validate, initiallyTouched = false, id,
  className = "", onBlur, autoFocus, "aria-describedby": describedBy, ...props }: TextFieldProps) {
  const generated = useId();
  const fieldId = id ?? generated;
  const [touched, setTouched] = useState(initiallyTouched);
  const [validation, setValidation] = useState(() => initiallyTouched ? validate?.(String(props.value ?? props.defaultValue ?? "")) : undefined);
  const message = touched ? error ?? validation : undefined;
  useAutoFocus(autoFocus, fieldId);
  return <div className={`dgn-field ${className}`}>
    <label htmlFor={fieldId}>{label}</label>
    <input {...props} id={fieldId} className="dgn-field-input" aria-invalid={props["aria-invalid"] ?? !!message}
      aria-describedby={[describedBy, help && fieldId + "-help", message && fieldId + "-error"].filter(Boolean).join(" ") || undefined}
      onBlur={e => { setTouched(true); setValidation(validate?.(e.currentTarget.value)); onBlur?.(e); }} />
    {help && <span className="dgn-field-help" id={fieldId + "-help"}>{help}</span>}
    {message && <span className="dgn-field-error" id={fieldId + "-error"} role="alert">{message}</span>}
  </div>;
}
