import { prisma } from "@repo/database";
import { TRPCError } from "@trpc/server";
import { router, protectedProcedure } from "../trpc.js";
import {
  FreezerItemUpsert,
  FreezerItemRemove,
  FreezerItemUpdateDates,
  FreezerIngredientAdjust,
  FreezerIngredientRemove,
  FreezerIngredientSet,
  FreezerRecipeMatches,
} from "../schemas.js";
import { toRecipeDTO } from "./recipe.js";

/** Default shelf life in months per recipe category */
const EXPIRY_MONTHS: Record<string, number> = {
  STORFE: 6,
  KYLLING: 4,
  FISK: 2,
  VEGETAR: 3,
  ANNET: 3,
};

export function computeExpiresAt(frozenAt: Date, category: string): Date {
  const months = EXPIRY_MONTHS[category] ?? 3;
  const expires = new Date(frozenAt);
  expires.setMonth(expires.getMonth() + months);
  return expires;
}

function serializeItem(item: {
  id: string;
  recipeId: string;
  quantity: number;
  frozenAt: Date;
  expiresAt: Date;
  recipe: { id: string; name: string; category: string };
}) {
  return {
    id: item.id,
    recipeId: item.recipeId,
    recipeName: item.recipe.name,
    recipeCategory: item.recipe.category,
    quantity: item.quantity,
    frozenAt: item.frozenAt.toISOString(),
    expiresAt: item.expiresAt.toISOString(),
  };
}

const recipeSelect = { id: true, name: true, category: true } as const;

const ingredientSelect = { id: true, name: true, unit: true, category: true } as const;

function serializeIngredient(item: {
  id: string;
  ingredientId: string;
  quantity: number;
  note: string | null;
  frozenAt: Date;
  expiresAt: Date | null;
  ingredient: { id: string; name: string; unit: string | null; category: string };
}) {
  return {
    id: item.id,
    ingredientId: item.ingredientId,
    name: item.ingredient.name,
    unit: item.ingredient.unit,
    category: item.ingredient.category,
    quantity: item.quantity,
    note: item.note,
    frozenAt: item.frozenAt.toISOString(),
    expiresAt: item.expiresAt ? item.expiresAt.toISOString() : null,
  };
}

/**
 * Ingredient categories that usually make up the main part of a dinner. A
 * recipe whose meat or fish is in the freezer is a better freezer suggestion
 * than one that only shares, say, the frozen peas.
 */
const MAIN_INGREDIENT_CATEGORIES = new Set(["KJOTT"]);

type MatchRecipe = {
  id: string;
  name: string;
  lastUsed: Date | null;
  ingredients: {
    ingredientId: string;
    ingredient: { name: string; isPantryItem: boolean; category: string };
  }[];
};

/**
 * Rank recipes by how much of them the freezer already covers: a frozen main
 * ingredient first, then the number of frozen ingredients, then the share of
 * the (non-pantry) ingredient list they make up, and finally the recipe that
 * has waited longest since it was last made.
 */
export function rankFreezerMatches(
  recipes: MatchRecipe[],
  freezer: Map<string, { quantity: number }>,
) {
  const matches = recipes
    .map((recipe) => {
      const frozen = recipe.ingredients.filter((ri) => freezer.has(ri.ingredientId));
      if (frozen.length === 0) return null;
      const shopping = recipe.ingredients.filter((ri) => !ri.ingredient.isPantryItem);
      const mainIngredientInFreezer = frozen.some((ri) =>
        MAIN_INGREDIENT_CATEGORIES.has(String(ri.ingredient.category)),
      );
      return {
        recipe: toRecipeDTO(recipe),
        freezerIngredients: frozen.map((ri) => ({
          ingredientId: ri.ingredientId,
          name: ri.ingredient.name,
          quantity: freezer.get(ri.ingredientId)!.quantity,
          isMain: MAIN_INGREDIENT_CATEGORIES.has(String(ri.ingredient.category)),
        })),
        mainIngredientInFreezer,
        matchCount: frozen.length,
        ingredientCount: recipe.ingredients.length,
        // Share of what would otherwise have to be bought; a frozen pantry
        // item does not save a trip to the shop.
        coverage:
          shopping.length === 0
            ? 0
            : shopping.filter((ri) => freezer.has(ri.ingredientId)).length / shopping.length,
        lastUsed: recipe.lastUsed,
      };
    })
    .filter((match): match is NonNullable<typeof match> => match !== null);

  matches.sort((a, b) => {
    if (a.mainIngredientInFreezer !== b.mainIngredientInFreezer) {
      return a.mainIngredientInFreezer ? -1 : 1;
    }
    if (a.matchCount !== b.matchCount) return b.matchCount - a.matchCount;
    if (a.coverage !== b.coverage) return b.coverage - a.coverage;
    const aUsed = a.lastUsed?.getTime() ?? 0;
    const bUsed = b.lastUsed?.getTime() ?? 0;
    if (aUsed !== bUsed) return aUsed - bUsed;
    return a.recipe.name.localeCompare(b.recipe.name, "nb", { sensitivity: "base" });
  });

  return matches.map(({ lastUsed: _lastUsed, coverage, ...rest }) => ({
    ...rest,
    coverage: Math.round(coverage * 100) / 100,
  }));
}

export const freezerRouter = router({
  /** List all freezer items with their recipe details */
  list: protectedProcedure.query(async ({ ctx }) => {
    const items = await prisma.freezerItem.findMany({
      where: { householdId: ctx.householdId },
      include: { recipe: { select: recipeSelect } },
      orderBy: { recipe: { name: "asc" } },
    });
    return items.map(serializeItem);
  }),

  /** Upsert a freezer item – set quantity for a recipe. If quantity is 0, removes the item. */
  upsert: protectedProcedure.input(FreezerItemUpsert).mutation(async ({ input, ctx }) => {
    const householdId = ctx.householdId;

    if (input.quantity <= 0) {
      await prisma.freezerItem.deleteMany({
        where: { recipeId: input.recipeId, householdId },
      });
      return null;
    }

    // Look up recipe category to compute default expiry
    const recipe = await prisma.recipe.findUniqueOrThrow({
      where: { id: input.recipeId },
      select: recipeSelect,
    });

    const frozenAt = input.frozenAt ? new Date(input.frozenAt) : new Date();
    const expiresAt = input.expiresAt
      ? new Date(input.expiresAt)
      : computeExpiresAt(frozenAt, recipe.category);

    const item = await prisma.freezerItem.upsert({
      where: { recipeId_householdId: { recipeId: input.recipeId, householdId } },
      update: {
        quantity: input.quantity,
        ...(input.frozenAt != null ? { frozenAt } : {}),
        ...(input.expiresAt != null ? { expiresAt } : {}),
      },
      create: { recipeId: input.recipeId, householdId, quantity: input.quantity, frozenAt, expiresAt },
      include: { recipe: { select: recipeSelect } },
    });
    return serializeItem(item);
  }),

  /** Update dates on an existing freezer item */
  updateDates: protectedProcedure.input(FreezerItemUpdateDates).mutation(async ({ input, ctx }) => {
    const householdId = ctx.householdId;
    const data: { frozenAt?: Date; expiresAt?: Date } = {};
    if (input.frozenAt != null) data.frozenAt = new Date(input.frozenAt);
    if (input.expiresAt != null) data.expiresAt = new Date(input.expiresAt);

    const item = await prisma.freezerItem.update({
      where: { recipeId_householdId: { recipeId: input.recipeId, householdId } },
      data,
      include: { recipe: { select: recipeSelect } },
    });
    return serializeItem(item);
  }),

  /** Remove a freezer item entirely */
  remove: protectedProcedure.input(FreezerItemRemove).mutation(async ({ input, ctx }) => {
    await prisma.freezerItem.deleteMany({
      where: { recipeId: input.recipeId, householdId: ctx.householdId },
    });
    return { success: true };
  }),

  /** Decrement quantity by 1 (used when picking from freezer for weekly plan) */
  decrement: protectedProcedure.input(FreezerItemRemove).mutation(async ({ input, ctx }) => {
    const householdId = ctx.householdId;
    return prisma.$transaction(async (tx) => {
      // If quantity is exactly 1, delete the item
      const deleteResult = await tx.freezerItem.deleteMany({
        where: { recipeId: input.recipeId, householdId, quantity: 1 },
      });
      if (deleteResult.count > 0) return null;

      // Otherwise, decrement quantity if > 1
      const updateResult = await tx.freezerItem.updateMany({
        where: { recipeId: input.recipeId, householdId, quantity: { gt: 1 } },
        data: { quantity: { decrement: 1 } },
      });
      if (updateResult.count === 0) return null;

      const updated = await tx.freezerItem.findFirst({
        where: { recipeId: input.recipeId, householdId },
      });
      if (!updated) return null;
      return { id: updated.id, recipeId: updated.recipeId, quantity: updated.quantity };
    });
  }),

  /** Increment quantity by 1 (used when removing a freezer meal from weekly plan) */
  increment: protectedProcedure.input(FreezerItemRemove).mutation(async ({ input, ctx }) => {
    const householdId = ctx.householdId;
    // Look up recipe to compute default expiry for potential new item
    const recipe = await prisma.recipe.findUniqueOrThrow({
      where: { id: input.recipeId },
      select: recipeSelect,
    });
    const now = new Date();
    const expiresAt = computeExpiresAt(now, recipe.category);

    const item = await prisma.freezerItem.upsert({
      where: { recipeId_householdId: { recipeId: input.recipeId, householdId } },
      update: { quantity: { increment: 1 } },
      create: { recipeId: input.recipeId, householdId, quantity: 1, frozenAt: now, expiresAt },
    });
    return { id: item.id, recipeId: item.recipeId, quantity: item.quantity };
  }),
  // ─── Raw ingredients in the freezer ───

  /** Ingredients in the freezer, alphabetically. */
  ingredientList: protectedProcedure.query(async ({ ctx }) => {
    const items = await prisma.freezerIngredient.findMany({
      where: { householdId: ctx.householdId },
      include: { ingredient: { select: ingredientSelect } },
      orderBy: { ingredient: { name: "asc" } },
    });
    return items.map(serializeIngredient);
  }),

  /**
   * Set how many of an ingredient are in the freezer, and/or its note and
   * dates. A quantity of 0 removes it.
   */
  ingredientSet: protectedProcedure.input(FreezerIngredientSet).mutation(async ({ input, ctx }) => {
    const householdId = ctx.householdId;
    const { ingredientId } = input;
    const where = { ingredientId_householdId: { ingredientId, householdId } };
    const include = { ingredient: { select: ingredientSelect } } as const;

    if (input.quantity !== undefined && input.quantity <= 0) {
      await prisma.freezerIngredient.deleteMany({ where: { ingredientId, householdId } });
      return null;
    }

    const metadata = {
      ...(input.note !== undefined ? { note: input.note || null } : {}),
      ...(input.frozenAt != null ? { frozenAt: new Date(input.frozenAt) } : {}),
      ...(input.expiresAt !== undefined
        ? { expiresAt: input.expiresAt ? new Date(input.expiresAt) : null }
        : {}),
    };

    if (input.quantity === undefined) {
      // Only what was sent changes; the count is never written back, and
      // stock that was taken out meanwhile is not brought back.
      const updated = await prisma.freezerIngredient.updateMany({
        where: { ingredientId, householdId },
        data: metadata,
      });
      if (updated.count === 0) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Ingrediensen ligger ikke i fryseren.",
        });
      }
      return serializeIngredient(
        await prisma.freezerIngredient.findUniqueOrThrow({ where, include }),
      );
    }

    // No nested read inside the upsert, so Prisma runs it as one native
    // INSERT ... ON CONFLICT and two first adds cannot collide.
    const data = { quantity: input.quantity, ...metadata };
    await prisma.freezerIngredient.upsert({
      where,
      update: data,
      create: { ingredientId, householdId, ...data },
    });
    return serializeIngredient(
      await prisma.freezerIngredient.findUniqueOrThrow({ where, include }),
    );
  }),

  /**
   * Put some of an ingredient into the freezer (positive delta) or take some
   * out (negative). Taking out the last one removes it; asking for more than
   * there is takes out what there is, and `changed` says how many moved.
   */
  ingredientAdjust: protectedProcedure
    .input(FreezerIngredientAdjust)
    .mutation(async ({ input, ctx }) => {
      const householdId = ctx.householdId;
      const { ingredientId, delta } = input;
      const include = { ingredient: { select: ingredientSelect } } as const;

      if (delta > 0) {
        // A native upsert (no nested read), so concurrent first adds add up
        // instead of one failing on the unique constraint.
        const row = await prisma.freezerIngredient.upsert({
          where: { ingredientId_householdId: { ingredientId, householdId } },
          update: { quantity: { increment: delta } },
          create: { ingredientId, householdId, quantity: delta },
        });
        const item = await prisma.freezerIngredient.findUniqueOrThrow({
          where: { id: row.id },
          include,
        });
        return { item: serializeIngredient(item), quantity: row.quantity, changed: delta };
      }

      const take = -delta;
      // Every write is conditional on the count just read, so a concurrent
      // change in between (another tap, the MCP server) makes it miss and
      // the step is tried again from the fresh count. Taking out the last one
      // must never delete packs that were added in the meantime.
      for (let attempt = 0; attempt < 5; attempt++) {
        const existing = await prisma.freezerIngredient.findUnique({
          where: { ingredientId_householdId: { ingredientId, householdId } },
          select: { id: true, quantity: true },
        });
        if (!existing) return { item: null, quantity: 0, changed: 0 };

        if (existing.quantity > take) {
          const updated = await prisma.freezerIngredient.updateMany({
            where: { id: existing.id, quantity: existing.quantity },
            data: { quantity: existing.quantity - take },
          });
          if (updated.count === 0) continue;
          const item = await prisma.freezerIngredient.findUniqueOrThrow({
            where: { id: existing.id },
            include,
          });
          return { item: serializeIngredient(item), quantity: existing.quantity - take, changed: delta };
        }

        const deleted = await prisma.freezerIngredient.deleteMany({
          where: { id: existing.id, quantity: existing.quantity },
        });
        if (deleted.count === 0) continue;
        return { item: null, quantity: 0, changed: -existing.quantity };
      }
      throw new TRPCError({
        code: "CONFLICT",
        message: "Fryseren ble endret samtidig. Prøv igjen.",
      });
    }),

  /** Take an ingredient out of the freezer entirely. */
  ingredientRemove: protectedProcedure
    .input(FreezerIngredientRemove)
    .mutation(async ({ input, ctx }) => {
      await prisma.freezerIngredient.deleteMany({
        where: { ingredientId: input.ingredientId, householdId: ctx.householdId },
      });
      return { success: true };
    }),

  /**
   * Recipes that use one or more ingredients from the freezer, best match
   * first (see rankFreezerMatches).
   */
  recipeMatches: protectedProcedure
    .input(FreezerRecipeMatches)
    .query(async ({ input, ctx }) => {
      const limit = input?.limit ?? 50;
      const stock = await prisma.freezerIngredient.findMany({
        where: { householdId: ctx.householdId },
        select: { ingredientId: true, quantity: true },
      });
      if (stock.length === 0) return [];
      const freezer = new Map(stock.map((s) => [s.ingredientId, { quantity: s.quantity }]));
      const recipes = await prisma.recipe.findMany({
        where: { ingredients: { some: { ingredientId: { in: [...freezer.keys()] } } } },
        include: { ingredients: { include: { ingredient: true } } },
      });
      return rankFreezerMatches(recipes as MatchRecipe[], freezer).slice(0, limit);
    }),
});
