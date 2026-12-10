import type { Ref } from "react";

/** "dgn!", which opens to "don't get nervous!" (shell/logo.ts); it always leads Home. */
export function Logo({ ref }: { ref?: Ref<HTMLAnchorElement> }) {
  return <a ref={ref} className="logo" id="logo" href="#/home" aria-label="don't get nervous! Home"><span aria-hidden="true"><span className="lk">d</span><span className="lx"><i>on’t&nbsp;</i></span><span className="lk">g</span><span className="lx"><i>et&nbsp;</i></span><span className="lk">n</span><span className="lx"><i>ervous</i></span><span className="lk">!</span></span></a>;
}
