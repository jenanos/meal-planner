import * as z from "zod";
import type { MealsApi } from "../api.js";
import {
  ToolError,
  compact,
  defineTool,
  matchByName,
  toApiDateTime,
  toDateOnly,
  todayIn,
  type ToolContext,
} from "./helpers.js";
import { recipeRefArgs, resolveRecipeId } from "./recipes.js";

type FreezerItem = {
  recipeId: string;
  recipeName: string;
  recipeCategory: string;
  quantity: number;
  frozenAt: string;
  expiresAt: string;
};

type FreezerIngredient = {
  ingredientId: string;
  name: string;
  unit: string | null;
  category: string;
  quantity: number;
  note: string | null;
  frozenAt: string;
  expiresAt: string | null;
};

const ingredientRefArgs = {
  ingredientId: z
    .string()
    .uuid()
    .optional()
    .describe("Ingrediensens ID. Alternativ til name."),
  name: z
    .string()
    .min(1)
    .optional()
    .describe("Ingrediensnavn, f.eks. «Kjøttdeig». Alternativ til ingredientId."),
};

type IngredientRef = { ingredientId?: string; name?: string };

/**
 * Map each reference onto an existing ingredient. Every reference is tried
 * before anything is reported, so the model learns about all unknown or
 * ambiguous names at once and nothing is half-done.
 */
async function resolveIngredients(api: MealsApi, refs: IngredientRef[]) {
  // IDs are checked too: an unknown one would otherwise fail halfway through
  // a batch, after the earlier lines were already written.
  const all = await api.ingredient.list.query();
  const byId = new Map(all.map((ingredient) => [ingredient.id, ingredient]));
  const resolved: { ingredientId: string; name: string | null }[] = [];
  const problems: {
    name?: string;
    ingredientId?: string;
    reason: string;
    candidates?: string[];
  }[] = [];
  for (const ref of refs) {
    if (ref.ingredientId) {
      const known = byId.get(ref.ingredientId);
      if (known) resolved.push({ ingredientId: known.id, name: known.name });
      else problems.push({ ingredientId: ref.ingredientId, reason: "ukjent ingrediens-ID" });
      continue;
    }
    const name = ref.name?.trim();
    if (!name) {
      problems.push({ name: "", reason: "Oppgi name eller ingredientId." });
      continue;
    }
    const { match, candidates } = matchByName(all, name);
    if (match) {
      resolved.push({ ingredientId: match.id, name: match.name });
    } else if (candidates.length === 0) {
      problems.push({ name, reason: "ukjent ingrediens" });
    } else {
      problems.push({
        name,
        reason: "flere ingredienser passer",
        candidates: candidates.slice(0, 10).map((c) => c.name),
      });
    }
  }
  if (problems.length > 0) {
    throw new ToolError(
      "Noen ingredienser kunne ikke slås opp, så ingenting er endret. " +
        "Bruk det eksakte navnet fra candidates, eller opprett nye ingredienser med create-ingredient først.",
      { unresolved: problems },
    );
  }
  return resolved;
}

export function registerFreezerTools(ctx: ToolContext) {
  const { api } = ctx;

  const format = (item: FreezerItem) => {
    const today = todayIn(ctx.timeZone, ctx.now());
    const expiresAt = toDateOnly(item.expiresAt)!;
    const daysUntilExpiry = Math.round(
      (Date.parse(expiresAt) - Date.parse(today)) / 86_400_000,
    );
    return {
      recipeId: item.recipeId,
      recipeName: item.recipeName,
      category: item.recipeCategory,
      portions: item.quantity,
      frozenAt: toDateOnly(item.frozenAt),
      expiresAt,
      daysUntilExpiry,
      expired: daysUntilExpiry < 0,
    };
  };

  const formatIngredient = (item: FreezerIngredient) => {
    const expiresAt = toDateOnly(item.expiresAt);
    const daysUntilExpiry = expiresAt
      ? Math.round(
          (Date.parse(expiresAt) - Date.parse(todayIn(ctx.timeZone, ctx.now()))) /
            86_400_000,
        )
      : undefined;
    return compact({
      ingredientId: item.ingredientId,
      name: item.name,
      count: item.quantity,
      note: item.note ?? undefined,
      category: item.category,
      frozenAt: toDateOnly(item.frozenAt) ?? undefined,
      expiresAt: expiresAt ?? undefined,
      daysUntilExpiry,
      expired: daysUntilExpiry === undefined ? undefined : daysUntilExpiry < 0,
    });
  };

  defineTool(
    ctx,
    "list-freezer",
    {
      title: "Vis fryserbeholdning",
      description:
        "Viser hva husholdningen har i fryseren: porsjoner av ferdige retter (items) – når de ble fryst og når de bør brukes innen – " +
        "og råvarer/ingredienser (ingredients), talt i stk/pakker. " +
        "Porsjoner av retter kan planlegges som FREEZER-dager med set-week-plan-days. " +
        "Oppskrifter som bruker ingrediensene i fryseren finner du med suggest-recipes-from-freezer.",
      kind: "read",
      errorContext: "Kunne ikke hente fryserbeholdning",
      input: {},
    },
    async () => {
      const items = (await api.freezer.list.query()).map(format);
      const ingredients = (await api.freezer.ingredientList.query()).map(
        formatIngredient,
      );
      return {
        count: items.length,
        totalPortions: items.reduce((sum, item) => sum + item.portions, 0),
        items,
        ingredientCount: ingredients.length,
        ingredients,
      };
    },
  );

  defineTool(
    ctx,
    "adjust-freezer-ingredients",
    {
      title: "Legg ingredienser i eller ta dem ut av fryseren",
      description:
        "Legger råvarer i fryseren eller tar dem ut, f.eks. etter handletur: «10 kjøttdeig og 4 laksefileter i fryseren». " +
        "Antall er hele stk/pakker, ikke oppskriftens enhet (g, dl). Positiv delta legger til, negativ tar ut; " +
        "når siste tas ut forsvinner ingrediensen fra fryseren. Ingrediensene må finnes fra før – " +
        "er et navn ukjent eller tvetydig, endres ingenting og du får kandidater tilbake (opprett nye med create-ingredient). " +
        "note (valgfri) erstatter merknaden, f.eks. «400 g pakker».",
      kind: "destructive",
      idempotent: false,
      errorContext: "Kunne ikke oppdatere ingrediensene i fryseren",
      input: {
        items: z
          .array(
            z.object({
              ...ingredientRefArgs,
              delta: z
                .number()
                .int()
                .min(-999)
                .max(999)
                .describe("Antall stk/pakker å legge inn (positivt) eller ta ut (negativt)."),
              note: z
                .string()
                .max(200)
                .optional()
                .describe("Merknad, f.eks. «400 g pakker». Tom streng fjerner den."),
            }),
          )
          .min(1)
          .max(30)
          .describe("Ingrediensene som legges inn eller tas ut."),
      },
    },
    async ({ items }) => {
      if (items.some((item) => item.delta === 0)) {
        throw new ToolError("delta kan ikke være 0.");
      }
      const resolved = await resolveIngredients(api, items);
      const results = [];
      // One row at a time, so repeated lines for the same ingredient add up
      // instead of racing.
      for (const [index, item] of items.entries()) {
        const { ingredientId } = resolved[index]!;
        const result = await api.freezer.ingredientAdjust.mutate({
          ingredientId,
          delta: item.delta,
        });
        let current = result.item;
        if (item.note !== undefined && current) {
          // Note only: the count is left to the adjustment above, so a
          // concurrent change to it is not overwritten.
          current = await api.freezer.ingredientSet.mutate({
            ingredientId,
            note: item.note,
          });
        }
        results.push(
          compact({
            ingredientId,
            name: current?.name ?? resolved[index]!.name ?? undefined,
            requested: item.delta,
            changed: result.changed,
            count: result.quantity,
            note: current?.note ?? undefined,
            warning:
              result.changed !== item.delta
                ? `Det lå bare ${Math.abs(result.changed)} i fryseren, så det var alt som ble tatt ut.`
                : undefined,
          }),
        );
      }
      return { ok: true, items: results };
    },
  );

  defineTool(
    ctx,
    "set-freezer-ingredient",
    {
      title: "Sett beholdning for en ingrediens i fryseren",
      description:
        "Setter antall stk/pakker av en ingrediens i fryseren, og/eller merknad og datoer. " +
        "count 0 fjerner ingrediensen fra fryseren. Utelat count for bare å endre merknad eller datoer. " +
        "For å legge til eller ta ut et antall, bruk adjust-freezer-ingredients.",
      kind: "destructive",
      errorContext: "Kunne ikke oppdatere ingrediensen i fryseren",
      input: {
        ...ingredientRefArgs,
        count: z
          .number()
          .int()
          .min(0)
          .max(999)
          .optional()
          .describe("Nytt antall stk/pakker (0 fjerner ingrediensen fra fryseren)."),
        note: z
          .string()
          .max(200)
          .optional()
          .describe("Merknad, f.eks. «400 g pakker». Tom streng fjerner den."),
        frozenAt: z.string().optional().describe("Dato for innfrysing (YYYY-MM-DD)."),
        expiresAt: z
          .string()
          .optional()
          .describe("Bør brukes innen (YYYY-MM-DD). Tom streng fjerner datoen."),
      },
    },
    async ({ ingredientId, name, count, note, frozenAt, expiresAt }) => {
      if (count === undefined && note === undefined && !frozenAt && expiresAt === undefined) {
        throw new ToolError("Oppgi count, note, frozenAt eller expiresAt.");
      }
      const [ref] = await resolveIngredients(api, [{ ingredientId, name }]);
      const id = ref!.ingredientId;
      if (count === undefined) {
        const inFreezer = (await api.freezer.ingredientList.query()).some(
          (item) => item.ingredientId === id,
        );
        if (!inFreezer) {
          throw new ToolError(
            "Ingrediensen ligger ikke i fryseren. Oppgi count for å legge den inn.",
          );
        }
      }
      if (count === 0) {
        await api.freezer.ingredientRemove.mutate({ ingredientId: id });
        return { item: null, removedIngredientId: id };
      }
      // Without count only the note and dates change; the stored count is
      // left alone rather than written back.
      const item = await api.freezer.ingredientSet.mutate({
        ingredientId: id,
        ...(count !== undefined ? { quantity: count } : {}),
        ...(note !== undefined ? { note } : {}),
        ...(frozenAt ? { frozenAt: toApiDateTime(frozenAt) } : {}),
        ...(expiresAt !== undefined
          ? { expiresAt: expiresAt.trim() ? toApiDateTime(expiresAt) : null }
          : {}),
      });
      return item
        ? { item: formatIngredient(item) }
        : { item: null, removedIngredientId: id };
    },
  );

  defineTool(
    ctx,
    "suggest-recipes-from-freezer",
    {
      title: "Foreslå middager ut fra fryseren",
      description:
        "Det som kan lages av det som ligger i fryseren: ferdige retter (frozenMeals, planlegges som FREEZER-dager) " +
        "og oppskrifter som bruker én eller flere frosne ingredienser (recipes, planlegges som vanlige RECIPE-dager). " +
        "Oppskriftene er sortert med de beste treffene først: hovedingrediensen (kjøtt/fisk) i fryseren, flest frosne ingredienser, " +
        "størst andel av det som ellers måtte kjøpes, og det som er lengst siden dere spiste.",
      kind: "read",
      errorContext: "Kunne ikke hente forslag fra fryseren",
      input: {
        limit: z
          .number()
          .int()
          .min(1)
          .max(50)
          .optional()
          .describe("Maks antall oppskrifter (standard 15)."),
      },
    },
    async ({ limit }) => {
      const frozenMeals = (await api.freezer.list.query()).map(format);
      const matches = await api.freezer.recipeMatches.query({ limit: limit ?? 15 });
      return {
        frozenMeals,
        recipes: matches.map((match) =>
          compact({
            recipeId: match.recipe.id,
            name: match.recipe.name,
            category: match.recipe.category,
            lastUsed: toDateOnly(match.recipe.lastUsed) ?? undefined,
            mainIngredientInFreezer: match.mainIngredientInFreezer,
            frozenIngredients: match.freezerIngredients.map((ingredient) => ({
              name: ingredient.name,
              countInFreezer: ingredient.quantity,
            })),
            frozenIngredientCount: match.matchCount,
            ingredientCount: match.ingredientCount,
          }),
        ),
      };
    },
  );

  defineTool(
    ctx,
    "set-freezer-item",
    {
      title: "Sett fryserbeholdning for en oppskrift",
      description:
        "Setter antall porsjoner av en oppskrift i fryseren, og/eller datoene for innfrysing og holdbarhet. " +
        "portions 0 fjerner oppskriften fra fryseren. Uten expiresAt beregnes holdbarheten ut fra kategori " +
        "(fisk 2 mnd, vegetar 3, kylling 4, storfe 6). Utelat portions for bare å endre datoer.",
      kind: "destructive",
      errorContext: "Kunne ikke oppdatere fryseren",
      input: {
        ...recipeRefArgs,
        portions: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe("Nytt antall porsjoner (0 fjerner oppføringen)."),
        frozenAt: z
          .string()
          .optional()
          .describe("Dato for innfrysing (YYYY-MM-DD)."),
        expiresAt: z
          .string()
          .optional()
          .describe("Bør brukes innen (YYYY-MM-DD)."),
      },
    },
    async ({ recipeId, recipeName, portions, frozenAt, expiresAt }) => {
      if (portions === undefined && !frozenAt && !expiresAt) {
        throw new ToolError("Oppgi portions, frozenAt eller expiresAt.");
      }
      const id = await resolveRecipeId(api, { recipeId, recipeName });
      const dates = {
        frozenAt: frozenAt ? toApiDateTime(frozenAt) : undefined,
        expiresAt: expiresAt ? toApiDateTime(expiresAt) : undefined,
      };

      if (portions === undefined) {
        const inFreezer = (await api.freezer.list.query()).some(
          (item) => item.recipeId === id,
        );
        if (!inFreezer) {
          throw new ToolError(
            "Oppskriften ligger ikke i fryseren. Oppgi portions for å legge den inn.",
          );
        }
        const item = await api.freezer.updateDates.mutate({
          recipeId: id,
          ...dates,
        });
        return { item: format(item) };
      }

      const item = await api.freezer.upsert.mutate({
        recipeId: id,
        quantity: portions,
        ...dates,
      });
      return item
        ? { item: format(item) }
        : { item: null, removedRecipeId: id };
    },
  );

  defineTool(
    ctx,
    "adjust-freezer-portions",
    {
      title: "Legg til eller ta ut porsjoner fra fryseren",
      description:
        "Øker eller reduserer antall porsjoner av en oppskrift i fryseren. " +
        "Positiv delta legger til (f.eks. etter å ha laget dobbel porsjon), negativ tar ut. " +
        "Når siste porsjon tas ut, forsvinner oppskriften fra fryseren. " +
        "Merk: set-week-plan-days trekker selv fra fryseren når en FREEZER-dag planlegges.",
      kind: "destructive",
      idempotent: false,
      errorContext: "Kunne ikke justere fryseren",
      input: {
        ...recipeRefArgs,
        delta: z
          .number()
          .int()
          .min(-20)
          .max(20)
          .describe(
            "Antall porsjoner å legge til (positivt) eller ta ut (negativt).",
          ),
      },
    },
    async ({ recipeId, recipeName, delta }) => {
      if (delta === 0) throw new ToolError("delta kan ikke være 0.");
      const id = await resolveRecipeId(api, { recipeId, recipeName });

      if (delta < 0) {
        const current =
          (await api.freezer.list.query()).find((item) => item.recipeId === id)
            ?.quantity ?? 0;
        if (current < -delta) {
          throw new ToolError(
            `Kan ikke ta ut ${-delta} porsjoner – det ligger bare ${current} i fryseren.`,
          );
        }
      }

      // The API moves one portion per call; run them in sequence so the
      // adjustments of the same row cannot race.
      let portions = 0;
      for (let i = 0; i < Math.abs(delta); i++) {
        const result =
          delta > 0
            ? await api.freezer.increment.mutate({ recipeId: id })
            : await api.freezer.decrement.mutate({ recipeId: id });
        portions = result?.quantity ?? 0;
      }
      return { ok: true, recipeId: id, portions };
    },
  );
}
