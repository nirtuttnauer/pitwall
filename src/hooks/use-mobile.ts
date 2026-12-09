import * as React from "react";
import { SIDEBAR_DOCKED, sidebarDocked } from "@/layout.js";

// Below this width the sidebar slides out over the page instead of taking room beside it.
const MOBILE_BREAKPOINT = SIDEBAR_DOCKED;

export function useIsMobile() {
  // Known from the first render, so a narrow window never flashes a docked sidebar.
  const [isMobile, setIsMobile] = React.useState<boolean>(() => !sidebarDocked(window.innerWidth));

  React.useEffect(() => {
    const mql = window.matchMedia(`(max-width: ${MOBILE_BREAKPOINT - 1}px)`);
    const onChange = () => {
      setIsMobile(!sidebarDocked(window.innerWidth));
    };
    mql.addEventListener("change", onChange);
    setIsMobile(!sidebarDocked(window.innerWidth));
    return () => mql.removeEventListener("change", onChange);
  }, []);

  return !!isMobile;
}
