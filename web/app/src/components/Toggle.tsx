import type { ComponentPropsWithRef } from "react";
import "./Button.css";
import "./Toggle.css";

export type ToggleProps = Omit<ComponentPropsWithRef<"button">, "children" | "onChange" | "role"> & {
  label: string; checked: boolean; onChange: (checked: boolean) => void;
};
export function Toggle({ label, checked, onChange, className = "", onClick, ...props }: ToggleProps) {
  return <button {...props} type="button" role="switch" aria-checked={checked}
    className={`row dgn-control dgn-toggle ${className}`} onClick={e => {
      onClick?.(e); if (!e.defaultPrevented) onChange(!checked);
    }}>
    <span>{label}</span><span className="dgn-toggle-track" aria-hidden="true">
      <span className="dgn-toggle-thumb">{checked ? <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m3 8 3 3 7-7"/></svg> : null}</span>
    </span>
  </button>;
}
