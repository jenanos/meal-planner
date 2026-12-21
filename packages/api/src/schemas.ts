import { z } from "zod";

// (Hvis ikke allerede definert)
export const Category = z.enum(["FISK", "VEGETAR", "KYLLING", "STORFE", "ANNET"]);
export type Category = z.infer<typeof Category>;

export const IngredientCategory = z.enum([
  "FRUKT_OG_GRONT",
  "KJOTT",
  "OST",
  "MEIERI_OG_EGG",
  "BROD",
  "BAKEVARER",
  "HERMETIKK",
  "TORRVARER",
  "HUSHOLDNING",
  "ANNET",
]);
export type IngredientCategory = z.infer<typeof IngredientCategory>;

export const ShoppingViewMode = z.enum([
  "by-day",
  "alphabetical",
  "by-category",
]);
export type ShoppingViewMode = z.infer<typeof ShoppingViewMode>;

export const ShoppingDisplayStyle = z.enum(["list", "grid"]);
export type ShoppingDisplayStyle = z.infer<typeof ShoppingDisplayStyle>;

// How far ahead of today the shopping list reaches. "rest-of-week" runs
// through Sunday; the day counts include today. "own-items" leaves the week
// plan out and shows only own items.
export const ShoppingHorizon = z.enum([
  "today",
  "three-days",
  "rest-of-week",
  "fourteen-days",
  "own-items",
]);
export type ShoppingHorizon = z.infer<typeof ShoppingHorizon>;

export const IngredientCreate = z.object({
  name: z.string().min(1),
  unit: z.string().min(1).optional(),
  isPantryItem: z.boolean().optional(),
  category: IngredientCategory.optional(),
});
export type IngredientCreate = z.infer<typeof IngredientCreate>;

export const IngredientUpdate = IngredientCreate.extend({
  id: z.string().uuid(),
  isPantryItem: z.boolean().optional(),
  category: IngredientCategory.optional(),
});
export type IngredientUpdate = z.infer<typeof IngredientUpdate>;

export const IngredientById = z.object({
  id: z.string().uuid(),
});
export type IngredientById = z.infer<typeof IngredientById>;

export const IngredientListQuery = z.object({
  search: z.string().optional(),
});
export type IngredientListQuery = z.infer<typeof IngredientListQuery>;

/**
 * Portions: how many a recipe's quantities are written for, or how many a
 * household cooks for. `null` clears the value.
 */
export const Servings = z.number().int().min(1).max(100);

// (Hvis ikke allerede finnes)
export const RecipeCreate = z.object({
  name: z.string().min(1),
  description: z.string().optional(),
  category: Category,
  everydayScore: z.number().int().min(1).max(5),
  healthScore: z.number().int().min(1).max(5),
  servings: Servings.nullable().optional(),
  ingredients: z.array(
    z.object({
      name: z.string().min(1),
      quantity: z.union([z.number(), z.string()]).optional(),
      unit: z.string().min(1).optional(),
      notes: z.string().min(1).optional(),
    })
  ).default([]),
});
export type RecipeCreate = z.infer<typeof RecipeCreate>;

export const RecipeUpdate = z.object({
  id: z.string().uuid(),
  name: z.string().min(1).optional(),
  description: z.string().min(1).optional(),
  category: Category.optional(),
  everydayScore: z.number().int().min(1).max(5).optional(),
  healthScore: z.number().int().min(1).max(5).optional(),
  servings: Servings.nullable().optional(),
  ingredients: z.array(
    z.object({
      name: z.string().min(1),
      quantity: z.union([z.number(), z.string()]).optional(),
      unit: z.string().min(1).optional(),
      notes: z.string().min(1).optional(),
    })
  ).optional(),
});
export type RecipeUpdate = z.infer<typeof RecipeUpdate>;

export const RecipeListQuery = z.object({
  page: z.number().int().min(1).default(1),
  pageSize: z.number().int().min(1).max(1000).default(20),
  category: Category.optional(),
  search: z.string().optional(),
});
export type RecipeListQuery = z.infer<typeof RecipeListQuery>;

export const PlannerConstraints = z.object({
  fish: z.number().int().min(0).default(2),
  vegetarian: z.number().int().min(0).default(3),
  chicken: z.number().int().min(0).default(1),
  beef: z.number().int().min(0).default(1),
  preferRecentGapDays: z.number().int().min(0).default(21),
});
export type PlannerConstraints = z.infer<typeof PlannerConstraints>;

export const WeekPlanInput = z.object({
  weekStart: z.string().min(1),
  days: z
    .array(
      z.union([
        z.object({
          type: z.literal("RECIPE"),
          recipeId: z.string().uuid(),
        }),
        z.object({
          type: z.literal("TAKEAWAY"),
        }),
        z.object({
          type: z.literal("FREEZER"),
          recipeId: z.string().uuid(),
        }),
        z.object({
          type: z.literal("EMPTY"),
        }),
      ])
    )
    .length(7),
});
export type WeekPlanInput = z.infer<typeof WeekPlanInput>;

// Extra shopping items
export const ExtraItemUpsert = z.object({
  name: z.string().min(1),
});
export type ExtraItemUpsert = z.infer<typeof ExtraItemUpsert>;

export const ExtraItemSuggest = z.object({
  search: z.string().optional(),
});
export type ExtraItemSuggest = z.infer<typeof ExtraItemSuggest>;

export const ExtraCatalogCategoryUpdate = z.object({
  id: z.string().uuid(),
  category: IngredientCategory.nullable(),
});
export type ExtraCatalogCategoryUpdate = z.infer<
  typeof ExtraCatalogCategoryUpdate
>;

export const ExtraCatalogBulkCategoryUpdate = z.object({
  updates: z.array(ExtraCatalogCategoryUpdate).min(1),
});
export type ExtraCatalogBulkCategoryUpdate = z.infer<
  typeof ExtraCatalogBulkCategoryUpdate
>;

export const ExtraShoppingToggle = z.object({
  weekStart: z.string().min(1),
  name: z.string().min(1),
  checked: z.boolean().optional(),
});
export type ExtraShoppingToggle = z.infer<typeof ExtraShoppingToggle>;

export const ExtraShoppingRemove = z.object({
  weekStart: z.string().min(1),
  name: z.string().min(1),
});
export type ExtraShoppingRemove = z.infer<typeof ExtraShoppingRemove>;

// ─── Store offers on the shopping list ───
const DateOnly = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Expected a date as YYYY-MM-DD")
  .refine((value) => !Number.isNaN(Date.parse(`${value}T00:00:00.000Z`)), {
    message: "Not a valid date",
  });

export const DealInput = z
  .object({
    name: z.string().trim().min(1).max(120),
    store: z.string().trim().min(1).max(80),
    price: z.string().trim().min(1).max(80),
    regularPrice: z.string().trim().max(80).optional(),
    product: z.string().trim().max(200).optional(),
    validFrom: DateOnly.optional(),
    validTo: DateOnly,
  })
  .refine((deal) => !deal.validFrom || deal.validFrom <= deal.validTo, {
    message: "validFrom must not be after validTo",
    path: ["validFrom"],
  });
export type DealInput = z.infer<typeof DealInput>;

export const DealSet = z.object({
  deals: z.array(DealInput).min(1).max(50),
});
export type DealSet = z.infer<typeof DealSet>;

export const DealRemove = z.object({
  names: z.array(z.string().min(1)).min(1).max(100),
});
export type DealRemove = z.infer<typeof DealRemove>;

export const DealWatchSet = z.object({
  items: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(120),
        note: z.string().max(300).nullable().optional(),
        // Omitted keeps the stored state; a new item starts active.
        active: z.boolean().optional(),
      }),
    )
    .min(1)
    .max(100),
});
export type DealWatchSet = z.infer<typeof DealWatchSet>;

/** Change one watched item: rename it, edit its note, pause or resume it. */
export const DealWatchUpdate = z.object({
  name: z.string().trim().min(1).max(120),
  newName: z.string().trim().min(1).max(120).optional(),
  note: z.string().max(300).nullable().optional(),
  active: z.boolean().optional(),
});
export type DealWatchUpdate = z.infer<typeof DealWatchUpdate>;

export const DealWatchRemove = z.object({
  names: z.array(z.string().min(1)).min(1).max(100),
});
export type DealWatchRemove = z.infer<typeof DealWatchRemove>;

// ─── User preference schemas (replaces device/role-based schemas) ───

export const UserPreferenceUpdate = z.object({
  defaultViewMode: ShoppingViewMode,
  defaultDisplayStyle: ShoppingDisplayStyle,
  // First weekday shown in the week planner (0 = Monday).
  startDay: z.number().int().min(0).max(6),
  shoppingHorizon: ShoppingHorizon.optional(),
  /**
   * Portions the household cooks for. Shared by everyone in the household,
   * unlike the rest of these preferences. Omit to leave it as it is.
   */
  householdServings: Servings.nullable().optional(),
  showPantryWithIngredients: z.boolean(),
  compactShoppingList: z.boolean().optional(),
  plannerTapOpensRecipe: z.boolean().optional(),
  defaultStoreId: z.string().uuid().nullable().optional(),
});
export type UserPreferenceUpdate = z.infer<typeof UserPreferenceUpdate>;

// Shopping packages
const ShoppingPackageItemInput = z
  .object({
    displayName: z.string().trim().min(1),
    extraItemCatalogId: z.string().uuid().optional(),
    ingredientId: z.string().uuid().optional(),
  })
  .refine(
    (item) => !(item.extraItemCatalogId && item.ingredientId),
    {
      message:
        "Provide at most one of extraItemCatalogId or ingredientId",
      path: ["extraItemCatalogId"],
    },
  );

export const ShoppingPackageCreate = z.object({
  name: z.string().trim().min(1),
  items: z.array(ShoppingPackageItemInput),
});
export type ShoppingPackageCreate = z.infer<typeof ShoppingPackageCreate>;

export const ShoppingPackageUpdate = z.object({
  id: z.string().uuid(),
  name: z.string().trim().min(1).optional(),
  items: z.array(ShoppingPackageItemInput).optional(),
});
export type ShoppingPackageUpdate = z.infer<typeof ShoppingPackageUpdate>;

export const ShoppingPackageById = z.object({
  id: z.string().uuid(),
});
export type ShoppingPackageById = z.infer<typeof ShoppingPackageById>;

export const ShoppingPackageSuggest = z.object({
  search: z.string().optional(),
});
export type ShoppingPackageSuggest = z.infer<typeof ShoppingPackageSuggest>;

// Freezer inventory
export const FreezerItemUpsert = z.object({
  recipeId: z.string().uuid(),
  quantity: z.number().int().min(0),
  frozenAt: z.string().datetime().optional(),
  expiresAt: z.string().datetime().optional(),
});
export type FreezerItemUpsert = z.infer<typeof FreezerItemUpsert>;

export const FreezerItemRemove = z.object({
  recipeId: z.string().uuid(),
});
export type FreezerItemRemove = z.infer<typeof FreezerItemRemove>;

export const FreezerItemUpdateDates = z.object({
  recipeId: z.string().uuid(),
  frozenAt: z.string().datetime().optional(),
  expiresAt: z.string().datetime().optional(),
});
export type FreezerItemUpdateDates = z.infer<typeof FreezerItemUpdateDates>;

// Raw ingredients in the freezer, counted in whole pieces or packs.
export const FreezerIngredientSet = z.object({
  ingredientId: z.string().uuid(),
  // Omitted: change only the note and dates of stock that is already there,
  // leaving the count to whatever adjustments have made it.
  quantity: z.number().int().min(0).max(999).optional(),
  note: z.string().trim().max(200).nullable().optional(),
  frozenAt: z.string().datetime().optional(),
  expiresAt: z.string().datetime().nullable().optional(),
});
export type FreezerIngredientSet = z.infer<typeof FreezerIngredientSet>;

export const FreezerIngredientAdjust = z.object({
  ingredientId: z.string().uuid(),
  delta: z.number().int().min(-999).max(999).refine((n) => n !== 0, "delta kan ikke være 0"),
});
export type FreezerIngredientAdjust = z.infer<typeof FreezerIngredientAdjust>;

export const FreezerIngredientRemove = z.object({
  ingredientId: z.string().uuid(),
});
export type FreezerIngredientRemove = z.infer<typeof FreezerIngredientRemove>;

export const FreezerRecipeMatches = z
  .object({
    limit: z.number().int().min(1).max(200).default(50),
  })
  .optional();
export type FreezerRecipeMatches = z.infer<typeof FreezerRecipeMatches>;

export const ShoppingStoreCreate = z.object({
  name: z.string().trim().min(1).max(80),
  categoryOrder: z.array(IngredientCategory).length(IngredientCategory.options.length),
});
export type ShoppingStoreCreate = z.infer<typeof ShoppingStoreCreate>;
