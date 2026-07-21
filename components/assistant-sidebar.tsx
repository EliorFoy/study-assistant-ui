"use client";

import { Button } from "@/components/ui/button";
import { useEffect, useState, type FC, type PropsWithChildren, type ReactNode } from "react";
import { cn } from "@/lib/utils";

type AssistantSidebarProps = PropsWithChildren<{
  assistant?: ReactNode;
  onClose?: () => void;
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
}) => {
  const [isDesktop, setIsDesktop] = useState(false);
  const open = Boolean(assistant);

  useEffect(() => {
    const media = window.matchMedia("(min-width: 1024px)");
    const update = () => setIsDesktop(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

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
          "flex justify-end",
          open
            ? "fixed inset-0 z-50 bg-slate-950/20 backdrop-blur-[2px] lg:static lg:z-auto lg:w-[clamp(22rem,32vw,34rem)] lg:shrink-0 lg:bg-transparent lg:backdrop-blur-none"
            : "pointer-events-none fixed inset-0 z-50 hidden lg:static lg:z-auto lg:block lg:w-0 lg:shrink-0 lg:overflow-hidden",
        )}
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
