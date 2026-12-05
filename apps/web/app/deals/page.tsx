"use client";

import { useId, useMemo, useRef, useState, type FormEvent } from "react";
import { Button, Input, Textarea, cn } from "@repo/ui";
import { Eye, EyeOff, Plus, Tag, Trash2 } from "lucide-react";
import { trpc } from "../../lib/trpcClient";
import { Sheet, SheetConfirm } from "../components/Sheet";
import { describeDealPeriod } from "../shopping-list/components/shopping-list-deals";

type WatchItem = { name: string; note: string | null; active: boolean };

type DealWatchUpdateInput = {
  name: string;
  newName?: string;
  note?: string | null;
  active?: boolean;
};

type CurrentDeal = {
  name: string;
  store: string;
  price: string;
  validFrom: string | null;
  validTo: string;
};

const key = (name: string) => name.trim().toLowerCase();

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback;
}

/**
 * The products the household wants to hear about when they are on offer.
 * The eye pauses one without forgetting it: bought a pile of coffee on
 * offer, switch coffee off until the cupboard is empty again.
 */
export default function DealsPage() {
  const utils = trpc.useUtils();
  const watchQuery = trpc.deal.watchList.useQuery();
  const dealsQuery = trpc.deal.list.useQuery();

  const [newName, setNewName] = useState("");
  const [addError, setAddError] = useState<string | null>(null);
  const [editing, setEditing] = useState<WatchItem | null>(null);

  const items: WatchItem[] = watchQuery.data ?? [];
  const activeCount = items.filter((item) => item.active).length;

  const dealsByName = useMemo(() => {
    const map = new Map<string, CurrentDeal>();
    for (const deal of dealsQuery.data ?? []) map.set(key(deal.name), deal);
    return map;
  }, [dealsQuery.data]);

  const addMutation = trpc.deal.watchSet.useMutation({
    onSuccess: () => {
      setNewName("");
      setAddError(null);
    },
    onError: (error) =>
      setAddError(errorMessage(error, "Kunne ikke legge til varen")),
    onSettled: () => utils.deal.watchList.invalidate(),
  });

  // The eye flips at once. Updates for one item go to the server one at a
  // time, and only the latest choice counts: a quick off-on cannot land in
  // the wrong order and leave the item paused.
  const toggleMutation = trpc.deal.watchUpdate.useMutation();
  const toggles = useRef(new Map<string, { want: boolean }>());

  const setActive = (name: string, active: boolean) => {
    void utils.deal.watchList.cancel();
    utils.deal.watchList.setData(undefined, (list) =>
      list?.map((item) =>
        key(item.name) === key(name) ? { ...item, active } : item,
      ),
    );

    const pending = toggles.current.get(key(name));
    if (pending) {
      pending.want = active;
      return;
    }
    const entry = { want: active };
    toggles.current.set(key(name), entry);
    void (async () => {
      let sent: boolean | undefined;
      try {
        while (sent !== entry.want) {
          sent = entry.want;
          await toggleMutation.mutateAsync({ name, active: sent });
        }
      } catch {
        // The reload below puts the list back to what the server has.
      } finally {
        toggles.current.delete(key(name));
        if (toggles.current.size === 0) {
          await utils.deal.watchList.invalidate();
        }
      }
    })();
  };

  const submitNew = (event: FormEvent) => {
    event.preventDefault();
    const name = newName.trim();
    if (!name) return;
    const existing = items.find((item) => key(item.name) === key(name));
    if (existing) {
      // Already there: adding it again means "watch it", so switch it on.
      if (!existing.active) {
        setActive(existing.name, true);
      }
      setNewName("");
      setAddError(null);
      return;
    }
    addMutation.mutate({ items: [{ name, active: true }] });
  };

  return (
    <div className="mx-auto max-w-xl space-y-5">
      <div>
        <h1 className="text-xl font-bold">Tilbudsvarsler</h1>
        <p className="text-sm text-muted-foreground">
          {watchQuery.isLoading
            ? "Laster…"
            : items.length === 0
              ? "Varer du vil ha beskjed om når de er på tilbud."
              : `${activeCount} følges${
                  items.length > activeCount
                    ? ` · ${items.length - activeCount} på pause`
                    : ""
                }`}
        </p>
      </div>

      <form onSubmit={submitNew} className="flex gap-2">
        <Input
          value={newName}
          onChange={(event) => {
            setNewName(event.target.value);
            setAddError(null);
          }}
          placeholder="Legg til vare, f.eks. Kaffe"
          aria-label="Ny vare å følge med på"
          className="h-11 flex-1 rounded-xl text-base"
          autoComplete="off"
          autoCapitalize="sentences"
          enterKeyHint="done"
          maxLength={120}
        />
        <Button
          type="submit"
          className="h-11 rounded-xl px-4"
          disabled={!newName.trim() || addMutation.isPending}
        >
          <Plus className="size-4" aria-hidden="true" />
          <span className="max-sm:sr-only">Legg til</span>
        </Button>
      </form>
      {addError ? (
        <p className="-mt-3 text-sm text-destructive" role="alert">
          {addError}
        </p>
      ) : null}

      {watchQuery.isError ? (
        <p className="py-8 text-center text-sm text-destructive">
          Kunne ikke hente tilbudsvarslene.
        </p>
      ) : watchQuery.isLoading ? null : items.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted-foreground">
          Ingen varer ennå. Legg til det du kjøper ofte og gjerne vil ha på
          tilbud.
        </p>
      ) : (
        <ul className="divide-y divide-border/50 overflow-hidden rounded-2xl border border-border/60 bg-card">
          {items.map((item) => (
            <WatchRow
              key={item.name}
              item={item}
              deal={dealsByName.get(key(item.name))}
              onToggle={() => setActive(item.name, !item.active)}
              onOpen={() => setEditing(item)}
            />
          ))}
        </ul>
      )}

      {items.length > 0 ? (
        <p className="px-1 text-xs text-muted-foreground">
          Trykk på øyet for å sette en vare på pause, f.eks. når du har
          handlet inn nok på tilbud. Trykk på navnet for å endre den.
        </p>
      ) : null}

      <WatchItemSheet
        item={editing}
        existingNames={items.map((item) => item.name)}
        onClose={() => setEditing(null)}
      />
    </div>
  );
}

function WatchRow({
  item,
  deal,
  onToggle,
  onOpen,
}: {
  item: WatchItem;
  deal: CurrentDeal | undefined;
  onToggle: () => void;
  onOpen: () => void;
}) {
  const EyeIcon = item.active ? Eye : EyeOff;
  return (
    <li className="flex items-stretch">
      <button
        type="button"
        onClick={onOpen}
        className="flex min-h-14 min-w-0 flex-1 flex-col justify-center gap-0.5 py-2.5 pl-4 pr-2 text-left outline-none active:bg-foreground/5 focus-visible:bg-foreground/5"
      >
        <span
          className={cn(
            "truncate font-medium",
            !item.active && "text-muted-foreground",
          )}
        >
          {item.name}
        </span>
        {item.note ? (
          <span
            className={cn(
              "line-clamp-2 text-sm text-muted-foreground",
              !item.active && "opacity-70",
            )}
          >
            {item.note}
          </span>
        ) : null}
        {deal ? (
          <span className="mt-0.5 inline-flex items-center gap-1 self-start rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-900 dark:bg-amber-500/20 dark:text-amber-200">
            <Tag className="size-3" aria-hidden="true" />
            {deal.store} {deal.price} · {describeDealPeriod(deal)}
          </span>
        ) : null}
      </button>
      <button
        type="button"
        onClick={onToggle}
        aria-pressed={item.active}
        aria-label={
          item.active
            ? `Sett ${item.name} på pause`
            : `Følg med på ${item.name} igjen`
        }
        className={cn(
          "flex w-16 shrink-0 items-center justify-center outline-none transition-colors focus-visible:bg-foreground/5 active:bg-foreground/10",
          item.active ? "text-primary" : "text-muted-foreground/50",
        )}
      >
        <EyeIcon className="size-6" aria-hidden="true" />
      </button>
    </li>
  );
}

function WatchItemSheet({
  item,
  existingNames,
  onClose,
}: {
  item: WatchItem | null;
  existingNames: string[];
  onClose: () => void;
}) {
  const utils = trpc.useUtils();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const removeMutation = trpc.deal.watchRemove.useMutation({
    onSuccess: () => close(),
    onError: (err) =>
      setDeleteError(errorMessage(err, "Kunne ikke fjerne varen")),
    onSettled: () => utils.deal.watchList.invalidate(),
  });
  const updateMutation = trpc.deal.watchUpdate.useMutation({
    onSuccess: () => close(),
    onError: (err) => setSaveError(errorMessage(err, "Kunne ikke lagre")),
    onSettled: () => utils.deal.watchList.invalidate(),
  });
  // One write at a time: a second save (or a delete) while the first is on
  // its way could land first and be overwritten by the older one.
  const busy = updateMutation.isPending || removeMutation.isPending;

  function close() {
    setConfirmDelete(false);
    setDeleteError(null);
    setSaveError(null);
    onClose();
  }

  // Remount per item so the form starts from that item's values.
  return (
    <Sheet
      open={item != null}
      onClose={close}
      variant="bottom"
      title="Endre vare"
      description="Endre navn, notat eller om varen følges."
      overlay={
        confirmDelete && item ? (
          <SheetConfirm
            title={`Fjerne «${item.name}»?`}
            cancelLabel="Avbryt"
            confirmLabel="Fjern"
            onCancel={() => setConfirmDelete(false)}
            onConfirm={() => {
              setConfirmDelete(false);
              if (!busy) removeMutation.mutate({ names: [item.name] });
            }}
          />
        ) : null
      }
      action={
        <Button
          type="submit"
          form="watch-item-form"
          className="h-10 rounded-full px-5"
          disabled={busy}
        >
          {updateMutation.isPending ? "Lagrer…" : "Lagre"}
        </Button>
      }
    >
      {item ? (
        <WatchItemForm
          key={item.name}
          item={item}
          existingNames={existingNames}
          busy={busy}
          serverError={saveError ?? deleteError}
          onSave={(input) => {
            if (busy) return;
            setSaveError(null);
            updateMutation.mutate(input);
          }}
          onRequestDelete={() => {
            setDeleteError(null);
            setConfirmDelete(true);
          }}
        />
      ) : null}
    </Sheet>
  );
}

function WatchItemForm({
  item,
  existingNames,
  busy,
  serverError,
  onSave,
  onRequestDelete,
}: {
  item: WatchItem;
  existingNames: string[];
  busy: boolean;
  serverError: string | null;
  onSave: (input: DealWatchUpdateInput) => void;
  onRequestDelete: () => void;
}) {
  const formId = useId();
  const nameRef = useRef<HTMLInputElement | null>(null);
  const [name, setName] = useState(item.name);
  const [note, setNote] = useState(item.note ?? "");
  const [active, setActive] = useState(item.active);
  const [error, setError] = useState<string | null>(null);

  const save = (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const trimmed = name.trim();
    if (!trimmed) {
      setError("Varen må ha et navn");
      nameRef.current?.focus();
      return;
    }
    if (
      key(trimmed) !== key(item.name) &&
      existingNames.some((other) => key(other) === key(trimmed))
    ) {
      setError(`«${trimmed}» står allerede i listen`);
      return;
    }
    onSave({
      name: item.name,
      newName: trimmed !== item.name ? trimmed : undefined,
      note: note.trim() === (item.note ?? "") ? undefined : note.trim() || null,
      active: active !== item.active ? active : undefined,
    });
  };

  const EyeIcon = active ? Eye : EyeOff;

  return (
    <form id="watch-item-form" onSubmit={save} className="space-y-5" noValidate>
      <div className="space-y-1.5">
        <label htmlFor={`${formId}-name`} className="text-sm font-medium">
          Vare
        </label>
        <Input
          ref={nameRef}
          id={`${formId}-name`}
          value={name}
          onChange={(event) => {
            setName(event.target.value);
            setError(null);
          }}
          className="h-11 rounded-xl text-base"
          autoComplete="off"
          autoCapitalize="sentences"
          maxLength={120}
        />
      </div>

      <div className="space-y-1.5">
        <label htmlFor={`${formId}-note`} className="text-sm font-medium">
          Notat
        </label>
        <Textarea
          id={`${formId}-note`}
          value={note}
          onChange={(event) => setNote(event.target.value)}
          placeholder="Merke, størrelse eller hva som er en god pris, f.eks. «Evergood, under 45 kr for 250 g»"
          className="min-h-20 rounded-xl text-base"
          maxLength={300}
        />
      </div>

      <button
        type="button"
        onClick={() => setActive((value) => !value)}
        aria-pressed={active}
        className="flex min-h-14 w-full items-center gap-3 rounded-xl border border-border/60 px-4 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/60 active:bg-foreground/5"
      >
        <EyeIcon
          className={cn(
            "size-6 shrink-0",
            active ? "text-primary" : "text-muted-foreground/60",
          )}
          aria-hidden="true"
        />
        <span className="flex-1">
          <span className="block font-medium">
            {active ? "Følger med på tilbud" : "På pause"}
          </span>
          <span className="block text-sm text-muted-foreground">
            {active
              ? "Trykk for å sette på pause"
              : "Trykk for å følge med igjen"}
          </span>
        </span>
      </button>

      {error || serverError ? (
        <p className="text-sm text-destructive" role="alert">
          {error ?? serverError}
        </p>
      ) : null}

      <button
        type="button"
        onClick={onRequestDelete}
        disabled={busy}
        className="flex h-11 w-full items-center justify-center gap-2 rounded-xl text-sm font-medium text-destructive outline-none disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-ring/60 active:bg-destructive/10"
      >
        <Trash2 className="size-4" aria-hidden="true" />
        Fjern fra tilbudsvarsler
      </button>
    </form>
  );
}
