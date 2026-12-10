import { useId } from "react";
import type { ComponentPropsWithRef, CSSProperties } from "react";
import "./Slider.css";

export type SliderProps = Omit<ComponentPropsWithRef<"input">, "type" | "value" | "onChange" | "min" | "max" | "step"> & {
  label: string; value: number; onChange: (value: number) => void;
  min?: number; max?: number; step?: number; formatValue?: (value: number) => string;
};
export function Slider({ label, value, onChange, min = 0, max = 100, step = 1,
  formatValue = String, id, className = "", ...props }: SliderProps) {
  const generated = useId();
  const fieldId = id ?? generated;
  const text = formatValue(value);
  const fill = max > min ? Math.min(1, Math.max(0, (value - min) / (max - min))) * 100 : 0;
  return <div className={`dgn-slider ${className}`}>
    <div className="dgn-slider-heading"><label htmlFor={fieldId}>{label}</label><output htmlFor={fieldId}>{text}</output></div>
    <div className="dgn-slider-control" style={{ "--slider-fill": `${fill}%` } as CSSProperties}>
      <span className="dgn-slider-track" aria-hidden="true"><span className="dgn-slider-fill"/></span>
      <input {...props} id={fieldId} type="range" min={min} max={max} step={step} value={value}
        aria-valuetext={text} onChange={e => onChange(e.currentTarget.valueAsNumber)} />
    </div>
  </div>;
}
