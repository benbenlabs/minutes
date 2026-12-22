import { useEffect, useState, useSyncExternalStore } from "react";
import { createDemoPlayer } from "@/lib/demo-player";
import { reviewSaveHealth } from "@/lib/review-persistence";
import { useMinutes } from "@/store/review";

function createTabPlayer() {
  return createDemoPlayer({
    store: useMinutes,
    cancel(id) {
      window.clearTimeout(id);
    },
    schedule(tick, millis) {
      return window.setTimeout(tick, millis);
    },
  });
}

export function useDemoPlayer() {
  const [transport] = useState(createTabPlayer);
  const { subscribe, getSnapshot, getServerSnapshot } = transport;
  const playback = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);

  useEffect(() => {
    const disconnect = transport.connect();
    const check = () => {
      const health = reviewSaveHealth.getSnapshot();
      if (health.state === "conflict") transport.dispose();
    };
    const unsubscribe = reviewSaveHealth.subscribe(check);
    check();
    return () => {
      unsubscribe();
      disconnect();
    };
  }, [transport]);

  return { ...transport, playback };
}
