import { prisma, Prisma } from "@repo/database";
import { TRPCError } from "@trpc/server";
import { router, protectedProcedure } from "../trpc.js";
import {
  PlannerConstraints,
  WeekPlanInput,
  ExtraItemSuggest,
  ExtraItemUpsert,
  ExtraCatalogBulkCategoryUpdate,
  ExtraShoppingToggle,
  ExtraShoppingRemove,
  UserPreferenceUpdate,
  ShoppingStoreCreate,
  ShoppingPackageCreate,
  ShoppingPackageUpdate,
  ShoppingPackageById,
  ShoppingPackageSuggest,
} from "../schemas.js";
import {
  fillWeek,
  generateWeek,
  type MealCategoryKey,
  type PlannedMeal,
} from "../week-generator.js";
import { z } from "zod";
import { computeExpiresAt } from "./freezer.js";
import { findDuplicateGroups } from "../duplicates.js";
import { purgeExpiredDeals, toDealDTO } from "./deal.js";

const DAYS = [0, 1, 2, 3, 4, 5, 6] as const;
export type DayIndex = (typeof DAYS)[number];

const INGREDIENT_CATEGORY_KEYS = [
  "FRUKT_OG_GRONT",
  "KJOTT",
  "OST",
  "BROD",
  "MEIERI_OG_EGG",
  "HERMETIKK",
  "TORRVARER",
  "BAKEVARER",
  "HUSHOLDNING",
  "ANNET",
] as const;
type IngredientCategoryKey = (typeof INGREDIENT_CATEGORY_KEYS)[number];


const STANDARD_STORE_NAME = "Standard butikk";
const STANDARD_STORE_CATEGORY_ORDER: IngredientCategoryKey[] = [
  "FRUKT_OG_GRONT",
  "KJOTT",
  "OST",
  "BROD",
  "MEIERI_OG_EGG",
  "HERMETIKK",
  "TORRVARER",
  "BAKEVARER",
  "HUSHOLDNING",
  "ANNET",
];

type RecipeDTO = {
  id: string;
  name: string;
  description?: string;
  category: MealCategoryKey;
  everydayScore: number;
  healthScore: number;
  /** Portions the quantities are written for, when the recipe says. */
  servings: number | null;
  lastUsed: Date | null;
  usageCount: number;
  ingredients: {
    ingredientId: string;
    name: string;
    unit: string | null;
    quantity: number | null;
    notes: string | null;
    isPantryItem: boolean;
    category: IngredientCategoryKey;
  }[];
};

type WeekEntryType = "RECIPE" | "TAKEAWAY" | "FREEZER" | "EMPTY";

type WeekPlanSuggestionBuckets = {
  longGap: RecipeDTO[];
  frequent: RecipeDTO[];
};

export type WeekDayChangeKind =
  | "ADDED"
  | "REPLACED"
  | "MOVED"
  | "MOVED_OUT"
  | "REMOVED";

/** The last change someone made to a day by hand; null for generated days. */
type WeekDayChangeDTO = {
  kind: WeekDayChangeKind;
  /** MOVED: the day the meal came from. MOVED_OUT: the day it went to. */
  otherDayIndex: number | null;
  changedAt: string;
  /** Null once the person's account is gone. */
  changedBy: { id: string; name: string } | null;
};

type WeekPlanResponse = {
  weekStart: string;
  updatedAt: string | null;
  days: {
    dayIndex: DayIndex;
    entryType: WeekEntryType;
    recipe: RecipeDTO | null;
    change: WeekDayChangeDTO | null;
  }[];
  suggestions: WeekPlanSuggestionBuckets;
};

type WeekPlanDayEntryInput =
  | { type: "RECIPE"; recipeId: string }
  | { type: "TAKEAWAY" }
  | { type: "FREEZER"; recipeId: string }
  | { type: "EMPTY" };

function normalizeIngredientCategory(
  value: string | null | undefined,
): IngredientCategoryKey {
  if (!value) return "ANNET";
  const upper = String(value).toUpperCase();
  if (upper === "UKATEGORISERT") return "ANNET";
  if (upper === "FRUKT" || upper === "GRONNSAKER") {
    return "FRUKT_OG_GRONT";
  }
  if (
    INGREDIENT_CATEGORY_KEYS.includes(upper as IngredientCategoryKey)
  ) {
    return upper as IngredientCategoryKey;
  }
  return "ANNET";
}

function normalizeOptionalIngredientCategory(
  value: string | null | undefined,
): IngredientCategoryKey | null {
  if (value == null) return null;
  const trimmed = String(value).trim();
  if (!trimmed) return null;
  return normalizeIngredientCategory(trimmed);
}

async function fetchExtraCatalogCategoryMap(catalogIds: string[]) {
  const uniqueIds = Array.from(new Set(catalogIds.filter(Boolean)));
  const result = new Map<string, IngredientCategoryKey | null>();
  if (!uniqueIds.length) return result;

  const rows = await prisma.$queryRaw<
    Array<{ id: string; category: string | null }>
  >(
    Prisma.sql`
      SELECT
        id::text AS id,
        category::text AS category
      FROM "ExtraItemCatalog"
      WHERE id IN (${Prisma.join(
        uniqueIds.map((id) => Prisma.sql`${id}::uuid`),
      )})
    `,
  );

  for (const row of rows) {
    result.set(row.id, normalizeOptionalIngredientCategory(row.category));
  }

  return result;
}

function toClientViewMode(mode: string | null | undefined) {
  if (mode === "ALPHABETICAL") return "alphabetical";
  if (mode === "BY_CATEGORY") return "by-category";
  return "by-day";
}

function toDbViewMode(mode: string | null | undefined) {
  if (mode === "alphabetical") return "ALPHABETICAL";
  if (mode === "by-category") return "BY_CATEGORY";
  return "BY_DAY";
}

function toClientDisplayStyle(style: string | null | undefined) {
  if (style === "GRID") return "grid";
  return "list";
}

function toDbDisplayStyle(style: string | null | undefined) {
  if (style === "grid") return "GRID";
  return "LIST";
}

const HORIZON_CLIENT_TO_DB = {
  today: "TODAY",
  "three-days": "THREE_DAYS",
  "rest-of-week": "REST_OF_WEEK",
  "fourteen-days": "FOURTEEN_DAYS",
  "own-items": "OWN_ITEMS",
} as const;

type ClientShoppingHorizon = keyof typeof HORIZON_CLIENT_TO_DB;

const DEFAULT_SHOPPING_HORIZON: ClientShoppingHorizon = "fourteen-days";

function toClientShoppingHorizon(
  horizon: string | null | undefined,
): ClientShoppingHorizon {
  const match = (
    Object.keys(HORIZON_CLIENT_TO_DB) as ClientShoppingHorizon[]
  ).find((key) => HORIZON_CLIENT_TO_DB[key] === horizon);
  return match ?? DEFAULT_SHOPPING_HORIZON;
}

function toDbShoppingHorizon(horizon: ClientShoppingHorizon | undefined) {
  return horizon ? HORIZON_CLIENT_TO_DB[horizon] : undefined;
}

function toNumber(value: any): number | null {
  if (value == null) return null;
  const num = typeof value === "number" ? value : Number(value);
  return Number.isFinite(num) ? num : null;
}

function toDTO(r: any): RecipeDTO {
  return {
    id: r.id,
    name: r.name,
    description: r.description ?? undefined,
    category: normalizeDiet(String(r.category)),
    everydayScore: r.everydayScore,
    healthScore: r.healthScore,
    servings: r.servings ?? null,
    lastUsed: r.lastUsed ?? null,
    usageCount: r.usageCount,
    ingredients: (r.ingredients ?? []).map((ri: any) => ({
      ingredientId: ri.ingredientId,
      name: ri.ingredient.name,
      unit: ri.ingredient.unit ?? null,
      quantity: toNumber(ri.quantity),
      notes: ri.notes ?? null,
      isPantryItem: Boolean(ri.ingredient.isPantryItem),
      category: normalizeIngredientCategory(ri.ingredient.category),
    })),
  };
}

/**
 * How much to multiply a recipe's quantities by so they match the portions
 * the household cooks for. Only known when both sides state their portions;
 * otherwise quantities are used as written.
 */
export function servingsFactor(
  recipeServings: number | null | undefined,
  householdServings: number | null | undefined,
) {
  if (!recipeServings || !householdServings) return 1;
  if (recipeServings <= 0 || householdServings <= 0) return 1;
  return householdServings / recipeServings;
}

/** Scaled quantities keep the two decimals quantities are stored with. */
function scaleQuantity(quantity: number | null, factor: number) {
  if (quantity == null || factor === 1) return quantity;
  return Math.round(quantity * factor * 100) / 100;
}

function daysSince(d?: Date | null) {
  if (!d) return Infinity;
  return Math.floor((Date.now() - d.getTime()) / 86_400_000);
}

const suggestionKindSchema = z.enum(["longGap", "frequent", "search"]);
type SuggestionKind = z.infer<typeof suggestionKindSchema>;

const suggestionInputSchema = z.object({
  excludeIds: z.array(z.string().uuid()).default([]),
  limit: z.number().int().min(1).max(20).default(6),
  type: suggestionKindSchema.default("longGap"),
  search: z.string().optional(),
});

const weekStartInputSchema = z.object({
  weekStart: z.string().min(1),
});

const weekTimelineInputSchema = z.object({
  around: z.string().optional(),
});

const shoppingListInputSchema = z.object({
  weekStart: z.string().optional(),
  includeNextWeek: z.boolean().optional(),
  lookaheadWeeks: z.number().int().min(0).max(4).optional(),
});

const GLOBAL_EXTRA_WEEK_START = new Date("1970-01-05T00:00:00.000Z");

function buildSuggestions(
  pool: RecipeDTO[],
  opts: {
    kind: SuggestionKind;
    limit: number;
    exclude: string[];
    search?: string;
  },
) {
  const excl = new Set(opts.exclude);
  let cand = pool.filter((r) => !excl.has(r.id));

  if (opts.kind === "search" && opts.search) {
    const q = opts.search.toLowerCase();
    cand = cand.filter((r) => r.name.toLowerCase().includes(q));
  } else if (opts.kind === "longGap") {
    cand = cand
      .slice()
      .sort((a, b) => daysSince(b.lastUsed) - daysSince(a.lastUsed));
  } else if (opts.kind === "frequent") {
    cand = cand.slice().sort((a, b) => b.usageCount - a.usageCount);
  }

  return cand.slice(0, opts.limit);
}

function buildSuggestionBuckets(
  pool: RecipeDTO[],
  exclude: string[],
): WeekPlanSuggestionBuckets {
  return {
    longGap: buildSuggestions(pool, {
      kind: "longGap",
      limit: 7,
      exclude,
    }),
    frequent: buildSuggestions(pool, {
      kind: "frequent",
      limit: 7,
      exclude,
    }),
  };
}

function ensureDate(value?: string | Date) {
  const base =
    typeof value === "string" ? new Date(value) : (value ?? new Date());
  if (Number.isNaN(base.getTime())) {
    throw new Error("Invalid date");
  }
  return base;
}

function startOfWeek(dateInput?: string | Date) {
  const date = ensureDate(dateInput);
  const utc = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  );
  const day = utc.getUTCDay();
  const diff = (day === 0 ? -6 : 1) - day;
  utc.setUTCDate(utc.getUTCDate() + diff);
  utc.setUTCHours(0, 0, 0, 0);
  return utc;
}

function addDays(date: Date, days: number) {
  const next = new Date(date);
  next.setUTCDate(next.getUTCDate() + days);
  return next;
}

function addWeeks(date: Date, weeks: number) {
  return addDays(date, weeks * 7);
}

// Week starts are stored as UTC midnights, so format in UTC to keep the
// weekday labels stable regardless of the server's local timezone.
const WEEKDAY_FORMATTER = new Intl.DateTimeFormat("nb-NO", {
  weekday: "long",
  timeZone: "UTC",
});
const WEEKDAY_WITH_DATE_FORMATTER = new Intl.DateTimeFormat("nb-NO", {
  weekday: "long",
  day: "numeric",
  month: "long",
  timeZone: "UTC",
});
const SHORT_DATE_FORMATTER = new Intl.DateTimeFormat("nb-NO", {
  day: "numeric",
  month: "numeric",
  timeZone: "UTC",
});

function capitalize(input: string) {
  if (!input) return input;
  return input.charAt(0).toUpperCase() + input.slice(1);
}

function describeOccurrence(weekStartISO: string, dayIndex: number) {
  const weekStart = new Date(weekStartISO);
  const date = addDays(weekStart, dayIndex);
  const weekdayLabel = capitalize(WEEKDAY_FORMATTER.format(date));
  const longLabel = capitalize(WEEKDAY_WITH_DATE_FORMATTER.format(date));
  const shortLabel = SHORT_DATE_FORMATTER.format(date);
  return {
    dateISO: date.toISOString(),
    weekdayLabel,
    longLabel,
    shortLabel,
  };
}

function countOccurrences(ids: string[]) {
  const map = new Map<string, number>();
  ids.forEach((id) => {
    map.set(id, (map.get(id) ?? 0) + 1);
  });
  return map;
}

const PAST_WEEKS_WINDOW = 4;
const FUTURE_WEEKS_LIMIT = 4;

// Avoid leaking Prisma types into exported router types
type TxClient = any;

function maxAllowedFutureWeek() {
  return addWeeks(startOfWeek(), FUTURE_WEEKS_LIMIT);
}

function clampToFutureLimit(weekStart: Date) {
  const max = maxAllowedFutureWeek();
  return weekStart.getTime() > max.getTime() ? max : weekStart;
}

function enforceFutureLimit(weekStart: Date) {
  const max = maxAllowedFutureWeek();
  if (weekStart.getTime() > max.getTime()) {
    throw new Error(
      "Uken ligger lenger frem i tid enn tillatt planleggingshorisont",
    );
  }
}

async function ensureWeekIndex(
  client: TxClient | typeof prisma,
  weekStart: Date,
  householdId: string,
) {
  const index = await client.weekIndex.upsert({
    where: { weekStart_householdId: { weekStart, householdId } },
    update: {},
    create: { weekStart, householdId },
  });

  await client.weekPlan.updateMany({
    where: { weekStart, householdId, weekIndexId: null },
    data: { weekIndexId: index.id },
  });

  return index;
}

async function ensureWeekIndexWindow(baseWeek: Date, householdId: string) {
  const maxFuture = maxAllowedFutureWeek();
  const seen = new Map<number, Date>();
  const currentWeek = startOfWeek();

  for (
    let offset = -PAST_WEEKS_WINDOW;
    offset <= FUTURE_WEEKS_LIMIT;
    offset += 1
  ) {
    const candidate = addWeeks(baseWeek, offset);
    if (candidate.getTime() > maxFuture.getTime()) continue;
    seen.set(candidate.getTime(), candidate);
  }

  seen.set(currentWeek.getTime(), currentWeek);

  // for (const week of seen.values()) {
  for (const week of Array.from(seen.values())) {
    await ensureWeekIndex(prisma, week, householdId);
  }
}

function normalizeCategoryOrder(
  categoryOrder: string[] | null | undefined,
): IngredientCategoryKey[] {
  const normalized: IngredientCategoryKey[] = [];
  for (const value of categoryOrder ?? []) {
    const category = normalizeIngredientCategory(value);
    if (!normalized.includes(category)) {
      normalized.push(category);
    }
  }
  for (const category of STANDARD_STORE_CATEGORY_ORDER) {
    if (!normalized.includes(category)) {
      normalized.push(category);
    }
  }
  return [...normalized.filter((category) => category !== "ANNET"), "ANNET"];
}

function serializeShoppingStore(store: {
  id: string;
  name: string;
  isDefault: boolean;
  categoryOrder: string[];
}) {
  return {
    id: store.id,
    name: store.name,
    isDefault: Boolean(store.isDefault),
    categoryOrder: normalizeCategoryOrder(store.categoryOrder),
  };
}

function serializeUserPreference(
  preference: {
    defaultViewMode: string | null;
    defaultDisplayStyle?: string | null;
    startDay: number;
    shoppingHorizon?: string | null;
    showPantryWithIngredients: boolean;
    compactShoppingList?: boolean | null;
    plannerTapOpensRecipe?: boolean | null;
    defaultStoreId: string | null;
  },
  fallbackStoreId: string | null,
) {
  return {
    defaultViewMode: toClientViewMode(preference.defaultViewMode),
    defaultDisplayStyle: toClientDisplayStyle(preference.defaultDisplayStyle),
    startDay: Math.min(6, Math.max(0, Number(preference.startDay ?? 0))),
    shoppingHorizon: toClientShoppingHorizon(preference.shoppingHorizon),
    showPantryWithIngredients: Boolean(
      preference.showPantryWithIngredients,
    ),
    compactShoppingList: Boolean(preference.compactShoppingList),
    plannerTapOpensRecipe: Boolean(preference.plannerTapOpensRecipe),
    defaultStoreId: preference.defaultStoreId ?? fallbackStoreId,
  };
}

async function ensureDefaultStore(householdId: string) {
  const existing = await prisma.shoppingStore.findFirst({
    where: { householdId, isDefault: true },
    orderBy: { createdAt: "asc" },
  });
  if (existing) return existing;

  return prisma.shoppingStore.create({
    data: {
      name: STANDARD_STORE_NAME,
      isDefault: true,
      householdId,
      categoryOrder: STANDARD_STORE_CATEGORY_ORDER as any,
    },
  });
}

/**
 * Work out what a recipe's `lastUsed` should become after a week was rewritten.
 *
 * Adding an occurrence only ever moves the stamp forward, so editing an old
 * week cannot make a recipe look freshly served. Removing one has to pull the
 * stamp back to the newest occurrence that is still planned — otherwise a
 * recipe dropped from a future week keeps a future `lastUsed`, and both the
 * suggestion sorter and the generator go on treating it as already spoken for.
 */
async function resolveLastUsed(
  tx: Prisma.TransactionClient,
  recipe: { id: string; lastUsed: Date | null },
  diff: number,
  weekStart: Date,
): Promise<{ lastUsed?: Date | null }> {
  if (diff > 0) {
    const isNewer = !recipe.lastUsed || recipe.lastUsed.getTime() < weekStart.getTime();
    return isNewer ? { lastUsed: weekStart } : {};
  }

  // The stamp predates this week, so this removal cannot have been the latest
  // occurrence. Leave it alone rather than second-guessing seeded data.
  if (!recipe.lastUsed || recipe.lastUsed.getTime() < weekStart.getTime()) {
    return {};
  }

  const latestRemaining = await tx.weekPlanEntry.findFirst({
    where: { recipeId: recipe.id, entryType: "RECIPE" },
    orderBy: { weekPlan: { weekStart: "desc" } },
    select: { weekPlan: { select: { weekStart: true } } },
  });

  return { lastUsed: latestRemaining?.weekPlan.weekStart ?? null };
}

/**
 * Who a write of the week comes from: a person, whose changed days are marked
 * with their name, or the generator, whose freshly proposed days lose any
 * such mark again.
 */
export type WeekWriteSource =
  | { by: "user"; userId: string }
  | { by: "generator"; days: number[] };

export type ManualDayChange = {
  dayIndex: number;
  kind: WeekDayChangeKind;
  otherDayIndex: number | null;
};

function sameDayEntry(a: WeekPlanDayEntryInput, b: WeekPlanDayEntryInput) {
  if (a.type !== b.type) return false;
  if ("recipeId" in a && "recipeId" in b) return a.recipeId === b.recipeId;
  return true;
}

/**
 * The days a person changed going from `before` to `after`, and how: a meal
 * that left one day and turned up on another was moved, not replaced.
 */
export function describeManualChanges(
  before: WeekPlanDayEntryInput[],
  after: WeekPlanDayEntryInput[],
): ManualDayChange[] {
  const changed = DAYS.filter(
    (day) => !sameDayEntry(before[day] ?? EMPTY_DAY, after[day] ?? EMPTY_DAY),
  );
  // Day a meal left -> day it went to.
  const movedTo = new Map<number, number>();
  const result = new Map<number, ManualDayChange>();

  // Meals that arrived from another changed day of the same week.
  for (const day of changed) {
    const next = after[day] ?? EMPTY_DAY;
    if (next.type === "EMPTY") continue;
    const source = changed.find(
      (other) =>
        other !== day &&
        !movedTo.has(other) &&
        sameDayEntry(before[other] ?? EMPTY_DAY, next),
    );
    if (source === undefined) continue;
    movedTo.set(source, day);
    result.set(day, { dayIndex: day, kind: "MOVED", otherDayIndex: source });
  }

  for (const day of changed) {
    if (result.has(day)) continue;
    const prev = before[day] ?? EMPTY_DAY;
    const next = after[day] ?? EMPTY_DAY;
    if (next.type === "EMPTY") {
      const target = movedTo.get(day);
      result.set(
        day,
        target !== undefined
          ? { dayIndex: day, kind: "MOVED_OUT", otherDayIndex: target }
          : { dayIndex: day, kind: "REMOVED", otherDayIndex: null },
      );
      continue;
    }
    result.set(day, {
      dayIndex: day,
      kind: prev.type === "EMPTY" ? "ADDED" : "REPLACED",
      otherDayIndex: null,
    });
  }

  return changed.map((day) => result.get(day)!);
}

const EMPTY_DAY: WeekPlanDayEntryInput = { type: "EMPTY" };

function entriesToDays(
  entries: { dayIndex: number; entryType: string; recipeId: string | null }[],
): WeekPlanDayEntryInput[] {
  const days: WeekPlanDayEntryInput[] = DAYS.map(() => ({ type: "EMPTY" }));
  for (const entry of entries) {
    if (entry.dayIndex < 0 || entry.dayIndex > 6) continue;
    if (entry.entryType === "TAKEAWAY") {
      days[entry.dayIndex] = { type: "TAKEAWAY" };
    } else if (entry.entryType === "FREEZER" && entry.recipeId) {
      days[entry.dayIndex] = { type: "FREEZER", recipeId: entry.recipeId };
    } else if (entry.recipeId) {
      days[entry.dayIndex] = { type: "RECIPE", recipeId: entry.recipeId };
    }
  }
  return days;
}

const dayChangeInclude = {
  changedBy: { select: { id: true, name: true } },
} as const;

async function writeWeekPlan(
  weekStart: Date,
  days: WeekPlanDayEntryInput[],
  householdId: string,
  source: WeekWriteSource,
) {
  return prisma.$transaction((tx) =>
    writeWeekPlanIn(tx, weekStart, days, householdId, source),
  );
}

async function writeWeekPlanIn(
  tx: Prisma.TransactionClient,
  weekStart: Date,
  days: WeekPlanDayEntryInput[],
  householdId: string,
  source: WeekWriteSource,
) {
  if (days.length !== 7) {
    throw new Error("days must have length 7");
  }

  const now = new Date();
  const index = await ensureWeekIndex(tx, weekStart, householdId);
  const plan = await tx.weekPlan.upsert({
    where: { weekStart_householdId: { weekStart, householdId } },
    update: { weekIndexId: index.id },
    create: { weekStart, householdId, weekIndexId: index.id, createdAt: now },
  });

  const prevEntries = await tx.weekPlanEntry.findMany({
    where: { weekPlanId: plan.id },
  });
  const prevCounts = countOccurrences(
    prevEntries
      .filter((entry) => entry.entryType === "RECIPE" && entry.recipeId)
      .map((entry) => entry.recipeId!),
  );

  for (let i = 0 as DayIndex; i < days.length; i = (i + 1) as DayIndex) {
    const dayEntry = days[i];
    const where = {
      weekPlanId_dayIndex: { weekPlanId: plan.id, dayIndex: i },
    };

    if (dayEntry.type === "RECIPE") {
      await tx.weekPlanEntry.upsert({
        where,
        update: { recipeId: dayEntry.recipeId, entryType: "RECIPE" },
        create: {
          weekPlanId: plan.id,
          dayIndex: i,
          recipeId: dayEntry.recipeId,
          entryType: "RECIPE",
        },
      });
    } else if (dayEntry.type === "TAKEAWAY") {
      await tx.weekPlanEntry.upsert({
        where,
        update: { recipeId: null, entryType: "TAKEAWAY" },
        create: {
          weekPlanId: plan.id,
          dayIndex: i,
          recipeId: null,
          entryType: "TAKEAWAY",
        },
      });
    } else if (dayEntry.type === "FREEZER") {
      await tx.weekPlanEntry.upsert({
        where,
        update: { recipeId: dayEntry.recipeId, entryType: "FREEZER" },
        create: {
          weekPlanId: plan.id,
          dayIndex: i,
          recipeId: dayEntry.recipeId,
          entryType: "FREEZER",
        },
      });
    } else {
      await tx.weekPlanEntry.deleteMany({
        where: {
          weekPlanId: plan.id,
          dayIndex: i,
        },
      });
    }
  }

  const newCounts = countOccurrences(
    days
      .filter(
        (entry): entry is { type: "RECIPE"; recipeId: string } =>
          entry.type === "RECIPE",
      )
      .map((entry) => entry.recipeId),
  );
  // Keep usage stats in step with what the week actually contains. Only
  // counting additions made `usageCount` drift upwards every time a week was
  // regenerated, which skewed both the "ofte brukt" suggestions and the
  // generator's own rarity signal.
  const touchedIds = new Set([...prevCounts.keys(), ...newCounts.keys()]);
  const touched = await tx.recipe.findMany({
    where: { id: { in: Array.from(touchedIds) } },
    select: { id: true, usageCount: true, lastUsed: true },
  });

  for (const recipe of touched) {
    const diff = (newCounts.get(recipe.id) ?? 0) - (prevCounts.get(recipe.id) ?? 0);
    if (diff === 0) continue;

    const lastUsedData = await resolveLastUsed(tx, recipe, diff, weekStart);

    await tx.recipe.update({
      where: { id: recipe.id },
      data: {
        // Stay an atomic increment, but never take the counter below zero.
        usageCount: { increment: Math.max(diff, -recipe.usageCount) },
        ...lastUsedData,
      },
    });
  }

  if (source.by === "user") {
    const changes = describeManualChanges(entriesToDays(prevEntries), days);
    for (const change of changes) {
      const data = {
        kind: change.kind,
        otherDayIndex: change.otherDayIndex,
        changedById: source.userId,
        changedAt: now,
      };
      await tx.weekPlanDayChange.upsert({
        where: {
          weekPlanId_dayIndex: { weekPlanId: plan.id, dayIndex: change.dayIndex },
        },
        update: data,
        create: { weekPlanId: plan.id, dayIndex: change.dayIndex, ...data },
      });
    }
  } else if (source.days.length > 0) {
    await tx.weekPlanDayChange.deleteMany({
      where: { weekPlanId: plan.id, dayIndex: { in: source.days } },
    });
  }

  const [entries, dayChanges] = await Promise.all([
    tx.weekPlanEntry.findMany({
      where: { weekPlanId: plan.id },
      include: {
        recipe: {
          include: {
            ingredients: { include: { ingredient: true } },
          },
        },
      },
      orderBy: { dayIndex: "asc" },
    }),
    tx.weekPlanDayChange.findMany({
      where: { weekPlanId: plan.id },
      include: dayChangeInclude,
    }),
  ]);

  return { plan, entries, dayChanges };
}

// ─── Week changes that keep the freezer in step ───

export type FreezerChange = {
  recipeId: string;
  /** Positive = portions put back in the freezer, negative = taken out. */
  portions: number;
};

/**
 * How the freezer inventory has to move when a week goes from `before` to
 * `after`: planning a freezer meal takes a portion out, dropping one puts it
 * back.
 */
export function freezerChangesBetween(
  before: WeekPlanDayEntryInput[],
  after: WeekPlanDayEntryInput[],
): FreezerChange[] {
  const count = (days: WeekPlanDayEntryInput[]) =>
    countOccurrences(
      days
        .filter(
          (day): day is { type: "FREEZER"; recipeId: string } =>
            day.type === "FREEZER",
        )
        .map((day) => day.recipeId),
    );
  const prev = count(before);
  const next = count(after);
  const changes: FreezerChange[] = [];
  for (const recipeId of new Set([...prev.keys(), ...next.keys()])) {
    const portions = (prev.get(recipeId) ?? 0) - (next.get(recipeId) ?? 0);
    if (portions !== 0) changes.push({ recipeId, portions });
  }
  return changes;
}

async function readWeekDays(
  tx: Prisma.TransactionClient,
  weekStart: Date,
  householdId: string,
): Promise<WeekPlanDayEntryInput[]> {
  const plan = await tx.weekPlan.findUnique({
    where: { weekStart_householdId: { weekStart, householdId } },
    select: {
      entries: { select: { dayIndex: true, entryType: true, recipeId: true } },
    },
  });
  return entriesToDays(plan?.entries ?? []);
}

async function moveFreezerPortions(
  tx: Prisma.TransactionClient,
  householdId: string,
  changes: FreezerChange[],
) {
  for (const { recipeId, portions } of changes) {
    if (portions > 0) {
      const recipe = await tx.recipe.findUniqueOrThrow({
        where: { id: recipeId },
        select: { category: true },
      });
      const now = new Date();
      await tx.freezerItem.upsert({
        where: { recipeId_householdId: { recipeId, householdId } },
        update: { quantity: { increment: portions } },
        create: {
          recipeId,
          householdId,
          quantity: portions,
          frozenAt: now,
          expiresAt: computeExpiresAt(now, recipe.category),
        },
      });
      continue;
    }

    // Guarded writes, so two weeks competing for the last portion cannot
    // both get it: only one of them matches the quantity condition.
    const needed = -portions;
    const reduced = await tx.freezerItem.updateMany({
      where: { recipeId, householdId, quantity: { gt: needed } },
      data: { quantity: { decrement: needed } },
    });
    if (reduced.count > 0) continue;
    const emptied = await tx.freezerItem.deleteMany({
      where: { recipeId, householdId, quantity: needed },
    });
    if (emptied.count > 0) continue;

    const [recipe, item] = await Promise.all([
      tx.recipe.findUnique({ where: { id: recipeId }, select: { name: true } }),
      tx.freezerItem.findUnique({
        where: { recipeId_householdId: { recipeId, householdId } },
        select: { quantity: true },
      }),
    ]);
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `Ikke nok porsjoner av «${recipe?.name ?? recipeId}» i fryseren: trenger ${needed}, har ${item?.quantity ?? 0}.`,
    });
  }
}

/**
 * Change a week and, optionally, the freezer inventory that follows from it,
 * as one unit: either the plan and the inventory both change or neither
 * does.
 *
 * `build` receives the week as it is inside the transaction. A lock on the
 * household's week makes concurrent changes queue up, so each one builds on
 * the result of the previous instead of on a stale copy — which is what lets
 * two edits of different days both survive.
 */
async function changeWeekPlan(
  weekStart: Date,
  householdId: string,
  build: (current: WeekPlanDayEntryInput[]) => WeekPlanDayEntryInput[],
  options: { syncFreezer: boolean; source: WeekWriteSource },
) {
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw(
        Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`week-plan:${householdId}:${weekStart.toISOString()}`}, 0))`,
      );
      const current = await readWeekDays(tx, weekStart, householdId);
      const next = build(current);
      const freezerChanges = options.syncFreezer
        ? freezerChangesBetween(current, next)
        : [];
      await moveFreezerPortions(tx, householdId, freezerChanges);
      const persisted = await writeWeekPlanIn(
        tx,
        weekStart,
        next,
        householdId,
        options.source,
      );
      return { ...persisted, freezerChanges };
    },
    // Room to wait for a competing change of the same week to finish.
    { maxWait: 10_000, timeout: 20_000 },
  );
}

type StoredDayChange = {
  dayIndex: number;
  kind: WeekDayChangeKind;
  otherDayIndex: number | null;
  changedAt: Date;
  changedBy: { id: string; name: string } | null;
};

function composeWeekResponse(args: {
  weekStart: Date;
  updatedAt: Date | null;
  entries: {
    dayIndex: number;
    recipe: any | null;
    entryType?: WeekEntryType;
  }[];
  dayChanges?: StoredDayChange[];
  suggestions: WeekPlanSuggestionBuckets;
}): WeekPlanResponse {
  const { weekStart, updatedAt, entries, suggestions } = args;
  const changeMap = new Map<number, WeekDayChangeDTO>();
  for (const change of args.dayChanges ?? []) {
    changeMap.set(change.dayIndex, {
      kind: change.kind,
      otherDayIndex: change.otherDayIndex,
      changedAt: change.changedAt.toISOString(),
      changedBy: change.changedBy
        ? { id: change.changedBy.id, name: change.changedBy.name }
        : null,
    });
  }
  const entryMap = new Map<
    number,
    { entryType: WeekEntryType; recipe: RecipeDTO | null }
  >();

  entries.forEach((entry) => {
    entryMap.set(entry.dayIndex, {
      entryType: entry.entryType ?? (entry.recipe ? "RECIPE" : "EMPTY"),
      recipe: entry.recipe ? toDTO(entry.recipe) : null,
    });
  });

  return {
    weekStart: weekStart.toISOString(),
    updatedAt: updatedAt ? updatedAt.toISOString() : null,
    days: DAYS.map((dayIndex) => ({
      dayIndex,
      entryType: entryMap.get(dayIndex)?.entryType ?? "EMPTY",
      recipe: entryMap.get(dayIndex)?.recipe ?? null,
      change: changeMap.get(dayIndex) ?? null,
    })),
    suggestions,
  };
}

async function fetchAllRecipes() {
  const all = await prisma.recipe.findMany({
    include: { ingredients: { include: { ingredient: true } } },
  });
  return all.map(toDTO);
}

function resolveConstraints(input?: z.infer<typeof PlannerConstraints>) {
  return {
    fish: input?.fish ?? 2,
    vegetarian: input?.vegetarian ?? 1,
    chicken: input?.chicken ?? 1,
    beef: input?.beef ?? 1,
    preferRecentGapDays: input?.preferRecentGapDays ?? 21,
  };
}

/**
 * How far back (and forward) the generator looks when spreading recipes out.
 * Longer than the old one-week horizon, which was the main reason favourites
 * came back every other week.
 */
const HISTORY_WINDOW_WEEKS = 8;

const WEEK_MS = 7 * 86_400_000;

/**
 * Collect what the household has actually eaten around `weekStart`, as weekday
 * aware history. Weeks on both sides count: planning backwards into a gap
 * should still avoid clashing with the weeks that surround it.
 */
async function fetchPlanHistory(
  householdId: string,
  weekStart: Date,
): Promise<PlannedMeal[]> {
  const plans = await prisma.weekPlan.findMany({
    where: {
      householdId,
      weekStart: {
        gte: addWeeks(weekStart, -HISTORY_WINDOW_WEEKS),
        lte: addWeeks(weekStart, HISTORY_WINDOW_WEEKS),
      },
    },
    select: {
      weekStart: true,
      entries: {
        select: { dayIndex: true, recipeId: true, entryType: true },
      },
    },
  });

  const meals: PlannedMeal[] = [];
  for (const plan of plans) {
    const weeksAgo = Math.round(
      (weekStart.getTime() - plan.weekStart.getTime()) / WEEK_MS,
    );
    // The week being generated is about to be replaced, so it is not history.
    if (weeksAgo === 0) continue;

    for (const entry of plan.entries) {
      if (!entry.recipeId) continue;
      if (entry.entryType !== "RECIPE" && entry.entryType !== "FREEZER") continue;
      meals.push({
        recipeId: entry.recipeId,
        dayIndex: entry.dayIndex,
        weeksAgo: Math.abs(weeksAgo),
      });
    }
  }

  return meals;
}

type SimpleRecipeInput = { id: string; diet: string } & Record<string, unknown>;

function normalizeDiet(value: string): MealCategoryKey {
  const upper = value.toUpperCase();
  if (upper === "MEAT" || upper === "BEEF" || upper === "STORFE")
    return "STORFE";
  if (upper === "CHICKEN" || upper === "KYLLING") return "KYLLING";
  if (upper === "FISH" || upper === "FISK") return "FISK";
  if (upper === "VEG" || upper === "VEGETAR" || upper === "VEGETARIAN")
    return "VEGETAR";
  return "ANNET";
}

export function selectRecipes(
  recipes: SimpleRecipeInput[],
  targets: Record<string, number>,
  options?: { seed?: number | string },
) {
  const pool: RecipeDTO[] = recipes.map((recipe) => {
    const category = normalizeDiet(String(recipe.diet));
    return {
      id: recipe.id,
      name: (recipe as { title?: string }).title ?? recipe.id,
      category,
      everydayScore: 3,
      healthScore: 3,
      servings: null,
      lastUsed: null,
      usageCount: 0,
      ingredients: [],
    } satisfies RecipeDTO;
  });

  const cfg = resolveConstraints({
    fish: targets.FISH ?? targets.FISK ?? 0,
    vegetarian: targets.VEG ?? targets.VEGETAR ?? 0,
    chicken: targets.CHICKEN ?? targets.KYLLING ?? 0,
    beef: targets.MEAT ?? targets.BEEF ?? targets.STORFE ?? 0,
    preferRecentGapDays: 21,
  });

  const selected = generateWeek(pool, cfg, { seed: options?.seed });
  const lookup = new Map(recipes.map((r) => [r.id, r]));
  return selected.map((recipe) => {
    const base = lookup.get(recipe.id);
    return base ? { ...base } : { id: recipe.id, diet: recipe.category };
  });
}

async function ensureWeekPlanResponse(
  weekStart: Date,
  householdId: string,
): Promise<WeekPlanResponse> {
  await ensureWeekIndex(prisma, weekStart, householdId);
  const [planWithEntries, pool] = await Promise.all([
    prisma.weekPlan.findUnique({
      where: { weekStart_householdId: { weekStart, householdId } },
      include: {
        entries: {
          include: {
            recipe: {
              include: {
                ingredients: { include: { ingredient: true } },
              },
            },
          },
          orderBy: { dayIndex: "asc" },
        },
        dayChanges: { include: dayChangeInclude },
      },
    }),
    fetchAllRecipes(),
  ]);

  const entries = planWithEntries?.entries ?? [];
  const updatedAt = planWithEntries?.updatedAt ?? null;

  const suggestions = buildSuggestionBuckets(pool, []);

  return composeWeekResponse({
    weekStart,
    updatedAt,
    entries,
    dayChanges: planWithEntries?.dayChanges ?? [],
    suggestions,
  });
}

const GenerateWeekInput = z.object({
  weekStart: z.string().optional(),
  constraints: PlannerConstraints.optional(),
  /** Pass a stable value to reproduce a plan; omit for a fresh one each time. */
  seed: z.string().max(64).optional(),
  /**
   * Put the portions of any freezer meals the generated week replaces back
   * in the freezer, in the same transaction. Off by default for clients
   * that manage the inventory themselves.
   */
  syncFreezer: z.boolean().optional(),
  /**
   * Days (0 = Monday) to leave exactly as they are: meals already chosen,
   * days that have passed. Only the other days are generated, around what
   * the kept days hold. Omit to replace the whole week.
   */
  keepDays: z.array(z.number().int().min(0).max(6)).max(7).optional(),
});

const dayIndexSchema = z.number().int().min(0).max(6);

const SetWeekPlanDaysInput = z.object({
  weekStart: z.string().min(1),
  changes: z
    .array(
      z.union([
        z.object({
          dayIndex: dayIndexSchema,
          type: z.enum(["RECIPE", "FREEZER"]),
          recipeId: z.string().uuid(),
        }),
        z.object({
          dayIndex: dayIndexSchema,
          type: z.enum(["TAKEAWAY", "EMPTY"]),
        }),
      ]),
    )
    .min(1)
    .max(7),
  /** Move freezer portions to match the freezer days added and removed. */
  syncFreezer: z.boolean().default(true),
});

type GenerateWeekInput = z.infer<typeof GenerateWeekInput>;

export const plannerRouter = router({
  generateWeekPlan: protectedProcedure
    .input(GenerateWeekInput.optional())
    .mutation(async ({ input, ctx }) => {
      const householdId = ctx.householdId;
      const weekStart = startOfWeek(input?.weekStart);
      enforceFutureLimit(weekStart);
      const cfg = resolveConstraints(input?.constraints);

      // Look at the surrounding weeks to spread recipes out, and at what the
      // target week already holds so pressing "generer" again gives something
      // genuinely new instead of re-proposing the plan on screen.
      const [pool, history, currentPlan] = await Promise.all([
        fetchAllRecipes(),
        fetchPlanHistory(householdId, weekStart),
        prisma.weekPlan.findUnique({
          where: {
            weekStart_householdId: { weekStart, householdId },
          },
          include: {
            entries: { select: { recipeId: true } },
          },
        }),
      ]);

      const avoidRecipeIds = (currentPlan?.entries ?? [])
        .map((entry) => entry.recipeId)
        .filter((id): id is string => id != null);

      const keepDays = new Set(input?.keepDays ?? []);
      const poolById = new Map(pool.map((recipe) => [recipe.id, recipe]));

      // Generated inside the plan's lock, from the days as they are stored at
      // that moment, so a kept day can never be overwritten by a stale view.
      const persisted = await changeWeekPlan(
        weekStart,
        householdId,
        (current) => {
          const kept = DAYS.map((dayIndex) => {
            if (!keepDays.has(dayIndex)) return undefined;
            const entry = current[dayIndex];
            const recipeId =
              entry && "recipeId" in entry ? entry.recipeId : undefined;
            return (recipeId ? poolById.get(recipeId) : undefined) ?? null;
          });
          const selected = fillWeek(pool, cfg, kept, {
            history,
            avoidRecipeIds,
            seed: input?.seed,
          });
          return DAYS.map((dayIndex) => {
            if (keepDays.has(dayIndex)) {
              return current[dayIndex] ?? { type: "EMPTY" as const };
            }
            const recipe = selected[dayIndex];
            if (!recipe) {
              throw new Error(`Failed to select recipe for day ${dayIndex}`);
            }
            return { type: "RECIPE" as const, recipeId: recipe.id };
          });
        },
        {
          syncFreezer: input?.syncFreezer ?? false,
          source: {
            by: "generator",
            days: DAYS.filter((dayIndex) => !keepDays.has(dayIndex)),
          },
        },
      );

      const suggestions = buildSuggestionBuckets(pool, []);

      return {
        ...composeWeekResponse({
          weekStart,
          updatedAt: persisted.plan.updatedAt,
          entries: persisted.entries,
          dayChanges: persisted.dayChanges,
          suggestions,
        }),
        freezerChanges: persisted.freezerChanges,
      };
    }),

  /**
   * Set individual days of a week and leave the rest as they are. Unlike
   * `saveWeekPlan`, the caller does not send the whole week, so concurrent
   * changes of different days cannot overwrite each other, and the freezer
   * inventory moves in the same transaction as the plan.
   */
  setWeekPlanDays: protectedProcedure
    .input(SetWeekPlanDaysInput)
    .mutation(async ({ input, ctx }) => {
      const weekStart = startOfWeek(input.weekStart);
      enforceFutureLimit(weekStart);

      const seen = new Set<number>();
      for (const change of input.changes) {
        if (seen.has(change.dayIndex)) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `dayIndex ${change.dayIndex} er oppgitt flere ganger.`,
          });
        }
        seen.add(change.dayIndex);
      }

      const persisted = await changeWeekPlan(
        weekStart,
        ctx.householdId,
        (current) => {
          const next = [...current];
          for (const change of input.changes) {
            next[change.dayIndex] =
              change.type === "RECIPE" || change.type === "FREEZER"
                ? { type: change.type, recipeId: change.recipeId }
                : { type: change.type };
          }
          return next;
        },
        {
          syncFreezer: input.syncFreezer,
          source: { by: "user", userId: ctx.user.id },
        },
      );

      const pool = await fetchAllRecipes();
      return {
        ...composeWeekResponse({
          weekStart,
          updatedAt: persisted.plan.updatedAt,
          entries: persisted.entries,
          dayChanges: persisted.dayChanges,
          suggestions: buildSuggestionBuckets(pool, []),
        }),
        freezerChanges: persisted.freezerChanges,
      };
    }),

  getWeekPlan: protectedProcedure
    .input(weekStartInputSchema)
    .query(async ({ input, ctx }) => {
      const targetWeek = startOfWeek(input.weekStart);
      const weekStart = clampToFutureLimit(targetWeek);
      return ensureWeekPlanResponse(weekStart, ctx.householdId);
    }),

  weekTimeline: protectedProcedure
    .input(weekTimelineInputSchema.optional())
    .query(async ({ input, ctx }) => {
      const householdId = ctx.householdId;
      let baseWeek = startOfWeek(input?.around);
      const clamped = clampToFutureLimit(baseWeek);
      if (clamped.getTime() !== baseWeek.getTime()) {
        baseWeek = clamped;
      }

      await ensureWeekIndexWindow(baseWeek, householdId);

      const windowStart = addWeeks(baseWeek, -PAST_WEEKS_WINDOW);
      const futureEndCandidate = addWeeks(baseWeek, FUTURE_WEEKS_LIMIT);
      const maxFuture = maxAllowedFutureWeek();
      const windowEnd =
        futureEndCandidate.getTime() > maxFuture.getTime()
          ? maxFuture
          : futureEndCandidate;

      const stored = await prisma.weekIndex.findMany({
        where: {
          householdId,
          weekStart: {
            gte: windowStart,
            lte: windowEnd,
          },
        },
        orderBy: { weekStart: "asc" },
        include: {
          plan: {
            select: {
              updatedAt: true,
              _count: { select: { entries: true } },
            },
          },
        },
      });

      const weeks = stored.map((item) => ({
        weekStart: item.weekStart.toISOString(),
        weekEnd: addDays(item.weekStart, 6).toISOString(),
        updatedAt: item.plan?.updatedAt
          ? item.plan.updatedAt.toISOString()
          : null,
        hasEntries: Boolean(item.plan?._count.entries),
      }));

      return {
        currentWeekStart: baseWeek.toISOString(),
        weeks,
      };
    }),

  suggestions: protectedProcedure
    .input(suggestionInputSchema.optional())
    .query(async ({ input }) => {
      const args = suggestionInputSchema.parse(input ?? {});
      const pool = await fetchAllRecipes();

      if (args.type === "search" && !(args.search ?? "").trim()) {
        return [];
      }

      return buildSuggestions(pool, {
        kind: args.type,
        limit: args.limit,
        exclude: args.excludeIds,
        search: args.search,
      });
    }),

  // ─── User-based shopping settings ───

  shoppingSettings: protectedProcedure
    .query(async ({ ctx }) => {
      const householdId = ctx.householdId;
      const userId = ctx.user.id;

      await ensureDefaultStore(householdId);

      const [preference, stores, household] = await Promise.all([
        prisma.userPreference.findUnique({
          where: { userId },
        }),
        prisma.shoppingStore.findMany({
          where: { householdId },
          orderBy: [{ isDefault: "desc" }, { name: "asc" }],
        }),
        prisma.household.findUnique({
          where: { id: householdId },
          select: { servings: true },
        }),
      ]);

      const serializedStores = stores.map(serializeShoppingStore);
      const fallbackStoreId =
        serializedStores.find((store) => store.isDefault)?.id ?? null;

      const settings = preference
        ? serializeUserPreference(preference, fallbackStoreId)
        : {
            defaultViewMode: "by-day" as const,
            defaultDisplayStyle: "list" as const,
            startDay: 0,
            shoppingHorizon: DEFAULT_SHOPPING_HORIZON,
            showPantryWithIngredients: false,
            compactShoppingList: false,
            plannerTapOpensRecipe: false,
            defaultStoreId: fallbackStoreId,
          };

      return {
        // The household's portions are shared by its members, unlike the
        // rest, which is each user's own.
        settings: { ...settings, householdServings: household?.servings ?? null },
        stores: serializedStores,
      };
    }),

  updateShoppingSettings: protectedProcedure
    .input(UserPreferenceUpdate)
    .mutation(async ({ input, ctx }) => {
      const userId = ctx.user.id;
      const householdId = ctx.householdId;

      await ensureDefaultStore(householdId);

      let defaultStoreId = input.defaultStoreId ?? null;
      if (defaultStoreId) {
        const store = await prisma.shoppingStore.findFirst({
          where: { id: defaultStoreId, householdId },
        });
        if (!store) {
          throw new TRPCError({ code: "NOT_FOUND", message: "Valgt butikk finnes ikke" });
        }
        defaultStoreId = store.id;
      }

      const shoppingHorizon = toDbShoppingHorizon(input.shoppingHorizon);

      const updated = await prisma.userPreference.upsert({
        where: { userId },
        create: {
          userId,
          defaultViewMode: toDbViewMode(input.defaultViewMode) as any,
          defaultDisplayStyle: toDbDisplayStyle(input.defaultDisplayStyle) as any,
          startDay: input.startDay,
          shoppingHorizon,
          showPantryWithIngredients: input.showPantryWithIngredients,
          compactShoppingList: input.compactShoppingList ?? false,
          plannerTapOpensRecipe: input.plannerTapOpensRecipe ?? false,
          defaultStoreId,
        },
        update: {
          defaultViewMode: toDbViewMode(input.defaultViewMode) as any,
          defaultDisplayStyle: toDbDisplayStyle(input.defaultDisplayStyle) as any,
          startDay: input.startDay,
          showPantryWithIngredients: input.showPantryWithIngredients,
          // Optional so older clients that omit them leave the stored value alone.
          shoppingHorizon,
          compactShoppingList: input.compactShoppingList,
          plannerTapOpensRecipe: input.plannerTapOpensRecipe,
          defaultStoreId,
        },
      });

      const household =
        input.householdServings !== undefined
          ? await prisma.household.update({
              where: { id: householdId },
              data: { servings: input.householdServings },
              select: { servings: true },
            })
          : await prisma.household.findUnique({
              where: { id: householdId },
              select: { servings: true },
            });

      return {
        ...serializeUserPreference(updated, defaultStoreId),
        householdServings: household?.servings ?? null,
      };
    }),

  createShoppingStore: protectedProcedure
    .input(ShoppingStoreCreate)
    .mutation(async ({ input, ctx }) => {
      const householdId = ctx.householdId;

      await ensureDefaultStore(householdId);

      const categoryOrder = input.categoryOrder.map((category) =>
        normalizeIngredientCategory(category),
      );
      const uniqueCategories = new Set(categoryOrder);
      if (uniqueCategories.size !== STANDARD_STORE_CATEGORY_ORDER.length) {
        throw new Error(
          "Butikkrekkefølgen må inneholde hver kategori nøyaktig én gang",
        );
      }

      const normalizedName = input.name.trim();
      try {
        const created = await prisma.shoppingStore.create({
          data: {
            name: normalizedName,
            categoryOrder: categoryOrder as any,
            isDefault: false,
            householdId,
          },
        });
        return serializeShoppingStore(created);
      } catch (error: any) {
        if (error?.code === "P2002") {
          throw new TRPCError({ code: "CONFLICT", message: "Det finnes allerede en butikk med dette navnet" });
        }
        throw error;
      }
    }),

  shoppingList: protectedProcedure
    .input(shoppingListInputSchema.optional())
    .query(async ({ input, ctx }) => {
      const householdId = ctx.householdId;
      const args = shoppingListInputSchema.parse(input ?? {});
      const targetWeek = startOfWeek(args.weekStart);
      const weekStart = clampToFutureLimit(targetWeek);
      const includeNextWeek = Boolean(args.includeNextWeek);
      const lookaheadWeeks = args.lookaheadWeeks ?? (includeNextWeek ? 1 : 0);

      const weekStarts: Date[] = [weekStart];
      if (lookaheadWeeks > 0) {
        const maxFuture = maxAllowedFutureWeek();
        for (let i = 1; i <= lookaheadWeeks; i++) {
          const nextWeek = addWeeks(weekStart, i);
          if (nextWeek.getTime() <= maxFuture.getTime()) {
            weekStarts.push(nextWeek);
          }
        }
      }

      for (const week of weekStarts) {
        await ensureWeekIndex(prisma, week, householdId);
      }

      const householdServings =
        (
          await prisma.household.findUnique({
            where: { id: householdId },
            select: { servings: true },
          })
        )?.servings ?? null;

      const plans = await prisma.weekPlan.findMany({
        where: { weekStart: { in: weekStarts }, householdId },
        include: {
          entries: {
            include: {
              recipe: {
                include: {
                  ingredients: { include: { ingredient: true } },
                },
              },
            },
            orderBy: { dayIndex: "asc" },
          },
        },
      });

      const planMap = new Map<number, (typeof plans)[number]>();
      plans.forEach((plan) => {
        planMap.set(plan.weekStart.getTime(), plan);
      });

      const statuses = await prisma.shoppingState.findMany({
        where: {
          weekStart: { in: weekStarts },
          householdId,
        },
      });

      // Items are checked off per planned day within a week.
      const statusMap = new Map<string, Set<number>>();
      statuses.forEach((status) => {
        const key = `${status.weekStart.toISOString()}::${status.ingredientId}::${status.unit ?? ""}`;
        statusMap.set(key, new Set(status.checkedDayIndices ?? []));
      });

      type OccurrenceAccumulator = {
        weekStartISO: string;
        dayIndex: number;
        quantityTotal: number;
        hasQuantity: boolean;
        hasMissing: boolean;
      };

      type Accumulator = {
        ingredientId: string;
        name: string;
        unit: string | null;
        category: IngredientCategoryKey;
        sumQuantity: number;
        hasQuantities: boolean;
        hasMissingQuantities: boolean;
        details: {
          recipeId: string;
          recipeName: string;
          quantity: number | null;
          unit: string | null;
          notes: string | null;
          weekStart: string;
          dayIndex: number;
        }[];
        weeks: Set<string>;
        isPantryItem: boolean;
        occurrences: Map<string, OccurrenceAccumulator>;
      };

      const map = new Map<string, Accumulator>();

      for (const week of weekStarts) {
        const plan = planMap.get(week.getTime());
        for (const entry of plan?.entries ?? []) {
          if (!entry.recipe) continue;
          // FREEZER entries have a recipe reference but should not add ingredients to the shopping list
          if (entry.entryType === "FREEZER") continue;
          const recipe = toDTO(entry.recipe);
          // Recipes that state their portions are scaled to the household's.
          const factor = servingsFactor(recipe.servings, householdServings);
          for (const ingredient of recipe.ingredients) {
            const unit = ingredient.unit ?? null;
            const key = `${ingredient.ingredientId}::${unit ?? ""}`;
            if (!map.has(key)) {
              map.set(key, {
                ingredientId: ingredient.ingredientId,
                name: ingredient.name,
                unit,
                category: ingredient.category,
                sumQuantity: 0,
                hasQuantities: false,
                hasMissingQuantities: false,
                details: [],
                weeks: new Set<string>(),
                isPantryItem: ingredient.isPantryItem,
                occurrences: new Map<string, OccurrenceAccumulator>(),
              });
            }
            const acc = map.get(key)!;
            if (ingredient.isPantryItem) {
              acc.isPantryItem = true;
            }
            acc.category = normalizeIngredientCategory(ingredient.category);
            const quantity = scaleQuantity(ingredient.quantity, factor);
            if (quantity != null) {
              acc.sumQuantity += quantity;
              acc.hasQuantities = true;
            } else {
              acc.hasMissingQuantities = true;
            }
            const weekIso = week.toISOString();
            const dayIndex = entry.dayIndex ?? 0;
            acc.details.push({
              recipeId: recipe.id,
              recipeName: recipe.name,
              quantity,
              unit,
              notes: ingredient.notes,
              weekStart: weekIso,
              dayIndex,
            });
            acc.weeks.add(weekIso);
            const occurrenceKey = `${weekIso}::${dayIndex}`;
            if (!acc.occurrences.has(occurrenceKey)) {
              acc.occurrences.set(occurrenceKey, {
                weekStartISO: weekIso,
                dayIndex,
                quantityTotal: 0,
                hasQuantity: false,
                hasMissing: false,
              });
            }
            const occurrenceBucket = acc.occurrences.get(occurrenceKey)!;
            if (quantity != null) {
              occurrenceBucket.quantityTotal += quantity;
              occurrenceBucket.hasQuantity = true;
            } else {
              occurrenceBucket.hasMissing = true;
            }
          }
        }
      }

      // Ingredients the household already has in the freezer, so the list can
      // say they may not need buying.
      const listedIngredientIds = [
        ...new Set(Array.from(map.values(), (item) => item.ingredientId)),
      ];
      const freezerStock = listedIngredientIds.length
        ? await prisma.freezerIngredient.findMany({
          where: { householdId, ingredientId: { in: listedIngredientIds } },
          select: { ingredientId: true, quantity: true, note: true },
        })
        : [];
      const freezerByIngredient = new Map(
        freezerStock.map((stock) => [
          stock.ingredientId,
          { quantity: stock.quantity, note: stock.note ?? null },
        ]),
      );

      // Build a list of all planned days (recipe or takeaway) so the client
      // can show them even when a recipe has zero ingredients.
      const plannedDays: {
        weekStart: string;
        dayIndex: number;
        recipeName: string | null;
        entryType: string;
        dateISO: string;
        weekdayLabel: string;
        longLabel: string;
        shortLabel: string;
      }[] = [];
      for (const week of weekStarts) {
        const plan = planMap.get(week.getTime());
        for (const entry of plan?.entries ?? []) {
          const weekIso = week.toISOString();
          const dayIndex = entry.dayIndex ?? 0;
          const entryType = entry.entryType ?? (entry.recipe ? "RECIPE" : "EMPTY");
          if (entryType === "RECIPE" || entryType === "TAKEAWAY" || entryType === "FREEZER") {
            const recipeName = entry.recipe ? toDTO(entry.recipe).name : null;
            const labels = describeOccurrence(weekIso, dayIndex);
            plannedDays.push({
              weekStart: weekIso,
              dayIndex,
              recipeName,
              entryType,
              ...labels,
            });
          }
        }
      }

      const items = Array.from(map.values())
        .map((item) => {
          const occurrenceArray = Array.from(item.occurrences.values());
          const firstCheckedByWeek = new Map<string, number>();
          const occurrences = occurrenceArray
            .map((occurrence) => {
              const labels = describeOccurrence(
                occurrence.weekStartISO,
                occurrence.dayIndex,
              );
              const statusKeyByWeek = `${occurrence.weekStartISO}::${item.ingredientId}::${item.unit ?? ""}`;
              const checkedDays = statusMap.get(statusKeyByWeek);
              const isChecked = checkedDays?.has(occurrence.dayIndex) ?? false;
              if (checkedDays && checkedDays.size > 0) {
                firstCheckedByWeek.set(
                  occurrence.weekStartISO,
                  Math.min(...checkedDays),
                );
              }
              return {
                weekStart: occurrence.weekStartISO,
                dayIndex: occurrence.dayIndex,
                dateISO: labels.dateISO,
                weekdayLabel: labels.weekdayLabel,
                longLabel: labels.longLabel,
                shortLabel: labels.shortLabel,
                quantity: occurrence.hasQuantity
                  ? occurrence.quantityTotal
                  : null,
                hasMissingQuantities: occurrence.hasMissing,
                checked: isChecked,
              };
            })
            .sort((a, b) => a.dateISO.localeCompare(b.dateISO));

          const isItemChecked =
            occurrenceArray.length > 0
              ? occurrenceArray.every((occurrence) => {
                const statusKeyByWeek = `${occurrence.weekStartISO}::${item.ingredientId}::${item.unit ?? ""}`;
                return (
                  statusMap.get(statusKeyByWeek)?.has(occurrence.dayIndex) ??
                  false
                );
              })
              : Array.from(item.weeks.values()).every(
                (weekIso) =>
                  (statusMap.get(
                    `${weekIso}::${item.ingredientId}::${item.unit ?? ""}`,
                  )?.size ?? 0) > 0,
              );

          const firstCheckedOccurrences = Array.from(
            firstCheckedByWeek.entries(),
          ).map(([weekStartISO, dayIndex]) => ({
            weekStart: weekStartISO,
            dayIndex,
          }));

          return {
            ingredientId: item.ingredientId,
            name: item.name,
            unit: item.unit,
            category: item.category,
            totalQuantity: item.hasQuantities ? item.sumQuantity : null,
            hasMissingQuantities: item.hasMissingQuantities,
            details: item.details,
            weekStarts: Array.from(item.weeks.values()),
            occurrences,
            checked: isItemChecked,
            isPantryItem: item.isPantryItem,
            // Whole pieces or packs of this ingredient in the freezer.
            inFreezer: freezerByIngredient.get(item.ingredientId) ?? null,
            firstCheckedOccurrences,
          };
        })
        .sort((a, b) =>
          a.name.localeCompare(b.name, "nb", { sensitivity: "base" }),
        );

      // Include extra shopping items scoped to this household.
      await purgeExpiredDeals(householdId);
      const extraItems = await prisma.extraShoppingItem.findMany({
        where: { householdId },
        include: { catalogItem: { include: { deal: true } } },
        orderBy: { updatedAt: "desc" },
      });
      const categoryByCatalogId = await fetchExtraCatalogCategoryMap(
        extraItems.map((item) => item.catalogItemId),
      );

      const seenCatalog = new Set<string>();
      const extras = extraItems
        .filter((item) => {
          if (seenCatalog.has(item.catalogItemId)) {
            return false;
          }
          seenCatalog.add(item.catalogItemId);
          return true;
        })
        .map((e) => {
          const category = categoryByCatalogId.get(e.catalogItemId) ?? null;
          return {
            id: e.id,
            name: e.catalogItem.name,
            weekStart: e.weekStart.toISOString(),
            checked: e.checked,
            updatedAt: e.updatedAt.toISOString(),
            category,
            hasCategory: category !== null,
            // A store offer on this item, set through the MCP server.
            deal: e.catalogItem.deal ? toDealDTO(e.catalogItem.deal) : null,
          };
        });

      return {
        weekStart: weekStart.toISOString(),
        includedWeekStarts: weekStarts.map((week) => week.toISOString()),
        householdServings,
        items,
        extras,
        plannedDays,
      };
    }),

  updateShoppingItem: protectedProcedure
    .input(
      z.object({
        ingredientId: z.string().uuid(),
        unit: z.string().nullable().optional(),
        weeks: z.array(z.string()).optional(),
        occurrences: z
          .array(
            z.object({
              weekStart: z.string(),
              dayIndex: z.number().int().min(0).max(6),
            }),
          )
          .optional(),
        checked: z.boolean(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const householdId = ctx.householdId;
      const unitKey = input.unit ?? ""; // alltid string
      const weekMeta = new Map<number, { week: Date; dayIndices: number[] }>();

      for (const occurrence of input.occurrences ?? []) {
        const week = startOfWeek(occurrence.weekStart);
        const key = week.getTime();
        if (!weekMeta.has(key)) {
          weekMeta.set(key, { week, dayIndices: [] });
        }
        weekMeta.get(key)!.dayIndices.push(occurrence.dayIndex);
      }

      for (const week of input.weeks ?? []) {
        const normalized = startOfWeek(week);
        const key = normalized.getTime();
        if (!weekMeta.has(key)) {
          weekMeta.set(key, { week: normalized, dayIndices: [] });
        }
      }

      if (weekMeta.size === 0) {
        throw new Error("Mangler uke for oppdatering av handleliste");
      }

      const weekEntries = Array.from(weekMeta.values());

      // Read-modify-write per week inside one transaction: named days are
      // added to or removed from the checked set, while a week without days
      // checks or clears every day in it.
      await prisma.$transaction(async (tx) => {
        for (const { week, dayIndices } of weekEntries) {
          // Two shoppers checking different days of the same item at once
          // would otherwise both start from the same set and one day would
          // be lost; the lock makes them take turns.
          await tx.$executeRaw(
            Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`shopping-state:${householdId}:${week.toISOString()}:${input.ingredientId}:${unitKey}`}, 0))`,
          );
          const where = {
            weekStart_ingredientId_unit_householdId: {
              weekStart: week,
              ingredientId: input.ingredientId,
              unit: unitKey,
              householdId,
            },
          };
          const existing = await tx.shoppingState.findUnique({ where });
          const days = new Set<number>(existing?.checkedDayIndices ?? []);

          if (dayIndices.length > 0) {
            for (const dayIndex of dayIndices) {
              if (input.checked) days.add(dayIndex);
              else days.delete(dayIndex);
            }
          } else {
            days.clear();
            if (input.checked) {
              for (const dayIndex of DAYS) days.add(dayIndex);
            }
          }

          const checkedDayIndices = Array.from(days).sort((a, b) => a - b);
          const state = {
            checked: checkedDayIndices.length > 0,
            firstCheckedDayIndex: checkedDayIndices[0] ?? null,
            checkedDayIndices,
          };

          await tx.shoppingState.upsert({
            where,
            create: {
              weekStart: week,
              ingredientId: input.ingredientId,
              unit: unitKey,
              householdId,
              ...state,
            },
            update: state,
          });
        }
      });

      return { ok: true };
    }),

  saveWeekPlan: protectedProcedure
    .input(WeekPlanInput)
    .mutation(async ({ input, ctx }) => {
      const householdId = ctx.householdId;
      const { weekStart: weekStartString, days } = input;
      if (days.length !== 7) {
        throw new Error("days must have length 7");
      }

      const weekStart = startOfWeek(weekStartString);
      enforceFutureLimit(weekStart);
      const persisted = await writeWeekPlan(weekStart, days, householdId, {
        by: "user",
        userId: ctx.user.id,
      });

      const pool = await fetchAllRecipes();
      const suggestions = buildSuggestionBuckets(pool, []);

      return composeWeekResponse({
        weekStart,
        updatedAt: persisted.plan.updatedAt,
        entries: persisted.entries,
        dayChanges: persisted.dayChanges,
        suggestions,
      });
    }),

  extraCatalogList: protectedProcedure.query(async ({ ctx }) => {
    const householdId = ctx.householdId;
    const rows = await prisma.extraItemCatalog.findMany({
      where: { householdId },
      orderBy: { name: "asc" },
      include: { _count: { select: { extras: true } } },
    });
    const categoryMap = await fetchExtraCatalogCategoryMap(
      rows.map((item) => item.id),
    );
    return rows.map((item) => ({
      id: item.id,
      name: item.name,
      usageCount: item._count.extras,
      category: categoryMap.get(item.id) ?? null,
    }));
  }),

  extraCatalogBulkUpdateCategories: protectedProcedure
    .input(ExtraCatalogBulkCategoryUpdate)
    .output(z.object({ count: z.number().int() }))
    .mutation(async ({ input, ctx }) => {
      const householdId = ctx.householdId;
      let count = 0;

      for (const update of input.updates) {
        const normalizedCategory =
          normalizeOptionalIngredientCategory(update.category);
        try {
          const affectedRows =
            normalizedCategory == null
              ? await prisma.$executeRaw(
                Prisma.sql`
                  UPDATE "ExtraItemCatalog"
                  SET "category" = NULL
                  WHERE "id" = ${update.id}::uuid
                    AND "householdId" = ${householdId}::uuid
                `,
              )
              : await prisma.$executeRaw(
                Prisma.sql`
                  UPDATE "ExtraItemCatalog"
                  SET "category" = ${normalizedCategory}::"IngredientCategory"
                  WHERE "id" = ${update.id}::uuid
                    AND "householdId" = ${householdId}::uuid
                `,
              );
          if (Number(affectedRows) > 0) {
            count += 1;
          }
        } catch (_error: unknown) {
          // Skip records that cannot be updated so bulk operations continue.
        }
      }

      return { count };
    }),

  extraCatalogListPotentialDuplicates: protectedProcedure
    .output(z.array(z.array(z.object({
      id: z.string().uuid(),
      name: z.string(),
      usageCount: z.number().int(),
      category: z.string().nullable(),
    }))))
    .query(async ({ ctx }) => {
      const householdId = ctx.householdId;
      const allItems = await prisma.extraItemCatalog.findMany({
        where: { householdId },
        orderBy: { name: "asc" },
        include: { _count: { select: { extras: true } } },
      });
      const categoryMap = await fetchExtraCatalogCategoryMap(
        allItems.map((item) => item.id),
      );

      return findDuplicateGroups(
        allItems.map((item) => ({
          id: item.id,
          name: item.name,
          usageCount: item._count.extras,
          category: categoryMap.get(item.id) ?? null,
        })),
      );
    }),

  extraCatalogMerge: protectedProcedure
    .input(z.object({
      keepId: z.string().uuid(),
      mergeIds: z.array(z.string().uuid()).min(1),
    }))
    .output(z.object({ mergedCount: z.number().int(), updatedItems: z.number().int() }))
    .mutation(async ({ input, ctx }) => {
      const householdId = ctx.householdId;
      const { keepId, mergeIds } = input;
      const uniqueMergeIds = [...new Set(mergeIds.filter((id) => id !== keepId))];
      if (uniqueMergeIds.length === 0) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "No items to merge" });
      }

      const keep = await prisma.extraItemCatalog.findFirst({
        where: { id: keepId, householdId },
      });
      if (!keep) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Keep item not found" });
      }

      // Verify all merge items belong to this household
      const verifiedMergeItems = await prisma.extraItemCatalog.findMany({
        where: { id: { in: uniqueMergeIds }, householdId },
        select: { id: true },
      });
      const verifiedMergeIds = verifiedMergeItems.map((item) => item.id);
      if (verifiedMergeIds.length === 0) {
        throw new TRPCError({ code: "NOT_FOUND", message: "No valid items to merge" });
      }

      let updatedItems = 0;

      await prisma.$transaction(async (tx) => {
        const mergeLinks = await tx.extraShoppingItem.findMany({
          where: { catalogItemId: { in: verifiedMergeIds }, householdId },
        });

        const keepLinks = await tx.extraShoppingItem.findMany({
          where: { catalogItemId: keepId, householdId },
        });
        const keepWeeks = new Set(keepLinks.map((l) => l.weekStart.getTime()));

        for (const link of mergeLinks) {
          if (keepWeeks.has(link.weekStart.getTime())) {
            await tx.extraShoppingItem.delete({ where: { id: link.id } });
          } else {
            await tx.extraShoppingItem.update({
              where: { id: link.id },
              data: { catalogItemId: keepId },
            });
            keepWeeks.add(link.weekStart.getTime());
            updatedItems++;
          }
        }

        // Repoint package items referencing merged catalog entries
        const mergePackageItems = await tx.shoppingPackageItem.findMany({
          where: { extraItemCatalogId: { in: verifiedMergeIds } },
        });
        const keepPackageIds = new Set(
          (
            await tx.shoppingPackageItem.findMany({
              where: { extraItemCatalogId: keepId },
              select: { packageId: true },
            })
          ).map((p) => p.packageId),
        );
        for (const pi of mergePackageItems) {
          if (keepPackageIds.has(pi.packageId)) {
            await tx.shoppingPackageItem.delete({ where: { id: pi.id } });
          } else {
            await tx.shoppingPackageItem.update({
              where: { id: pi.id },
              data: { extraItemCatalogId: keepId, displayName: keep.name },
            });
            keepPackageIds.add(pi.packageId);
          }
        }

        // A store offer follows its item. The kept entry's own offer wins;
        // otherwise it takes over the merged offer that runs longest.
        // Deleting the merged entries below drops whatever is left.
        const keepDeal = await tx.shoppingDeal.findUnique({
          where: { catalogItemId: keepId },
        });
        if (!keepDeal) {
          const moved = await tx.shoppingDeal.findFirst({
            where: { catalogItemId: { in: verifiedMergeIds }, householdId },
            orderBy: { validTo: "desc" },
          });
          if (moved) {
            await tx.shoppingDeal.update({
              where: { id: moved.id },
              data: {
                catalogItemId: keepId,
                // The kept item may have been on the list in its own right.
                addedByDeal:
                  moved.addedByDeal && !keepLinks.some((l) => !l.checked),
              },
            });
          }
        }

        await tx.extraItemCatalog.deleteMany({
          where: { id: { in: verifiedMergeIds }, householdId },
        });
      });

      return { mergedCount: verifiedMergeIds.length, updatedItems };
    }),

  // Suggest extra items by prefix
  extraSuggest: protectedProcedure
    .input(ExtraItemSuggest.optional())
    .query(async ({ input, ctx }) => {
      const householdId = ctx.householdId;
      const q = (input?.search ?? "").trim();
      if (!q) {
        return [] as {
          id: string;
          name: string;
          category: IngredientCategoryKey | null;
          hasCategory: boolean;
        }[];
      }
      const all = await prisma.extraItemCatalog.findMany({
        where: { name: { contains: q, mode: "insensitive" }, householdId },
        orderBy: { name: "asc" },
        take: 20,
      });
      const categoryMap = await fetchExtraCatalogCategoryMap(
        all.map((item) => item.id),
      );
      return all.map((x) => {
        const category = categoryMap.get(x.id) ?? null;
        return {
          id: x.id,
          name: x.name,
          category,
          hasCategory: category !== null,
        };
      });
    }),

  // Add an extra item to the current week's list (upsert into catalog)
  extraAdd: protectedProcedure
    .input(ExtraItemUpsert)
    .mutation(async ({ input, ctx }) => {
      const householdId = ctx.householdId;
      const name = input.name.trim();
      const catalog = await prisma.extraItemCatalog.upsert({
        where: { name_householdId: { name, householdId } },
        update: {},
        create: { name, householdId },
      });
      return { id: catalog.id, name: catalog.name };
    }),

  // Toggle or set check on an extra item for a given week
  extraToggle: protectedProcedure
    .input(ExtraShoppingToggle)
    .mutation(async ({ input, ctx }) => {
      const householdId = ctx.householdId;
      const catalog = await prisma.extraItemCatalog.upsert({
        where: { name_householdId: { name: input.name.trim(), householdId } },
        update: {},
        create: { name: input.name.trim(), householdId },
      });
      const existing = await prisma.extraShoppingItem.findFirst({
        where: { catalogItemId: catalog.id, householdId },
        orderBy: { updatedAt: "desc" },
      });
      const checked = input.checked ?? !existing?.checked;

      const saved = await prisma.$transaction(async (tx) => {
        const globalRow = await tx.extraShoppingItem.upsert({
          where: {
            weekStart_catalogItemId_householdId: {
              weekStart: GLOBAL_EXTRA_WEEK_START,
              catalogItemId: catalog.id,
              householdId,
            },
          },
          create: {
            weekStart: GLOBAL_EXTRA_WEEK_START,
            catalogItemId: catalog.id,
            checked,
            householdId,
          },
          update: { checked },
        });

        await tx.extraShoppingItem.updateMany({
          where: {
            catalogItemId: catalog.id,
            householdId,
            NOT: { id: globalRow.id },
          },
          data: { checked },
        });

        return globalRow;
      });

      return { id: saved.id, checked: saved.checked };
    }),

  // Remove an extra item from a specific week (keeps catalog)
  extraRemove: protectedProcedure
    .input(ExtraShoppingRemove)
    .mutation(async ({ input, ctx }) => {
      const householdId = ctx.householdId;
      const catalog = await prisma.extraItemCatalog.findFirst({
        where: { name: input.name.trim(), householdId },
      });
      if (!catalog) return { ok: true };
      await prisma.$transaction([
        prisma.extraShoppingItem.deleteMany({
          where: { catalogItemId: catalog.id, householdId },
        }),
        // An offer has no meaning without its item on the list.
        prisma.shoppingDeal.deleteMany({
          where: { catalogItemId: catalog.id, householdId },
        }),
      ]);
      return { ok: true };
    }),

  // ─── Shopping Packages ─────────────────────────────────────────────

  // List all packages
  packageList: protectedProcedure.query(async ({ ctx }) => {
    const householdId = ctx.householdId;
    const packages = await prisma.shoppingPackage.findMany({
      where: { householdId },
      orderBy: { name: "asc" },
      include: {
        items: {
          orderBy: { displayName: "asc" },
        },
      },
    });
    return packages.map((pkg) => ({
      id: pkg.id,
      name: pkg.name,
      items: pkg.items.map((item) => ({
        id: item.id,
        displayName: item.displayName,
        extraItemCatalogId: item.extraItemCatalogId,
        ingredientId: item.ingredientId,
      })),
    }));
  }),

  // Get a single package by ID
  packageGet: protectedProcedure
    .input(ShoppingPackageById)
    .query(async ({ input, ctx }) => {
      const householdId = ctx.householdId;
      const pkg = await prisma.shoppingPackage.findFirst({
        where: { id: input.id, householdId },
        include: { items: { orderBy: { displayName: "asc" } } },
      });
      if (!pkg) throw new TRPCError({ code: "NOT_FOUND" });
      return {
        id: pkg.id,
        name: pkg.name,
        items: pkg.items.map((item) => ({
          id: item.id,
          displayName: item.displayName,
          extraItemCatalogId: item.extraItemCatalogId,
          ingredientId: item.ingredientId,
        })),
      };
    }),

  // Create a package
  packageCreate: protectedProcedure
    .input(ShoppingPackageCreate)
    .mutation(async ({ input, ctx }) => {
      const householdId = ctx.householdId;
      const pkg = await prisma.shoppingPackage.create({
        data: {
          name: input.name.trim(),
          householdId,
          items: {
            create: input.items.map((item) => ({
              displayName: item.displayName.trim(),
              extraItemCatalogId: item.extraItemCatalogId ?? null,
              ingredientId: item.ingredientId ?? null,
            })),
          },
        },
        include: { items: true },
      });
      return { id: pkg.id, name: pkg.name, itemCount: pkg.items.length };
    }),

  // Update a package (name and/or items)
  packageUpdate: protectedProcedure
    .input(ShoppingPackageUpdate)
    .mutation(async ({ input, ctx }) => {
      const householdId = ctx.householdId;
      const existing = await prisma.shoppingPackage.findFirst({
        where: { id: input.id, householdId },
      });
      if (!existing) throw new TRPCError({ code: "NOT_FOUND" });

      await prisma.$transaction(async (tx) => {
        if (input.name) {
          await tx.shoppingPackage.update({
            where: { id: input.id },
            data: { name: input.name.trim() },
          });
        }
        if (input.items) {
          // Replace all items
          await tx.shoppingPackageItem.deleteMany({
            where: { packageId: input.id },
          });
          if (input.items.length > 0) {
            await tx.shoppingPackageItem.createMany({
              data: input.items.map((item) => ({
                packageId: input.id,
                displayName: item.displayName.trim(),
                extraItemCatalogId: item.extraItemCatalogId ?? null,
                ingredientId: item.ingredientId ?? null,
              })),
            });
          }
        }
      });

      return { ok: true };
    }),

  // Delete a package
  packageDelete: protectedProcedure
    .input(ShoppingPackageById)
    .mutation(async ({ input, ctx }) => {
      const householdId = ctx.householdId;
      const existing = await prisma.shoppingPackage.findFirst({
        where: { id: input.id, householdId },
      });
      if (!existing) return { ok: true };
      await prisma.shoppingPackage.delete({ where: { id: existing.id } });
      return { ok: true };
    }),

  // Suggest packages matching a search string (for the shopping list dialog)
  packageSuggest: protectedProcedure
    .input(ShoppingPackageSuggest.optional())
    .query(async ({ input, ctx }) => {
      const householdId = ctx.householdId;
      const q = (input?.search ?? "").trim();
      if (!q) return [] as { id: string; name: string; itemCount: number }[];
      const packages = await prisma.shoppingPackage.findMany({
        where: { name: { contains: q, mode: "insensitive" }, householdId },
        orderBy: { name: "asc" },
        take: 10,
        include: { _count: { select: { items: true } } },
      });
      return packages.map((pkg) => ({
        id: pkg.id,
        name: pkg.name,
        itemCount: pkg._count.items,
      }));
    }),

  // Expand a package: add all its items to the shopping list as extras
  packageExpand: protectedProcedure
    .input(
      z.object({
        packageId: z.string().uuid(),
        weekStart: z.string().min(1),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const householdId = ctx.householdId;
      const pkg = await prisma.shoppingPackage.findFirst({
        where: { id: input.packageId, householdId },
        include: { items: true },
      });
      if (!pkg) throw new TRPCError({ code: "NOT_FOUND" });

      const weekStartDate = startOfWeek(input.weekStart);
      const addedNames: string[] = [];
      const names = pkg.items.map((item) => {
        const name = item.displayName.trim();
        addedNames.push(name);
        return name;
      });

      const uniqueNames = Array.from(new Set(names));

      if (uniqueNames.length > 0) {
        // Resolve existing catalog entries scoped to this household
        const existingCatalog = await prisma.extraItemCatalog.findMany({
          where: { name: { in: uniqueNames }, householdId },
        });
        const existingNames = new Set(existingCatalog.map((c) => c.name));
        const missingNames = uniqueNames.filter(
          (name) => !existingNames.has(name),
        );

        // Insert missing catalog entries for this household
        if (missingNames.length > 0) {
          await prisma.extraItemCatalog.createMany({
            data: missingNames.map((name) => ({ name, householdId })),
            skipDuplicates: true,
          });
        }

        // Fetch all catalog entries for the involved names in this household
        const allCatalog = await prisma.extraItemCatalog.findMany({
          where: { name: { in: uniqueNames }, householdId },
        });
        const catalogByName = new Map<string, string>(
          allCatalog.map((c) => [c.name, c.id]),
        );

        // Batch all upserts in a single transaction
        const txOps: Prisma.PrismaPromise<unknown>[] = [];
        for (const name of uniqueNames) {
          const catalogId = catalogByName.get(name);
          if (!catalogId) continue;

          // Global unchecked item
          txOps.push(
            prisma.extraShoppingItem.upsert({
              where: {
                weekStart_catalogItemId_householdId: {
                  weekStart: GLOBAL_EXTRA_WEEK_START,
                  catalogItemId: catalogId,
                  householdId,
                },
              },
              create: {
                weekStart: GLOBAL_EXTRA_WEEK_START,
                catalogItemId: catalogId,
                householdId,
                checked: false,
              },
              update: { checked: false },
            }),
          );

          // Week-specific row for display
          txOps.push(
            prisma.extraShoppingItem.upsert({
              where: {
                weekStart_catalogItemId_householdId: {
                  weekStart: weekStartDate,
                  catalogItemId: catalogId,
                  householdId,
                },
              },
              create: {
                weekStart: weekStartDate,
                catalogItemId: catalogId,
                householdId,
                checked: false,
              },
              update: {},
            }),
          );
        }

        if (txOps.length > 0) {
          await prisma.$transaction(txOps);
        }
      }

      return { addedNames };
    }),
});
