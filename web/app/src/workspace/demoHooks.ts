export type LayoutName = "main" | "side" | "sheet" | "coach";
export interface DemoHooks {
  layout(name: LayoutName): void;
  rehearse(): void;
  blackout(): void;
  logo(on: boolean): void;
  menu(): void;
  send(text?: string): void;
  press(selector: string): void;
  toast(text: string): void;
}
declare global { interface Window { appDemo?: DemoHooks } }
export function installDemoHooks(hooks: DemoHooks) {
  window.appDemo = hooks;
  return () => { if (window.appDemo === hooks) delete window.appDemo; };
}
