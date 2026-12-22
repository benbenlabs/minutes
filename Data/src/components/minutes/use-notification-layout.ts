import { useEffect, useRef, useState } from "react";
import { notificationLayout } from "@/lib/notification-layout";

export function useNotificationLayout() {
  const root = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState({ bottom: 80, maxHeight: 640, visibleToasts: 3 });
  useEffect(() => {
    const host = root.current;
    if (!host) return;
    let frame = 0;
    let stopped = false;
    const observed = new Set<Element>();
    const measure = () => {
      frame = 0;
      if (stopped) return;
      const nodes = [
        ...host.querySelectorAll<HTMLElement>('[data-sonner-toast]:not([data-removed="true"])'),
      ];
      for (const node of observed)
        if (!nodes.includes(node as HTMLElement)) {
          resize.unobserve(node);
          observed.delete(node);
        }
      for (const node of nodes)
        if (!observed.has(node)) {
          observed.add(node);
          resize.observe(node);
        }
      const heights = nodes.map((node) => Math.max(64, node.scrollHeight + 2));
      const active = document.activeElement;
      const list = host.querySelector<HTMLElement>("[data-sonner-toaster]");
      const listBounds = list?.getBoundingClientRect();
      let focus;
      if (active instanceof HTMLElement && active !== document.body && !host.contains(active)) {
        const bounds = active.getBoundingClientRect();
        if (
          bounds.height > 0 &&
          listBounds &&
          bounds.right > listBounds.left &&
          bounds.left < listBounds.right
        )
          focus = bounds;
      }
      const next = notificationLayout({
        viewportHeight: window.innerHeight,
        bottomOffset: parseFloat(getComputedStyle(document.documentElement).fontSize) * 5,
        heights,
        focus,
      });
      setLayout((previous) => {
        // Keep the dismiss controls stable while somebody is using the stack.
        if (
          host.contains(document.activeElement) &&
          previous.bottom + previous.maxHeight <= window.innerHeight - 16
        )
          return previous;
        return previous.bottom === next.bottom &&
          previous.maxHeight === next.maxHeight &&
          previous.visibleToasts === next.visibleToasts
          ? previous
          : next;
      });
    };
    const schedule = () => {
      if (!frame && !stopped) frame = requestAnimationFrame(measure);
    };
    const resize = new ResizeObserver(schedule);
    const mutation = new MutationObserver(schedule);
    mutation.observe(host, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["data-removed", "data-mounted"],
    });
    window.addEventListener("resize", schedule);
    document.addEventListener("focusin", schedule);
    document.addEventListener("focusout", schedule);
    document.addEventListener("scroll", schedule, true);
    schedule();
    return () => {
      stopped = true;
      cancelAnimationFrame(frame);
      resize.disconnect();
      mutation.disconnect();
      window.removeEventListener("resize", schedule);
      document.removeEventListener("focusin", schedule);
      document.removeEventListener("focusout", schedule);
      document.removeEventListener("scroll", schedule, true);
    };
  }, []);
  return { root, layout };
}
