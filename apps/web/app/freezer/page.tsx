"use client";

import { useEffect, useId, useMemo, useState } from "react";
import { trpc } from "../../lib/trpcClient";
import { Button, Input, ScrollArea, cn } from "@repo/ui";
import { Snowflake } from "lucide-react";
import { ingredientCategoryLabel } from "../../lib/shopping";
import {
  useFreezerIngredients,
  type FreezerIngredient,
} from "../../lib/use-freezer-ingredients";
import { CategoryEmoji } from "../components/CategoryEmoji";
import { FreezerStepper } from "../components/FreezerStepper";

type FreezerListItem = {
  id: string;
  recipeId: string;
  recipeName: string;
  recipeCategory: string;
  quantity: number;
  frozenAt: string;
  expiresAt: string;
};

function formatDate(iso: string) {
  return new Date(iso).toLocaleDateString("nb-NO", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

function toInputDate(iso: string) {
  return iso.slice(0, 10);
}

/** The calendar day an ISO time falls on here, as `YYYY-MM-DD`, matching formatDate. */
function toLocalInputDate(iso: string) {
  const date = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Local midnight of a `YYYY-MM-DD` day, as ISO, so it reads back as the same day. */
function fromLocalInputDate(value: string) {
  const [year, month, day] = value.split("-").map(Number);
  return new Date(year!, month! - 1, day!).toISOString();
}

function isExpired(expiresAt: string) {
  return new Date(expiresAt) < new Date();
}

function isExpiringSoon(expiresAt: string) {
  const twoWeeks = new Date();
  twoWeeks.setDate(twoWeeks.getDate() + 14);
  return new Date(expiresAt) < twoWeeks && !isExpired(expiresAt);
}

export default function FreezerPage() {
  const utils = trpc.useUtils();
  const freezerQuery = trpc.freezer.list.useQuery();
  const incrementMutation = trpc.freezer.increment.useMutation({
    onSuccess: () => utils.freezer.list.invalidate(),
  });
  const decrementMutation = trpc.freezer.decrement.useMutation({
    onSuccess: () => utils.freezer.list.invalidate(),
  });
  const removeMutation = trpc.freezer.remove.useMutation({
    onSuccess: () => utils.freezer.list.invalidate(),
  });
  const updateDatesMutation = trpc.freezer.updateDates.useMutation({
    onSuccess: () => utils.freezer.list.invalidate(),
  });

  const freezerIngredients = useFreezerIngredients();
  const [showAddDialog, setShowAddDialog] = useState(false);
  const [editingDatesFor, setEditingDatesFor] = useState<string | null>(null);

  const items: FreezerListItem[] = freezerQuery.data ?? [];
  const totalPortions = useMemo(
    () => items.reduce((sum, item) => sum + item.quantity, 0),
    [items],
  );

  const expiredCount = useMemo(
    () => items.filter((i) => isExpired(i.expiresAt)).length,
    [items],
  );

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-bold">Fryseren</h1>
          <p className="text-sm text-muted-foreground">
            {items.length} oppskrifter, {totalPortions} porsjoner
            {freezerIngredients.items.length > 0 &&
              `, ${freezerIngredients.items.length} ${freezerIngredients.items.length === 1 ? "ingrediens" : "ingredienser"}`}
            {expiredCount > 0 && (
              <span className="text-red-600 ml-2">
                ({expiredCount} utgått)
              </span>
            )}
          </p>
        </div>
        <Button onClick={() => setShowAddDialog(true)}>Legg til</Button>
      </div>

      <h2 className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">
        Middager
      </h2>
      {freezerQuery.isLoading ? (
        <p className="text-center text-muted-foreground py-8">
          Laster fryserinnhold...
        </p>
      ) : items.length === 0 ? (
        <p className="text-center text-muted-foreground py-4">
          Ingen middager i fryseren. Trykk &quot;Legg til&quot; for å legge til måltider.
        </p>
      ) : (
        <div className="space-y-2">
          {items.map((item) => {
            const expired = isExpired(item.expiresAt);
            const expiringSoon = isExpiringSoon(item.expiresAt);

            return (
              <div
                key={item.recipeId}
                className={`rounded-lg border p-3 bg-card ${expired ? "border-red-300 bg-red-50/50" : expiringSoon ? "border-amber-300 bg-amber-50/50" : ""}`}
              >
                <div className="flex items-center gap-3">
                  <CategoryEmoji category={item.recipeCategory as any} />
                  <div className="flex-1 min-w-0">
                    <div className="font-medium truncate">{item.recipeName}</div>
                    <div className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
                      <span>Frosset: {formatDate(item.frozenAt)}</span>
                      <span className={expired ? "text-red-600 font-medium" : expiringSoon ? "text-amber-600 font-medium" : ""}>
                        Utløper: {formatDate(item.expiresAt)}
                        {expired && " (utgått)"}
                        {expiringSoon && " (snart)"}
                      </span>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-8 w-8 p-0"
                      aria-label={`Reduser antall ${item.recipeName}`}
                      onClick={() => decrementMutation.mutate({ recipeId: item.recipeId })}
                    >
                      -
                    </Button>
                    <span className="w-8 text-center font-mono text-sm">
                      {item.quantity}
                    </span>
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-8 w-8 p-0"
                      aria-label={`Øk antall ${item.recipeName}`}
                      onClick={() => incrementMutation.mutate({ recipeId: item.recipeId })}
                    >
                      +
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-8 px-2 text-xs"
                      onClick={() =>
                        setEditingDatesFor(
                          editingDatesFor === item.recipeId ? null : item.recipeId,
                        )
                      }
                    >
                      Datoer
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-8 w-8 p-0 text-red-500 hover:text-red-700 hover:bg-red-50"
                      aria-label={`Fjern ${item.recipeName} fra fryseren`}
                      onClick={() => removeMutation.mutate({ recipeId: item.recipeId })}
                    >
                      &times;
                    </Button>
                  </div>
                </div>

                {/* Inline date editor */}
                {editingDatesFor === item.recipeId && (
                  <DateEditor
                    frozenAt={item.frozenAt}
                    expiresAt={item.expiresAt}
                    onSave={(frozenAt, expiresAt) => {
                      updateDatesMutation.mutate({
                        recipeId: item.recipeId,
                        frozenAt: new Date(frozenAt).toISOString(),
                        expiresAt: new Date(expiresAt).toISOString(),
                      });
                      setEditingDatesFor(null);
                    }}
                    onCancel={() => setEditingDatesFor(null)}
                  />
                )}
              </div>
            );
          })}
        </div>
      )}

      <FreezerIngredientSection freezer={freezerIngredients} />

      {showAddDialog && (
        <AddFreezerItemDialog
          existingRecipeIds={new Set(items.map((i) => i.recipeId))}
          existingIngredientIds={new Set(freezerIngredients.byIngredientId.keys())}
          onAdd={(recipeId) => {
            incrementMutation.mutate({ recipeId });
          }}
          onAddIngredient={(ingredient) => freezerIngredients.adjust(ingredient, 1)}
          onClose={() => setShowAddDialog(false)}
        />
      )}
    </div>
  );
}

function DateEditor({
  frozenAt,
  expiresAt,
  onSave,
  onCancel,
}: {
  frozenAt: string;
  expiresAt: string;
  onSave: (frozenAt: string, expiresAt: string) => void;
  onCancel: () => void;
}) {
  const [localFrozen, setLocalFrozen] = useState(toInputDate(frozenAt));
  const [localExpires, setLocalExpires] = useState(toInputDate(expiresAt));

  return (
    <div className="mt-2 flex flex-wrap items-end gap-3 border-t pt-2">
      <div className="space-y-1">
        <label className="text-xs text-muted-foreground">Frosset dato</label>
        <input
          type="date"
          className="rounded border px-2 py-1 text-sm"
          value={localFrozen}
          onChange={(e) => setLocalFrozen(e.target.value)}
        />
      </div>
      <div className="space-y-1">
        <label className="text-xs text-muted-foreground">Utløpsdato</label>
        <input
          type="date"
          className="rounded border px-2 py-1 text-sm"
          value={localExpires}
          onChange={(e) => setLocalExpires(e.target.value)}
        />
      </div>
      <div className="flex gap-2">
        <Button size="sm" onClick={() => onSave(localFrozen, localExpires)}>
          Lagre
        </Button>
        <Button size="sm" variant="ghost" onClick={onCancel}>
          Avbryt
        </Button>
      </div>
    </div>
  );
}

function FreezerIngredientSection({
  freezer,
}: {
  freezer: ReturnType<typeof useFreezerIngredients>;
}) {
  const [editingNoteFor, setEditingNoteFor] = useState<string | null>(null);

  return (
    <section className="space-y-2" aria-labelledby="freezer-ingredients">
      <h2
        id="freezer-ingredients"
        className="text-sm font-semibold uppercase tracking-wider text-muted-foreground"
      >
        Ingredienser
      </h2>
      {freezer.error ? (
        <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
          {freezer.error}
        </p>
      ) : null}
      {freezer.isLoading ? null : freezer.items.length === 0 ? (
        <p className="text-center text-muted-foreground py-4 text-sm">
          Ingen ingredienser i fryseren. Legg inn råvarer som kjøttdeig eller fisk med
          &quot;Legg til&quot;, eller med snøfnugget på ingredienssiden.
        </p>
      ) : (
        <ul className="space-y-2">
          {freezer.items.map((item) => (
            <li key={item.ingredientId} className="rounded-lg border border-cyan-200/70 bg-card p-3">
              <div className="flex items-center gap-3">
                <Snowflake className="size-5 shrink-0 text-cyan-600" aria-hidden="true" />
                <button
                  type="button"
                  className="min-w-0 flex-1 text-left"
                  onClick={() =>
                    setEditingNoteFor(editingNoteFor === item.ingredientId ? null : item.ingredientId)
                  }
                  aria-expanded={editingNoteFor === item.ingredientId}
                >
                  <span className="block truncate font-medium">{item.name}</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {[
                      item.note,
                      ingredientCategoryLabel(item.category),
                      `Frosset ${formatDate(item.frozenAt)}`,
                      item.expiresAt ? `Utløper ${formatDate(item.expiresAt)}` : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </button>
                <FreezerStepper
                  name={item.name}
                  count={item.quantity}
                  onChange={(delta) =>
                    freezer.adjust({ id: item.ingredientId, name: item.name }, delta)
                  }
                />
              </div>
              {editingNoteFor === item.ingredientId && (
                <IngredientDetailsEditor
                  item={item}
                  // Only what was edited is sent, and never the count, so the
                  // stepper's taps are not undone. The editor stays open until
                  // the save has gone through.
                  onSave={(changes) =>
                    freezer
                      .set({ ingredientId: item.ingredientId, ...changes })
                      .then(() => setEditingNoteFor(null))
                  }
                  onRemove={() =>
                    freezer
                      .set({ ingredientId: item.ingredientId, quantity: 0 })
                      .then(() => setEditingNoteFor(null))
                  }
                  onCancel={() => setEditingNoteFor(null)}
                />
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function IngredientDetailsEditor({
  item,
  onSave,
  onRemove,
  onCancel,
}: {
  item: FreezerIngredient;
  onSave: (changes: { note?: string | null; frozenAt?: string; expiresAt?: string | null }) => Promise<unknown>;
  onRemove: () => Promise<unknown>;
  onCancel: () => void;
}) {
  const id = useId();
  const initial = {
    note: item.note ?? "",
    frozenAt: toLocalInputDate(item.frozenAt),
    expiresAt: item.expiresAt ? toLocalInputDate(item.expiresAt) : "",
  };
  const [note, setNote] = useState(initial.note);
  const [frozenAt, setFrozenAt] = useState(initial.frozenAt);
  const [expiresAt, setExpiresAt] = useState(initial.expiresAt);
  const [saving, setSaving] = useState(false);

  const submit = (action: () => Promise<unknown>) => {
    setSaving(true);
    action()
      .catch(() => undefined)
      .finally(() => setSaving(false));
  };

  const save = () => {
    const changes: { note?: string | null; frozenAt?: string; expiresAt?: string | null } = {};
    if (note.trim() !== initial.note) changes.note = note.trim() || null;
    if (frozenAt && frozenAt !== initial.frozenAt) changes.frozenAt = fromLocalInputDate(frozenAt);
    if (expiresAt !== initial.expiresAt) {
      changes.expiresAt = expiresAt ? fromLocalInputDate(expiresAt) : null;
    }
    if (Object.keys(changes).length === 0) {
      onCancel();
      return;
    }
    submit(() => onSave(changes));
  };

  return (
    <div className="mt-2 space-y-2 border-t pt-2">
      <Input
        value={note}
        onChange={(e) => setNote(e.target.value)}
        placeholder="Merknad, f.eks. 400 g pakker"
        maxLength={200}
        aria-label="Merknad"
        className="text-base"
      />
      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-1">
          <label htmlFor={`${id}-frozen`} className="text-xs text-muted-foreground">
            Frosset dato
          </label>
          <input
            id={`${id}-frozen`}
            type="date"
            className="block rounded border px-2 py-1 text-base"
            value={frozenAt}
            onChange={(e) => setFrozenAt(e.target.value)}
          />
        </div>
        <div className="space-y-1">
          <label htmlFor={`${id}-expires`} className="text-xs text-muted-foreground">
            Utløpsdato (valgfri)
          </label>
          <input
            id={`${id}-expires`}
            type="date"
            className="block rounded border px-2 py-1 text-base"
            value={expiresAt}
            onChange={(e) => setExpiresAt(e.target.value)}
          />
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={saving} onClick={save}>
          {saving ? "Lagrer…" : "Lagre"}
        </Button>
        <Button size="sm" variant="ghost" disabled={saving} onClick={onCancel}>
          Avbryt
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={saving}
          className="ml-auto text-red-600 hover:bg-red-50 hover:text-red-700"
          onClick={() => submit(onRemove)}
        >
          Fjern fra fryseren
        </Button>
      </div>
    </div>
  );
}

type AddKind = "recipe" | "ingredient";

function AddFreezerItemDialog({
  existingRecipeIds,
  existingIngredientIds,
  onAdd,
  onAddIngredient,
  onClose,
}: {
  existingRecipeIds: Set<string>;
  existingIngredientIds: Set<string>;
  onAdd: (recipeId: string) => void;
  onAddIngredient: (ingredient: { id: string; name: string; unit?: string | null; category?: string }) => void;
  onClose: () => void;
}) {
  const [kind, setKind] = useState<AddKind>("recipe");
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");

  // Debounce search term with useEffect
  useEffect(() => {
    const timeout = setTimeout(() => setDebouncedSearch(search), 300);
    return () => clearTimeout(timeout);
  }, [search]);

  const recipesQuery = trpc.recipe.list.useQuery(
    {
      search: debouncedSearch || undefined,
      pageSize: 100,
    },
    { enabled: kind === "recipe" },
  );
  const ingredientsQuery = trpc.ingredient.list.useQuery(undefined, {
    enabled: kind === "ingredient",
  });

  const recipes = recipesQuery.data?.items ?? [];
  const ingredients = useMemo(() => {
    const term = search.trim().toLowerCase();
    return (ingredientsQuery.data ?? [])
      .filter((ingredient) => !term || ingredient.name.toLowerCase().includes(term))
      .sort((a, b) => a.name.localeCompare(b.name, "nb", { sensitivity: "base" }))
      .slice(0, 100);
  }, [ingredientsQuery.data, search]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
      <div className="bg-background rounded-lg shadow-xl w-full max-w-md mx-4 flex flex-col max-h-[80vh]">
        <div className="p-4 border-b">
          <h2 className="text-lg font-semibold">Legg til i fryseren</h2>
          <div role="tablist" className="mt-2 grid grid-cols-2 gap-1 rounded-full bg-muted p-1 text-sm">
            {(
              [
                { value: "recipe", label: "Middag" },
                { value: "ingredient", label: "Ingrediens" },
              ] as const
            ).map((tab) => (
              <button
                key={tab.value}
                type="button"
                role="tab"
                aria-selected={kind === tab.value}
                className={cn(
                  "h-9 rounded-full font-medium transition-colors",
                  kind === tab.value
                    ? "bg-background shadow-sm"
                    : "text-muted-foreground hover:text-foreground",
                )}
                onClick={() => setKind(tab.value)}
              >
                {tab.label}
              </button>
            ))}
          </div>
          <Input
            placeholder={kind === "recipe" ? "Søk etter oppskrifter..." : "Søk etter ingredienser..."}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="mt-2"
            autoFocus
          />
        </div>
        <ScrollArea className="flex-1 min-h-0" viewportClassName="[&>div]:block!">
          <div className="p-4 space-y-2">
            {kind === "ingredient" ? (
              ingredientsQuery.isLoading ? (
                <p className="text-center text-muted-foreground py-4">Laster...</p>
              ) : ingredients.length === 0 ? (
                <p className="text-center text-muted-foreground py-4">
                  Ingen ingredienser funnet
                </p>
              ) : (
                ingredients.map((ingredient) => (
                  <button
                    key={ingredient.id}
                    type="button"
                    className="w-full flex items-center gap-3 p-3 rounded-lg bg-accent/50 hover:bg-accent transition-colors text-left"
                    onClick={() => {
                      onAddIngredient(ingredient);
                      onClose();
                    }}
                  >
                    <div className="flex-1 min-w-0">
                      <div className="font-medium truncate">{ingredient.name}</div>
                      <div className="text-xs text-muted-foreground">
                        {ingredientCategoryLabel(ingredient.category)}
                        {existingIngredientIds.has(ingredient.id) && (
                          <span className="text-cyan-600"> · Allerede i fryseren</span>
                        )}
                      </div>
                    </div>
                    <Snowflake className="size-4 shrink-0 text-cyan-600" aria-hidden="true" />
                  </button>
                ))
              )
            ) : recipesQuery.isLoading ? (
              <p className="text-center text-muted-foreground py-4">
                Laster...
              </p>
            ) : recipes.length === 0 ? (
              <p className="text-center text-muted-foreground py-4">
                Ingen oppskrifter funnet
              </p>
            ) : (
              recipes.map((recipe: any) => (
                <button
                  key={recipe.id}
                  type="button"
                  className="w-full flex items-center gap-3 p-3 rounded-lg bg-accent/50 hover:bg-accent transition-colors text-left"
                  onClick={() => {
                    onAdd(recipe.id);
                    onClose();
                  }}
                >
                  <div className="flex-1 min-w-0">
                    <div className="font-medium truncate">{recipe.name}</div>
                    {existingRecipeIds.has(recipe.id) && (
                      <div className="text-xs text-cyan-600">
                        Allerede i fryseren
                      </div>
                    )}
                  </div>
                  {recipe.category && (
                    <CategoryEmoji category={recipe.category as any} />
                  )}
                </button>
              ))
            )}
          </div>
        </ScrollArea>
        <div className="p-4 border-t">
          <Button variant="ghost" className="w-full" onClick={onClose}>
            Avbryt
          </Button>
        </div>
      </div>
    </div>
  );
}
