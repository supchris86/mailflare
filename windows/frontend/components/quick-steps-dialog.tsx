"use client";

import { t } from "@/lib/i18n";
import { useI18n } from "@/components/locale-provider";

import { useState } from "react";
import { Plus, Trash2, X } from "lucide-react";

import { OptionSelect } from "@/components/option-select";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { mailboxLabel, mailboxTreeOrder } from "@/components/mailbox-tree";
import type { Mailbox } from "@/lib/api";
import { newStepId, saveQuickSteps, type QuickAction, type QuickStep } from "@/lib/quick-steps";

const KINDS: QuickAction["kind"][] = ["read", "unread", "flag", "pin", "label", "move", "archive", "trash"];

export function actionName(a: QuickAction): string {
  switch (a.kind) {
    case "read": return t("标为已读");
    case "unread": return t("标为未读");
    case "flag": return t("添加旗标");
    case "pin": return t("固定");
    case "label": return t("添加分类 {0}", a.label);
    case "move": return t("移动到 {0}", a.name);
    case "archive": return t("归档");
    case "trash": return t("删除");
  }
}

/** The name of a quick step (the two built-in ones are translated). */
export function stepName(s: QuickStep): string {
  return t(s.name);
}

/** Make, change and delete Quick Steps. */
export function QuickStepsDialog({ open, steps, accountId, mailboxes, onClose }: {
  open: boolean; steps: QuickStep[]; accountId: string; mailboxes: Mailbox[]; onClose: () => void;
}) {
  useI18n();
  const [list, setList] = useState<QuickStep[]>(steps);
  const [editing, setEditing] = useState<string | null>(null);
  const folders = mailboxTreeOrder(mailboxes).filter((m) => m.kind !== "drafts" && m.kind !== "scheduled");

  function update(id: string, change: (s: QuickStep) => QuickStep) {
    setList((l) => l.map((s) => (s.id === id ? change(s) : s)));
  }

  function addAction(step: QuickStep, kind: QuickAction["kind"]) {
    let a: QuickAction;
    if (kind === "label") a = { kind, label: t("待办") };
    else if (kind === "move") {
      const f = folders[0];
      if (!f) return;
      a = { kind, accountId, mailboxId: f.id, name: mailboxLabel(f) };
    } else a = { kind } as QuickAction;
    update(step.id, (s) => ({ ...s, actions: [...s.actions, a] }));
  }

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("快速步骤")}</DialogTitle>
          <DialogDescription>{t("一键对选中的邮件执行多个操作。移动、归档或删除总是最后执行。")}</DialogDescription>
        </DialogHeader>
        <div className="flex max-h-[60vh] flex-col gap-3 overflow-y-auto pr-1">
          {list.map((s) => (
            <div key={s.id} className="rounded-lg border p-3">
              <div className="flex items-center gap-2">
                <Input value={stepName(s)} onChange={(e) => update(s.id, (x) => ({ ...x, name: e.target.value }))} aria-label={t("名称")} />
                <Button variant="ghost" size="icon" aria-label={t("删除")} onClick={() => setList((l) => l.filter((x) => x.id !== s.id))}>
                  <Trash2 />
                </Button>
              </div>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {s.actions.map((a, i) => (
                  <span key={i} className="inline-flex items-center gap-1 rounded-full bg-muted px-2.5 py-1 text-xs">
                    {a.kind === "label" && editing === `${s.id}:${i}` ? (
                      <input autoFocus className="w-24 bg-transparent outline-none" defaultValue={a.label}
                        onBlur={(e) => { const label = e.target.value.trim() || a.label; update(s.id, (x) => ({ ...x, actions: x.actions.map((y, j) => (j === i ? { kind: "label", label } : y)) })); setEditing(null); }} />
                    ) : a.kind === "move" ? (
                      <OptionSelect className="h-6 border-0 bg-transparent px-1 text-xs" value={a.mailboxId}
                        options={folders.map((f) => [f.id, t("移动到 {0}", mailboxLabel(f))])}
                        onChange={(v) => { const f = folders.find((m) => m.id === v); if (f) update(s.id, (x) => ({ ...x, actions: x.actions.map((y, j) => (j === i ? { kind: "move", accountId, mailboxId: f.id, name: mailboxLabel(f) } : y)) })); }} />
                    ) : (
                      <button type="button" onClick={() => a.kind === "label" && setEditing(`${s.id}:${i}`)}>{actionName(a)}</button>
                    )}
                    <button type="button" aria-label={t("移除")} onClick={() => update(s.id, (x) => ({ ...x, actions: x.actions.filter((_, j) => j !== i) }))}>
                      <X className="size-3" />
                    </button>
                  </span>
                ))}
                <OptionSelect className="h-7 w-36 text-xs" value="" placeholder={t("添加操作…")}
                  options={KINDS.map((k) => [k, k === "label" ? t("添加分类") : k === "move" ? t("移动到文件夹") : actionName({ kind: k } as QuickAction)])}
                  onChange={(k) => addAction(s, k as QuickAction["kind"])} />
              </div>
            </div>
          ))}
          <Button variant="outline" onClick={() => setList((l) => [...l, { id: newStepId(), name: t("新的快速步骤"), actions: [{ kind: "read" }] }])}>
            <Plus /> {t("新建快速步骤")}
          </Button>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>{t("取消")}</Button>
          <Button onClick={() => { saveQuickSteps(list.filter((s) => s.actions.length > 0)); onClose(); }}>{t("保存")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
