import { useEffect, useState } from "react";
import type { DesktopSnapshot } from "../shared/ipc";

export function useSnapshot(): DesktopSnapshot | null {
  const [snapshot, setSnapshot] = useState<DesktopSnapshot | null>(null);

  useEffect(() => {
    let active = true;
    void window.bridge.getSnapshot().then((value) => {
      if (active) {
        setSnapshot(value);
      }
    });
    const off = window.bridge.onSnapshot((value) => {
      if (active) {
        setSnapshot(value);
      }
    });
    return () => {
      active = false;
      off();
    };
  }, []);

  return snapshot;
}
