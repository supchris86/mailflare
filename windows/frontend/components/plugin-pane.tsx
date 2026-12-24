"use client";

// Post for Windows: a Mailflare plugin inside Post. The page here is only the frame: a header with the plugin's
// name and Home / Reload / Open in browser, and an empty area the shell covers with a native view of the plugin
// (Mailflare's pages refuse iframes). The area's position is reported whenever it moves or changes size.

import { useEffect, useRef } from "react";
import { ExternalLink, Home, RotateCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { openExternal } from "@/lib/external";
import { native, pluginById } from "@/lib/mailflare";

/** Plugins already open this run (their view keeps its own sign-in after the first time). */
const opened = new Set<string>();

export function PluginPane({ pluginId, origin, active }: { pluginId: string; origin: string; active: boolean }) {
  const area = useRef<HTMLDivElement>(null);
  const plugin = pluginById(pluginId);
  const url = plugin ? `${origin}${plugin.path}` : origin;

  useEffect(() => {
    const el = area.current;
    if (!active || !el || !origin) return;
    const rect = () => {
      const r = el.getBoundingClientRect();
      return [Math.round(r.left), Math.round(r.top), Math.max(1, Math.round(r.width)), Math.max(1, Math.round(r.height))];
    };
    // The first time, go through a one-time sign-in address so Mailflare's page opens signed in
    // (the same "Sign in with Mailflare" session as mail). Already open: the shell ignores the address.
    let cancelled = false;
    const path = plugin?.path ?? "/";
    (opened.has(pluginId) ? Promise.resolve(null) : native<string | null>("MailflareWebSignInUrl", path))
      .catch(() => null)
      .then((signedIn) => {
        if (cancelled) return;
        opened.add(pluginId);
        return native("PluginShow", pluginId, signedIn || url, ...rect());
      })
      .catch((err) => toast.error(String(err)));
    let frame = 0;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => void native("PluginBounds", ...rect()).catch(() => {}));
    };
    const ro = new ResizeObserver(update);
    ro.observe(el);
    window.addEventListener("resize", update);
    return () => {
      cancelled = true;
      ro.disconnect();
      window.removeEventListener("resize", update);
      cancelAnimationFrame(frame);
      void native("PluginHide").catch(() => {});
    };
  }, [active, origin, pluginId, url, plugin?.path]);

  const Icon = plugin?.icon;
  return (
    <div className="flex h-full flex-col">
      <div className="titlebar border-border flex h-14 shrink-0 items-center gap-2 border-b px-4">
        {Icon && <Icon className="text-primary size-5" />}
        <h1 className="flex-1 text-base font-semibold">{plugin?.label ?? "Mailflare"}</h1>
        <div className="flex items-center gap-1">
          <IconButton label="Home" onClick={() => void native("PluginNavigate", pluginId, url)}><Home className="size-4" /></IconButton>
          <IconButton label="Reload" onClick={() => void native("PluginReload", pluginId)}><RotateCw className="size-4" /></IconButton>
          <IconButton label="Open in browser" onClick={() => openExternal(url)}><ExternalLink className="size-4" /></IconButton>
        </div>
      </div>
      <div ref={area} className="bg-background relative min-h-0 flex-1">
        <p className="text-muted-foreground absolute inset-0 flex items-center justify-center text-sm">Loading {plugin?.label ?? "Mailflare"}…</p>
      </div>
    </div>
  );
}

function IconButton({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="ghost" size="icon" aria-label={label} onClick={onClick}>{children}</Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}
