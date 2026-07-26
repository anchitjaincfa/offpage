import type { ComponentProps } from "react";
import { ChevronDown } from "lucide-react";

import { cn } from "@/lib/utils";
import { fieldBaseClasses } from "./input";

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface SelectProps extends ComponentProps<"select"> {
  /** Convenience: render options from data instead of children. */
  options?: readonly SelectOption[];
  /** Placeholder rendered as a disabled first option. */
  placeholder?: string;
  /** Extra classes for the positioning wrapper. */
  wrapperClassName?: string;
}

export function Select({
  className,
  wrapperClassName,
  options,
  placeholder,
  children,
  ...props
}: SelectProps) {
  return (
    <div className={cn("relative w-full", wrapperClassName)}>
      <select
        className={cn(
          fieldBaseClasses,
          "h-9 cursor-pointer appearance-none py-1.5 pr-9 pl-3",
          className,
        )}
        {...props}
      >
        {placeholder ? (
          <option value="" disabled>
            {placeholder}
          </option>
        ) : null}
        {options?.map((option) => (
          <option
            key={option.value}
            value={option.value}
            disabled={option.disabled}
          >
            {option.label}
          </option>
        ))}
        {children}
      </select>
      <ChevronDown
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-muted-foreground"
      />
    </div>
  );
}
