import type { ComponentPropsWithRef } from "react";
import "./Button.css";

export type ButtonProps = ComponentPropsWithRef<"button"> & {
  variant?: "primary" | "secondary" | "quiet";
  size?: "small" | "medium" | "large";
  busy?: boolean;
};

export function Button({ variant = "secondary", size = "medium", busy = false, disabled, children,
  className = "", type = "button", onClick, ...props }: ButtonProps) {
  return <button {...props} type={type} disabled={disabled} aria-busy={busy || undefined}
    aria-disabled={busy || disabled || undefined} className={`dgn-button ${variant === "primary" ? "glass glass--tint" : variant === "secondary" ? "glass" : "seg"} ${className}`}
    data-variant={variant} data-size={size} onClick={event => {
      if (busy) { event.preventDefault(); event.stopPropagation(); return; }
      onClick?.(event);
    }}>
    <span className="dgn-button-label" data-busy={busy}>{children}</span>
    {busy && <span className="dgn-spinner" aria-hidden="true" />}
  </button>;
}
