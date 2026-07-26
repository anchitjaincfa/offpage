"use client";

import {
  createContext,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  type ComponentProps,
  type MouseEvent,
} from "react";
import { X } from "lucide-react";

import { cn } from "@/lib/utils";

/**
 * Dependency-free modal built on the native `<dialog>` element, so focus
 * trapping, the top layer, inert background and Esc handling come from the
 * browser rather than from a library.
 */

interface DialogContextValue {
  titleId: string;
  descriptionId: string;
  close: () => void;
}

const DialogContext = createContext<DialogContextValue | null>(null);

function useDialogContext(component: string): DialogContextValue {
  const context = useContext(DialogContext);
  if (!context) {
    throw new Error(`<${component}> must be rendered inside <Dialog>.`);
  }
  return context;
}

export interface DialogProps
  extends Omit<
    ComponentProps<"dialog">,
    "open" | "onClose" | "onCancel" | "ref"
  > {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Clicking the backdrop dismisses the dialog. Default: true. */
  dismissible?: boolean;
  /** Max width of the panel. Default: "md". */
  size?: "sm" | "md" | "lg" | "xl";
}

const dialogSizes = {
  sm: "max-w-sm",
  md: "max-w-lg",
  lg: "max-w-2xl",
  xl: "max-w-4xl",
} as const;

export function Dialog({
  open,
  onOpenChange,
  dismissible = true,
  size = "md",
  className,
  children,
  ...props
}: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const baseId = useId();

  useEffect(() => {
    const element = ref.current;
    if (!element || typeof element.showModal !== "function") return;

    if (open && !element.open) {
      element.showModal();
    } else if (!open && element.open) {
      element.close();
    }
  }, [open]);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;

    const handleClose = () => onOpenChange(false);
    const handleCancel = (event: Event) => {
      if (!dismissible) {
        event.preventDefault();
        return;
      }
      onOpenChange(false);
    };

    element.addEventListener("close", handleClose);
    element.addEventListener("cancel", handleCancel);
    return () => {
      element.removeEventListener("close", handleClose);
      element.removeEventListener("cancel", handleCancel);
    };
  }, [dismissible, onOpenChange]);

  const context = useMemo<DialogContextValue>(
    () => ({
      titleId: `${baseId}-title`,
      descriptionId: `${baseId}-description`,
      close: () => onOpenChange(false),
    }),
    [baseId, onOpenChange],
  );

  const handleBackdropClick = (event: MouseEvent<HTMLDialogElement>) => {
    if (!dismissible) return;
    // A click that lands on the <dialog> itself (not on the panel) is a
    // backdrop click, because the panel fills the element's content box.
    if (event.target === event.currentTarget) onOpenChange(false);
  };

  return (
    <DialogContext.Provider value={context}>
      <dialog
        ref={ref}
        aria-labelledby={context.titleId}
        aria-describedby={context.descriptionId}
        onClick={handleBackdropClick}
        className={cn(
          "m-auto w-[calc(100vw-2rem)] rounded-xl border border-border bg-surface p-0 text-foreground shadow-pop",
          "backdrop:bg-overlay backdrop:backdrop-blur-[2px]",
          dialogSizes[size],
          className,
        )}
        {...props}
      >
        <div className="relative flex max-h-[85vh] flex-col overflow-y-auto">
          {children}
        </div>
      </dialog>
    </DialogContext.Provider>
  );
}

export function DialogHeader({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "flex flex-col gap-1.5 border-b border-border px-5 py-4",
        className,
      )}
      {...props}
    />
  );
}

export function DialogTitle({ className, ...props }: ComponentProps<"h2">) {
  const { titleId } = useDialogContext("DialogTitle");
  return (
    <h2
      id={titleId}
      className={cn("text-base font-semibold tracking-tight", className)}
      {...props}
    />
  );
}

export function DialogDescription({
  className,
  ...props
}: ComponentProps<"p">) {
  const { descriptionId } = useDialogContext("DialogDescription");
  return (
    <p
      id={descriptionId}
      className={cn("text-sm text-muted-foreground", className)}
      {...props}
    />
  );
}

export function DialogBody({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("px-5 py-4", className)} {...props} />;
}

export function DialogFooter({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "flex flex-col-reverse gap-2 border-t border-border px-5 py-4 sm:flex-row sm:justify-end",
        className,
      )}
      {...props}
    />
  );
}

export function DialogClose({
  className,
  onClick,
  ...props
}: ComponentProps<"button">) {
  const { close } = useDialogContext("DialogClose");
  return (
    <button
      type="button"
      aria-label="Close dialog"
      onClick={(event) => {
        close();
        onClick?.(event);
      }}
      className={cn(
        "absolute top-3.5 right-3.5 inline-flex size-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-surface-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 outline-none",
        className,
      )}
      {...props}
    >
      <X aria-hidden="true" className="size-4" />
    </button>
  );
}
