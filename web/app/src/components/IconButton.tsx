import type { ReactNode } from "react";
import { Button, type ButtonProps } from "./Button.tsx";
import "./IconButton.css";

export type IconButtonProps = Omit<ButtonProps, "children" | "aria-label"> & { label: string; icon: ReactNode };
export function IconButton({ label, icon, className = "", ...props }: IconButtonProps) {
  return <Button {...props} aria-label={label} title={props.title ?? label} className={`dgn-icon-button ${className}`}>
    <span aria-hidden="true">{icon}</span>
  </Button>;
}
