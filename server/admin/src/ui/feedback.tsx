// 提示条（代替 alert）和确认弹窗（代替 confirm），用法：
//   const toast = useToast();  toast("已保存")  toast.error(err)
//   const confirm = useConfirm();  if (await confirm({ title, body, action: "删除", danger: true })) …
import { AlertDialog, Dialog as RDialog } from "radix-ui";
import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";
import { t } from "../i18n";
import { IconAlert, IconCheck, IconClose } from "./icons";
import { Button, cx, IconButton } from "./kit";

type ToastItem = { id: number; text: string; kind: "ok" | "error" };
type ToastFn = ((text: string) => void) & { error: (err: unknown) => void };

const ToastContext = createContext<ToastFn | null>(null);
type ConfirmOptions = { title: string; body?: ReactNode; action: string; danger?: boolean };
const ConfirmContext = createContext<((o: ConfirmOptions) => Promise<boolean>) | null>(null);

export function FeedbackProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const seq = useRef(0);
  const push = useCallback((text: string, kind: ToastItem["kind"]) => {
    const id = ++seq.current;
    setToasts((list) => [...list.slice(-2), { id, text, kind }]);
    setTimeout(() => setToasts((list) => list.filter((t) => t.id !== id)), kind === "error" ? 6000 : 2600);
  }, []);
  const toast = useMemo(() => {
    const fn = ((text: string) => push(text, "ok")) as ToastFn;
    fn.error = (err) => push(err instanceof Error ? err.message : String(err), "error");
    return fn;
  }, [push]);

  const [pending, setPending] = useState<(ConfirmOptions & { resolve: (ok: boolean) => void }) | null>(null);
  const confirm = useCallback((o: ConfirmOptions) => new Promise<boolean>((resolve) => setPending({ ...o, resolve })), []);
  const close = (ok: boolean) => {
    pending?.resolve(ok);
    setPending(null);
  };

  // 关掉时有一段淡出：内容留到动画结束，不然先剩一个空框
  const last = useRef(pending);
  if (pending) last.current = pending;
  const shown = pending ?? last.current;
  return (
    <ToastContext.Provider value={toast}>
      <ConfirmContext.Provider value={confirm}>
        {children}
        <div className="pointer-events-none fixed inset-x-0 top-5 z-50 flex flex-col items-center gap-2 px-4">
          {toasts.map((t) => (
            <div
              key={t.id}
              role={t.kind === "error" ? "alert" : "status"}
              data-toast={t.kind}
              className="pointer-events-auto flex max-w-lg animate-toast-in items-center gap-2.5 rounded-full bg-invert px-[18px] py-2.5 text-sm text-on-invert shadow-pop"
            >
              {t.kind === "ok" ? <IconCheck size={16} className="shrink-0 text-amber" strokeWidth={2.4} /> : <IconAlert size={16} className="shrink-0 text-danger" />}
              {t.text}
            </div>
          ))}
        </div>
        <AlertDialog.Root open={pending != null} onOpenChange={(open) => !open && close(false)}>
          <AlertDialog.Portal>
            <AlertDialog.Overlay className="motion-overlay fixed inset-0 z-40 bg-black/40 backdrop-blur-[2px]" />
            <AlertDialog.Content className="motion-dialog fixed top-1/2 left-1/2 z-50 flex w-[min(440px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 rounded-[20px] border border-line bg-surface p-6 shadow-pop">
              <AlertDialog.Title className="text-[17px] font-semibold">{shown?.title}</AlertDialog.Title>
              <AlertDialog.Description asChild>
                <div className="text-sm leading-relaxed text-muted">{shown?.body}</div>
              </AlertDialog.Description>
              <div className="mt-2 flex justify-end gap-2.5">
                <AlertDialog.Cancel asChild>
                  <Button size="sm">{t("取消")}</Button>
                </AlertDialog.Cancel>
                <AlertDialog.Action asChild>
                  <Button size="sm" variant={shown?.danger ? "danger" : "primary"} onClick={() => close(true)} data-confirm>
                    {shown?.action}
                  </Button>
                </AlertDialog.Action>
              </div>
            </AlertDialog.Content>
          </AlertDialog.Portal>
        </AlertDialog.Root>
      </ConfirmContext.Provider>
    </ToastContext.Provider>
  );
}

export const useToast = () => useContext(ToastContext)!;
export const useConfirm = () => useContext(ConfirmContext)!;

/** 普通弹窗（表单等） */
export function Modal({
  open,
  onOpenChange,
  title,
  description,
  children,
  wide,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: ReactNode;
  children: ReactNode;
  wide?: boolean;
}) {
  return (
    <RDialog.Root open={open} onOpenChange={onOpenChange}>
      <RDialog.Portal>
        <RDialog.Overlay className="motion-overlay fixed inset-0 z-40 bg-black/40 backdrop-blur-[2px]" />
        <RDialog.Content
          className={cx(
            "motion-dialog fixed top-1/2 left-1/2 z-50 flex max-h-[calc(100vh-32px)] -translate-x-1/2 -translate-y-1/2 flex-col gap-4 overflow-y-auto rounded-[20px] border border-line bg-surface p-6 shadow-pop",
            wide ? "w-[min(720px,calc(100vw-32px))]" : "w-[min(520px,calc(100vw-32px))]",
          )}
        >
          <div className="flex items-start justify-between gap-4">
            <div className="flex flex-col gap-1">
              <RDialog.Title className="text-lg font-semibold">{title}</RDialog.Title>
              {description ? (
                <RDialog.Description className="text-sm text-muted">{description}</RDialog.Description>
              ) : (
                <RDialog.Description className="sr-only">{title}</RDialog.Description>
              )}
            </div>
            <RDialog.Close asChild>
              <IconButton label={t("关闭")}>
                <IconClose size={16} />
              </IconButton>
            </RDialog.Close>
          </div>
          {children}
        </RDialog.Content>
      </RDialog.Portal>
    </RDialog.Root>
  );
}
