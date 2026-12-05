"use client";

import { useEffect, useRef } from "react";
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

const roundButton =
  "inline-flex size-10 shrink-0 items-center justify-center rounded-full outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/60";

/**
 * A small freezer counter for a list row: just a snowflake with a plus while
 * the freezer holds none, then minus, count and plus. The plus button is the
 * same element in both states, so keyboard focus stays on it after the
 * first tap, and it takes the focus back when the minus button goes away.
 */
export function FreezerStepper({ name, count, onChange, className }: FreezerStepperProps) {
  const plusRef = useRef<HTMLButtonElement | null>(null);
  const minusRef = useRef<HTMLButtonElement | null>(null);
  const minusHadFocus = useRef(false);
  const stocked = count > 0;

  useEffect(() => {
    if (!stocked && minusHadFocus.current) plusRef.current?.focus();
    minusHadFocus.current = false;
  }, [stocked]);

  return (
    <div
      role="group"
      aria-label={`${name} i fryseren`}
      className={cn(
        "inline-flex h-10 shrink-0 items-center rounded-full",
        stocked && "border border-cyan-200 bg-cyan-50 text-cyan-800",
        className,
      )}
    >
      {stocked ? (
        <>
          <button
            ref={minusRef}
            type="button"
            className={cn(roundButton, "active:bg-cyan-200/70 md:hover:bg-cyan-100")}
            aria-label={count === 1 ? `Ta ${name} ut av fryseren` : `Ta én ${name} ut av fryseren`}
            onClick={() => {
              minusHadFocus.current = document.activeElement === minusRef.current;
              onChange(-1);
            }}
          >
            <Minus className="size-4" aria-hidden="true" />
          </button>
          <span className="inline-flex min-w-[2.25rem] items-center justify-center gap-0.5 text-sm font-semibold tabular-nums">
            <Snowflake className="size-3.5" aria-hidden="true" />
            <span aria-live="polite" aria-label={`${count} i fryseren`}>
              {count}
            </span>
          </span>
        </>
      ) : null}
      <button
        ref={plusRef}
        type="button"
        className={cn(
          roundButton,
          stocked
            ? "active:bg-cyan-200/70 md:hover:bg-cyan-100"
            : "relative text-muted-foreground/70 active:bg-cyan-100 md:hover:bg-cyan-50 md:hover:text-cyan-700",
        )}
        aria-label={stocked ? `Legg én ${name} til i fryseren` : `Legg ${name} i fryseren`}
        title={stocked ? undefined : "Legg i fryseren"}
        onClick={() => onChange(1)}
      >
        {stocked ? (
          <Plus className="size-4" aria-hidden="true" />
        ) : (
          <>
            <Snowflake className="size-[1.15rem]" aria-hidden="true" />
            <Plus
              className="absolute right-1.5 top-1.5 size-3 rounded-full bg-background stroke-[3]"
              aria-hidden="true"
            />
          </>
        )}
      </button>
    </div>
  );
}
