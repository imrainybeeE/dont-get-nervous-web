import type { ComponentPropsWithRef, ReactNode } from "react";
import "./Button.css";
import "./Tile.css";
export type TileProps = Omit<ComponentPropsWithRef<"button">, "children"> & { label: string; icon: ReactNode };
export function Tile({ label, icon, className = "", ...props }: TileProps) {
  return <button {...props} type={props.type ?? "button"} className={`row dgn-control dgn-tile ${className}`}>
    <span className="dgn-tile-icon" aria-hidden="true">{icon}</span><span>{label}</span>
  </button>;
}
