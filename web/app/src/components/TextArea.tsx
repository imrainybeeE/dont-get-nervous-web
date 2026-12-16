import { useId, useLayoutEffect, useRef, useState } from "react";
import type { ComponentPropsWithRef } from "react";
import { useAutoFocus, type FieldDetails } from "./TextField.tsx";
import "./TextField.css";
import "./TextArea.css";

export type TextAreaProps = ComponentPropsWithRef<"textarea"> & FieldDetails;
export function TextArea({ label, help, error, validate, initiallyTouched = false, id, ref,
  className = "", onBlur, onInput, rows = 2, autoFocus, "aria-describedby": describedBy, ...props }: TextAreaProps) {
  const generated = useId();
  const fieldId = id ?? generated;
  const node = useRef<HTMLTextAreaElement>(null);
  const [touched, setTouched] = useState(initiallyTouched);
  const [validation, setValidation] = useState(() => initiallyTouched ? validate?.(String(props.value ?? props.defaultValue ?? "")) : undefined);
  const message = touched ? error ?? validation : undefined;
  const resize = () => {
    const el = node.current;
    if (!el || CSS.supports("field-sizing", "content")) return;
    el.style.height = "auto";
    el.style.height = Math.max(el.scrollHeight + el.offsetHeight - el.clientHeight, el.offsetHeight) + "px";
  };
  useLayoutEffect(resize);
  useAutoFocus(autoFocus, fieldId);
  useLayoutEffect(() => {
    const el = node.current;
    if (!el) return;
    let width = el.clientWidth;
    const observer = new ResizeObserver(() => {
      if (el.clientWidth !== width) { width = el.clientWidth; resize(); }
    });
    observer.observe(el);
    document.fonts.addEventListener("loadingdone", resize);
    return () => { observer.disconnect(); document.fonts.removeEventListener("loadingdone", resize); };
  }, []);
  return <div className={`dgn-field dgn-textarea ${className}`}>
    <label htmlFor={fieldId}>{label}</label>
    <textarea {...props} id={fieldId} rows={rows} className="dgn-field-input" aria-invalid={!!message}
      ref={el => { node.current = el; if (typeof ref === "function") return ref(el); if (ref) ref.current = el; }}
      aria-describedby={[describedBy, help && fieldId + "-help", message && fieldId + "-error"].filter(Boolean).join(" ") || undefined}
      onInput={e => { resize(); onInput?.(e); }}
      onBlur={e => { setTouched(true); setValidation(validate?.(e.currentTarget.value)); onBlur?.(e); }} />
    {help && <span className="dgn-field-help" id={fieldId + "-help"}>{help}</span>}
    {message && <span className="dgn-field-error" id={fieldId + "-error"} role="alert"><strong>Error:</strong> {message}</span>}
  </div>;
}
