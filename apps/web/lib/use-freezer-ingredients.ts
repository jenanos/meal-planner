"use client";

import { useCallback, useMemo, useRef } from "react";
import { trpc } from "./trpcClient";
import type { RouterOutputs } from "./trpcTypes";

export type FreezerIngredient = RouterOutputs["freezer"]["ingredientList"][number];

/**
 * The household's frozen ingredients, and a way to put some in or take some
 * out. Counts change on screen at once; the list is fetched again once the
 * last of a burst of taps has reached the server, so quick taps do not make
 * the number jump back and forth.
 */
export function useFreezerIngredients(options: { enabled?: boolean } = {}) {
  const utils = trpc.useUtils();
  const query = trpc.freezer.ingredientList.useQuery(undefined, {
    enabled: options.enabled ?? true,
  });
  const pending = useRef(0);

  const settle = useCallback(() => {
    pending.current = Math.max(0, pending.current - 1);
    if (pending.current === 0) {
      void utils.freezer.ingredientList.invalidate();
      void utils.freezer.recipeMatches.invalidate();
      void utils.planner.shoppingList.invalidate();
    }
  }, [utils]);

  const adjustMutation = trpc.freezer.ingredientAdjust.useMutation({
    onSettled: settle,
  });
  const setMutation = trpc.freezer.ingredientSet.useMutation({
    onSettled: settle,
  });

  const byIngredientId = useMemo(() => {
    const map = new Map<string, FreezerIngredient>();
    for (const item of query.data ?? []) map.set(item.ingredientId, item);
    return map;
  }, [query.data]);

  /** Put `delta` in (positive) or take `-delta` out (negative). */
  const adjust = useCallback(
    (ingredient: { id: string; name: string; unit?: string | null; category?: string }, delta: number) => {
      if (delta === 0) return;
      pending.current += 1;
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
      adjustMutation.mutate({ ingredientId: ingredient.id, delta });
    },
    [adjustMutation, utils],
  );

  /** Set the count (0 removes) and, optionally, the note and dates. */
  const set = useCallback(
    (input: {
      ingredientId: string;
      quantity: number;
      note?: string | null;
      frozenAt?: string;
      expiresAt?: string | null;
    }) => {
      pending.current += 1;
      void utils.freezer.ingredientList.cancel();
      utils.freezer.ingredientList.setData(undefined, (old) =>
        (old ?? []).flatMap((item) => {
          if (item.ingredientId !== input.ingredientId) return [item];
          if (input.quantity <= 0) return [];
          return [
            {
              ...item,
              quantity: input.quantity,
              ...(input.note !== undefined ? { note: input.note || null } : {}),
              ...(input.frozenAt ? { frozenAt: input.frozenAt } : {}),
              ...(input.expiresAt !== undefined ? { expiresAt: input.expiresAt } : {}),
            },
          ];
        }),
      );
      setMutation.mutate(input);
    },
    [setMutation, utils],
  );

  return {
    items: query.data ?? [],
    byIngredientId,
    isLoading: query.isLoading,
    error: query.error,
    adjust,
    set,
  };
}
