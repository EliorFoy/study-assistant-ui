"use client";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import { Loader2, Play, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import "@xterm/xterm/css/xterm.css";

export function LearningTerminal({
  disabled = false,
  className,
}: {
  disabled?: boolean;
  className?: string;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const [command, setCommand] = useState("npm run typecheck");
  const [running, setRunning] = useState(false);

  useEffect(() => {
    if (!hostRef.current || termRef.current) return;
    const term = new Terminal({
      convertEol: true,
      fontSize: 12,
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
      theme: {
        background: "#0f172a",
        foreground: "#e2e8f0",
        cursor: "#93c5fd",
      },
      disableStdin: true,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(hostRef.current);
    fit.fit();
    term.writeln("学习终端（用户确认执行，AI 不能直接操控）");
    term.writeln("白名单示例: npm run typecheck / node -v / git status");
    term.writeln("");
    termRef.current = term;
    fitRef.current = fit;

    const onResize = () => fit.fit();
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
  }, []);

  const run = async () => {
    if (disabled || running || !command.trim()) return;
    const term = termRef.current;
    if (!term) return;
    setRunning(true);
    term.writeln(`$ ${command.trim()}`);
    try {
      const res = await fetch("/api/workspace", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "run", command: command.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "命令执行失败");
      if (data.stdout) term.write(String(data.stdout).replace(/\n/g, "\r\n"));
      if (data.stderr) {
        term.write("\u001b[31m");
        term.write(String(data.stderr).replace(/\n/g, "\r\n"));
        term.write("\u001b[0m");
      }
      if (data.timedOut) term.writeln("\r\n[命令超时已终止]");
      term.writeln(`\r\n[exit ${data.code ?? "?"}]`);
      term.writeln("");
    } catch (error) {
      term.writeln(`\u001b[31m${error instanceof Error ? error.message : String(error)}\u001b[0m`);
      term.writeln("");
    } finally {
      setRunning(false);
      fitRef.current?.fit();
    }
  };

  return (
    <div className={cn("flex h-full min-h-0 flex-col bg-slate-950", className)}>
      <div className="flex items-center gap-2 border-b border-slate-800 px-2 py-1.5">
        <Input
          value={command}
          onChange={(event) => setCommand(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              void run();
            }
          }}
          disabled={disabled || running}
          className="h-8 border-slate-700 bg-slate-900 text-xs text-slate-100 placeholder:text-slate-500"
          placeholder="输入白名单命令，例如 npm run typecheck"
        />
        <Button
          type="button"
          size="sm"
          className="h-8 rounded-md px-2.5"
          disabled={disabled || running}
          onClick={() => void run()}
        >
          {running ? <Loader2 className="size-3.5 animate-spin" /> : <Play className="size-3.5" />}
          运行
        </Button>
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="size-8 text-slate-300 hover:bg-slate-800 hover:text-white"
          onClick={() => {
            termRef.current?.clear();
            termRef.current?.writeln("输出已清空");
          }}
          title="清空输出"
        >
          <Trash2 className="size-3.5" />
        </Button>
      </div>
      <div ref={hostRef} className="min-h-0 flex-1 px-2 py-2" />
    </div>
  );
}
