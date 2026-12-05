"use client";

import { Minus, Plus, Snowflake } from "lucide-react";
import { cn } from "@repo/ui";

type FreezerStepperProps = {
  /** What is counted, for the screen-reader labels. */
  name: string;
  /** Whole pieces or packs in the freezer; 0 when there are none. */
  count: number;
  onChange: (_delta: number) => void;
  className?: string;
};

/**
 * A small freezer counter for a list row: just a snowflake with a plus while
 * the freezer holds none, then minus, count and plus.
 */
export function FreezerStepper({ name, count, onChange, className }: FreezerStepperProps) {
  if (count <= 0) {
    return (
      <button
        type="button"
        className={cn(
          "relative inline-flex size-10 shrink-0 items-center justify-center rounded-full text-muted-foreground/70 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/60 active:bg-cyan-100 md:hover:bg-cyan-50 md:hover:text-cyan-700",
          className,
        )}
        aria-label={`Legg ${name} i fryseren`}
        title="Legg i fryseren"
        onClick={() => onChange(1)}
      >
        <Snowflake className="size-[1.15rem]" aria-hidden="true" />
        <Plus
          className="absolute right-1.5 top-1.5 size-3 rounded-full bg-background stroke-[3]"
          aria-hidden="true"
        />
      </button>
    );
  }

  return (
    <div
      role="group"
      aria-label={`${name} i fryseren`}
      className={cn(
        "inline-flex h-10 shrink-0 items-center rounded-full border border-cyan-200 bg-cyan-50 text-cyan-800",
        className,
      )}
    >
      <button
        type="button"
        className="inline-flex size-10 items-center justify-center rounded-full outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/60 active:bg-cyan-200/70 md:hover:bg-cyan-100"
        aria-label={count === 1 ? `Ta ${name} ut av fryseren` : `Ta én ${name} ut av fryseren`}
        onClick={() => onChange(-1)}
      >
        <Minus className="size-4" aria-hidden="true" />
      </button>
      <span className="inline-flex min-w-[2.25rem] items-center justify-center gap-0.5 text-sm font-semibold tabular-nums">
        <Snowflake className="size-3.5" aria-hidden="true" />
        <span aria-live="polite" aria-label={`${count} i fryseren`}>
          {count}
        </span>
      </span>
      <button
        type="button"
        className="inline-flex size-10 items-center justify-center rounded-full outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/60 active:bg-cyan-200/70 md:hover:bg-cyan-100"
        aria-label={`Legg én ${name} til i fryseren`}
        onClick={() => onChange(1)}
      >
        <Plus className="size-4" aria-hidden="true" />
      </button>
    </div>
  );
}
