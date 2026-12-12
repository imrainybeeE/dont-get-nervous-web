import { useEffect } from "react";
import type { RefObject } from "react";
import type { SlabFrame } from "./slabRenderer.ts";
import { slabRenderer } from "../lazyModules.ts";
import "./slab.css";

export interface SlabProps {
  el: RefObject<HTMLElement | null>;
  frame: SlabFrame;
}

/** Mount alongside the workspace slab DOM element (className="slab"). */
export function Slab({ el, frame }: SlabProps) {
  useSlab(el, frame);
  return null;
}

export function useSlab(el: SlabProps["el"], frame: SlabFrame): void {
  useEffect(() => {
    const html = document.documentElement;
    const params = new URLSearchParams(location.search);
    let cancelled = false;
    let dispose: (() => void) | undefined;
    html.dataset.engine = "css";
    delete html.dataset.ready;
    const fallback = () => {
      html.dataset.engine = "css";
      html.dataset.ready = "1";
    };
    if (params.get("engine") === "css" || !el.current) {
      fallback();
      return;
    }
    void slabRenderer.load().then(({ startSlab }) => {
      if (cancelled || !el.current) return;
      dispose = startSlab({ el: el.current, frame, params });
    }).catch(error => {
      if (cancelled) return;
      console.warn("Slab renderer off:", error);
      fallback();
    });
    return () => {
      cancelled = true;
      dispose?.();
    };
  }, [el, frame]);
}
