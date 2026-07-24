"use client";

import { Button } from "@/components/ui/button";
import {
  useEffect,
  useRef,
  useState,
  type FC,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type PropsWithChildren,
  type ReactNode,
} from "react";
import { cn } from "@/lib/utils";

const SIDE_PANEL_WIDTH_KEY = "study-assistant-ui:side-panel-width:v1";
const MIN_SIDE_PANEL_WIDTH = 320;

function clampSidePanelWidth(width: number) {
  if (typeof window === "undefined") return Math.max(MIN_SIDE_PANEL_WIDTH, width);
  const maxWidth = Math.max(
    MIN_SIDE_PANEL_WIDTH,
    Math.min(800, window.innerWidth - MIN_SIDE_PANEL_WIDTH),
  );
  return Math.min(maxWidth, Math.max(MIN_SIDE_PANEL_WIDTH, width));
}

type AssistantSidebarProps = PropsWithChildren<{
  assistant?: ReactNode;
  onClose?: () => void;
  open?: boolean;
}>;

/**
 * Stable split-pane shell for the main chat and optional right panel.
 *
 * Important: the main chat children must always sit under the same DOM parent
 * path. Switching between different wrapper trees remounts the thread and
 * jumps the user's reading position. Assistant UI's turnAnchor only covers
 * in-thread turn scrolling, not layout shell changes.
 */
export const AssistantSidebar: FC<AssistantSidebarProps> = ({
  assistant,
  children,
  onClose,
  open: controlledOpen,
}) => {
  const [isDesktop, setIsDesktop] = useState(false);
  const [isResizing, setIsResizing] = useState(false);
  const [sideWidth, setSideWidth] = useState(420);
  const resizeStateRef = useRef<{ startX: number; startWidth: number } | null>(null);
  const latestWidthRef = useRef(sideWidth);
  const open = controlledOpen ?? Boolean(assistant);

  useEffect(() => {
    const media = window.matchMedia("(min-width: 1024px)");
    const savedWidth = Number(localStorage.getItem(SIDE_PANEL_WIDTH_KEY));
    const initialWidth = Number.isFinite(savedWidth) && savedWidth > 0
      ? savedWidth
      : window.innerWidth * 0.32;
    const clampedInitialWidth = clampSidePanelWidth(initialWidth);
    latestWidthRef.current = clampedInitialWidth;
    setSideWidth(clampedInitialWidth);

    const update = () => {
      setIsDesktop(media.matches);
      if (media.matches) {
        setSideWidth((current) => {
          const next = clampSidePanelWidth(current);
          latestWidthRef.current = next;
          return next;
        });
      }
    };
    update();
    media.addEventListener("change", update);
    window.addEventListener("resize", update);
    return () => {
      media.removeEventListener("change", update);
      window.removeEventListener("resize", update);
    };
  }, []);

  useEffect(() => () => {
    resizeStateRef.current = null;
  }, []);

  useEffect(() => {
    document.body.style.cursor = "";
    document.body.style.userSelect = "";
  }, []);

  useEffect(() => {
    if (!isResizing) return;
    const onMove = (event: PointerEvent) => {
      const state = resizeStateRef.current;
      if (!state) return;
      const next = clampSidePanelWidth(state.startWidth + state.startX - event.clientX);
      latestWidthRef.current = next;
      setSideWidth(next);
    };
    const onFinish = () => {
      if (!resizeStateRef.current) return;
      resizeStateRef.current = null;
      setIsResizing(false);
      localStorage.setItem(SIDE_PANEL_WIDTH_KEY, String(Math.round(latestWidthRef.current)));
      setSideWidth(latestWidthRef.current);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onFinish);
    window.addEventListener("pointercancel", onFinish);
    window.addEventListener("blur", onFinish);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onFinish);
      window.removeEventListener("pointercancel", onFinish);
      window.removeEventListener("blur", onFinish);
    };
  }, [isResizing]);

  const setAndPersistWidth = (width: number) => {
    const next = clampSidePanelWidth(width);
    latestWidthRef.current = next;
    setSideWidth(next);
    localStorage.setItem(SIDE_PANEL_WIDTH_KEY, String(Math.round(next)));
  };

  const beginResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!isDesktop || !open) return;
    event.preventDefault();
    resizeStateRef.current = { startX: event.clientX, startWidth: sideWidth };
    setIsResizing(true);
  };

  const resizeWithKeyboard = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    setAndPersistWidth(sideWidth + (event.key === "ArrowLeft" ? 24 : -24));
  };

  return (
    <div className="relative flex min-w-0 flex-1 overflow-hidden">
      <div
        className="h-full min-w-0 flex-1"
        // Only inert the main chat on mobile drawers, where the panel is modal.
        inert={open && !isDesktop}
        aria-hidden={open && !isDesktop}
      >
        {children}
      </div>

      {/*
        Always keep this side shell mounted. On mobile it is a modal drawer.
        On desktop it is a real column whose width collapses to 0 when closed.
      */}
      <div
        className={cn(
          "relative flex justify-end",
          open
            ? "fixed inset-0 z-50 bg-slate-950/20 backdrop-blur-[2px] lg:relative lg:z-auto lg:w-[clamp(22rem,32vw,34rem)] lg:shrink-0 lg:bg-transparent lg:backdrop-blur-none"
            : "pointer-events-none fixed inset-0 z-50 hidden lg:relative lg:z-auto lg:block lg:w-0 lg:shrink-0 lg:overflow-hidden",
        )}
        style={open && isDesktop ? { width: sideWidth } : undefined}
        aria-hidden={!open}
      >
        <Button
          variant="ghost"
          type="button"
          aria-label="关闭侧边面板"
          className={cn(
            "absolute inset-0 h-auto cursor-default rounded-none p-0 hover:bg-transparent lg:hidden",
            !open && "hidden",
          )}
          onClick={onClose}
        />
        {open && (
          <div
            role="separator"
            aria-label="调整侧边面板宽度"
            aria-orientation="vertical"
            aria-valuemin={MIN_SIDE_PANEL_WIDTH}
            aria-valuemax={800}
            aria-valuenow={Math.round(sideWidth)}
            tabIndex={0}
            className="group absolute inset-y-0 left-0 z-20 hidden w-4 -translate-x-1/2 touch-none cursor-col-resize items-center justify-center outline-none lg:flex"
            onPointerDown={beginResize}
            onKeyDown={resizeWithKeyboard}
          >
            <span className="h-16 w-1 rounded-full bg-slate-300 transition-all group-hover:w-1.5 group-hover:bg-blue-400 group-focus-visible:w-1.5 group-focus-visible:bg-blue-500" />
          </div>
        )}
        <aside
          role={isDesktop ? "complementary" : "dialog"}
          aria-modal={isDesktop ? undefined : true}
          aria-label={isDesktop ? "侧边面板" : "侧边面板对话框"}
          className={cn(
            "relative h-full overflow-hidden bg-white",
            open
              ? "w-[min(100%,30rem)] shadow-[-18px_0_50px_-24px_rgba(15,23,42,0.28)] lg:w-full lg:border-l lg:border-slate-200/80 lg:shadow-none"
              : "w-0 border-0 shadow-none",
          )}
        >
          {assistant}
        </aside>
      </div>
    </div>
  );
};
