"use client";

import { Button } from "@/components/ui/button";
import { useEffect, useState, type FC, type PropsWithChildren, type ReactNode } from "react";

type AssistantSidebarProps = PropsWithChildren<{
  assistant?: ReactNode;
  onClose?: () => void;
}>;

/**
 * Keeps the main chat usable at every viewport size.
 *
 * On desktop the assistant is a stable secondary column. On smaller screens it
 * becomes a modal drawer instead of squeezing the primary chat down to an
 * unusable width.
 */
export const AssistantSidebar: FC<AssistantSidebarProps> = ({
  assistant,
  children,
  onClose,
}) => {
  const [isDesktop, setIsDesktop] = useState(false);

  useEffect(() => {
    const media = window.matchMedia("(min-width: 1024px)");
    const update = () => setIsDesktop(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  if (!assistant) {
    return <div className="min-w-0 flex-1">{children}</div>;
  }

  return (
    <div className="relative flex min-w-0 flex-1 overflow-hidden">
      <div
        className="h-full min-w-0 flex-1"
        inert={!isDesktop}
        aria-hidden={!isDesktop}
      >
        {children}
      </div>

      {/* Mobile: modal drawer over the main chat. Desktop: real side column. */}
      <div className="fixed inset-0 z-50 flex justify-end bg-slate-950/20 backdrop-blur-[2px] lg:static lg:z-auto lg:w-[clamp(22rem,32vw,34rem)] lg:shrink-0 lg:bg-transparent lg:backdrop-blur-none">
        <Button
          variant="ghost"
          type="button"
          aria-label="关闭侧边面板"
          className="absolute inset-0 h-auto cursor-default rounded-none p-0 hover:bg-transparent lg:hidden"
          onClick={onClose}
        />
        <aside
          role={isDesktop ? "complementary" : "dialog"}
          aria-modal={isDesktop ? undefined : true}
          aria-label={isDesktop ? "侧边面板" : "侧边面板对话框"}
          className="relative h-full w-[min(100%,30rem)] overflow-hidden bg-white shadow-[-18px_0_50px_-24px_rgba(15,23,42,0.28)] lg:w-full lg:border-l lg:border-slate-200/80 lg:shadow-none"
        >
          {assistant}
        </aside>
      </div>
    </div>
  );
};
