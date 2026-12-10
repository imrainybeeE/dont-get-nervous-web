import { useId, useLayoutEffect, useRef } from "react";
import "./Button.css";
import "./Segmented.css";

export interface SegmentOption { value: string; label: string; disabled?: boolean }
export interface SegmentedProps {
  label: string; options: readonly SegmentOption[]; value: string;
  onChange: (value: string) => void; disabled?: boolean; className?: string;
}
export function Segmented({ label, options, value, onChange, disabled, className = "" }: SegmentedProps) {
  const name = useId();
  const box = useLayoutChoice(options.map(option => option.label).join("\n"));
  return <fieldset className={`dgn-segmented ${className}`} disabled={disabled}>
    <legend>{label}</legend>
    <div className="dgn-segmented-options" ref={box}>
      {options.map(option => <label className="dgn-segment" key={option.value}>
        <input type="radio" name={name} value={option.value} checked={value === option.value}
          disabled={option.disabled} onChange={() => onChange(option.value)} />
        <span className="seg dgn-control">{option.label}</span>
      </label>)}
    </div>
  </fieldset>;
}

/** Inside the fieldset, horizontally, with a half-pixel allowance for rounding. */
function inside(options: HTMLElement, field: HTMLElement) {
  const own = options.getBoundingClientRect(), room = field.getBoundingClientRect();
  return own.left >= room.left - .5 && own.right <= room.right + .5 && options.scrollWidth <= options.clientWidth + .5;
}
function oneLine(options: HTMLElement) {
  const tops = [...options.children].map(child => child.getBoundingClientRect().top);
  return tops.every(top => Math.abs(top - tops[0]!) < .5);
}

/** One row when every option fits; otherwise two columns for an even count, else one, so no option sits alone on a row.
 * Each layout is tried on the real control, so the choice follows the room it gets (beside a legend, under a sheet's
 * width) and every size its styles give the options. The attribute is set directly: the choice depends on layout,
 * so it must land before paint and without a second render. */
function useLayoutChoice(labels: string) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const options = box.current, field = options?.parentElement, host = field?.parentElement;
    if (!options || !field || !host) return;
    const fit = () => {
      delete options.dataset.columns;
      if (oneLine(options) && inside(options, field)) return;
      if (options.children.length % 2 === 0) {
        options.dataset.columns = "2";
        if (inside(options, field)) return;
      }
      options.dataset.columns = "1";
    };
    fit();
    let width = host.clientWidth, pending = 0;
    // Refit on the next frame: changing the layout inside the observer would resize what it watches.
    const later = () => { cancelAnimationFrame(pending); pending = requestAnimationFrame(fit); };
    const observer = new ResizeObserver(() => { if (host.clientWidth !== width) { width = host.clientWidth; later(); } });
    observer.observe(host);
    document.fonts?.addEventListener("loadingdone", later);
    return () => { observer.disconnect(); cancelAnimationFrame(pending); document.fonts?.removeEventListener("loadingdone", later); };
  }, [labels]);
  return box;
}
