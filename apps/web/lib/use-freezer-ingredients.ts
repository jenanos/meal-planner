"use client";

import { useCallback, useMemo, useState } from "react";
import { trpc } from "./trpcClient";
import type { RouterOutputs } from "./trpcTypes";

export type FreezerIngredient = RouterOutputs["freezer"]["ingredientList"][number];

type IngredientRef = { id: string; name: string; unit?: string | null; category?: string };

// Shared by every component on the page (the list rows and the sheet), so
// the changes to one ingredient reach the server one at a time, in the order
// they were tapped: "add, then take out" must never arrive the other way
// round and leave a pack behind.
const queues = new Map<string, Promise<unknown>>();
let pending = 0;

function enqueue<T>(ingredientId: string, run: () => Promise<T>): Promise<T> {
  const previous = queues.get(ingredientId) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(run);
  queues.set(ingredientId, next);
  void next
    .catch(() => undefined)
    .finally(() => {
      if (queues.get(ingredientId) === next) queues.delete(ingredientId);
    });
  return next;
}

/**
 * The household's frozen ingredients, and a way to put some in or take some
 * out. Counts change on screen at once; the list is fetched again once the
 * last queued change has reached the server, so quick taps do not make the
 * number jump back and forth, and a failed change is replaced by what the
 * server really holds.
 */
export function useFreezerIngredients(options: { enabled?: boolean } = {}) {
  const utils = trpc.useUtils();
  const query = trpc.freezer.ingredientList.useQuery(undefined, {
    enabled: options.enabled ?? true,
  });
  const adjustMutation = trpc.freezer.ingredientAdjust.useMutation();
  const setMutation = trpc.freezer.ingredientSet.useMutation();
  const [error, setError] = useState<string | null>(null);

  const run = useCallback(
    async <T,>(ingredientId: string, write: () => Promise<T>): Promise<T> => {
      pending += 1;
      setError(null);
      try {
        return await enqueue(ingredientId, write);
      } catch (cause) {
        setError("Kunne ikke oppdatere fryseren. Viser det som faktisk er lagret.");
        throw cause;
      } finally {
        pending -= 1;
        if (pending === 0) {
          void utils.freezer.ingredientList.invalidate();
          void utils.freezer.recipeMatches.invalidate();
          void utils.planner.shoppingList.invalidate();
        }
      }
    },
    [utils],
  );

  const byIngredientId = useMemo(() => {
    const map = new Map<string, FreezerIngredient>();
    for (const item of query.data ?? []) map.set(item.ingredientId, item);
    return map;
  }, [query.data]);

  /** Put `delta` in (positive) or take `-delta` out (negative). */
  const adjust = useCallback(
    (ingredient: IngredientRef, delta: number) => {
      if (delta === 0) return;
      void utils.freezer.ingredientList.cancel();
      utils.freezer.ingredientList.setData(undefined, (old) => {
        const list = [...(old ?? [])];
        const index = list.findIndex((item) => item.ingredientId === ingredient.id);
        if (index === -1) {
          if (delta < 0) return list;
          list.push({
            id: `pending-${ingredient.id}`,
            ingredientId: ingredient.id,
            name: ingredient.name,
            unit: ingredient.unit ?? null,
            category: (ingredient.category ?? "ANNET") as FreezerIngredient["category"],
            quantity: delta,
            note: null,
            frozenAt: new Date().toISOString(),
            expiresAt: null,
          });
          return list.sort((a, b) => a.name.localeCompare(b.name, "nb", { sensitivity: "base" }));
        }
        const quantity = list[index]!.quantity + delta;
        if (quantity <= 0) list.splice(index, 1);
        else list[index] = { ...list[index]!, quantity };
        return list;
      });
      run(ingredient.id, () =>
        adjustMutation.mutateAsync({ ingredientId: ingredient.id, delta }),
      ).catch(() => undefined);
    },
    [adjustMutation, run, utils],
  );

  /**
   * Change the note and/or dates of stock that is in the freezer; with
   * `quantity`, set the count too (0 removes it). Without it the count is
   * left alone, so a tap on the stepper is never undone by a note being
   * saved. Resolves once the server has the change, and rejects if it failed.
   */
  const set = useCallback(
    async (input: {
      ingredientId: string;
      quantity?: number;
      note?: string | null;
      frozenAt?: string;
      expiresAt?: string | null;
    }) => {
      void utils.freezer.ingredientList.cancel();
      utils.freezer.ingredientList.setData(undefined, (old) =>
        (old ?? []).flatMap((item) => {
          if (item.ingredientId !== input.ingredientId) return [item];
          if (input.quantity !== undefined && input.quantity <= 0) return [];
          return [
            {
              ...item,
              ...(input.quantity !== undefined ? { quantity: input.quantity } : {}),
              ...(input.note !== undefined ? { note: input.note || null } : {}),
              ...(input.frozenAt ? { frozenAt: input.frozenAt } : {}),
              ...(input.expiresAt !== undefined ? { expiresAt: input.expiresAt } : {}),
            },
          ];
        }),
      );
      await run(input.ingredientId, () => setMutation.mutateAsync(input));
    },
    [run, setMutation, utils],
  );

  return {
    items: query.data ?? [],
    byIngredientId,
    isLoading: query.isLoading,
    loadError: query.error,
    /** The last change that did not reach the server, for showing to the user. */
    error,
    dismissError: () => setError(null),
    adjust,
    set,
  };
}
