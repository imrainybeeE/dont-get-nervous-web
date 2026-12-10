import { Slider, type SliderProps } from "../components/Slider.tsx";

/** A setting's slider, with its minimum and maximum under its ends. */
export function SettingSlider({ setting, ...slider }: SliderProps & { setting: string }) {
  const { min = 0, max = 100, formatValue = String } = slider;
  return <div data-setting={setting}>
    <Slider {...slider}/>
    <div className="settings-slider-range" aria-hidden="true"><span>{formatValue(min)}</span><span>{formatValue(max)}</span></div>
  </div>;
}
