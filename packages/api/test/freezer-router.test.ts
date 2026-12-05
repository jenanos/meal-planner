import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    freezerItem: {
      findMany: vi.fn(),
      deleteMany: vi.fn(),
      upsert: vi.fn(),
      update: vi.fn(),
    },
    freezerIngredient: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      findUniqueOrThrow: vi.fn(),
      deleteMany: vi.fn(),
      upsert: vi.fn(),
      updateMany: vi.fn(),
    },
    recipe: {
      findUniqueOrThrow: vi.fn(),
      findMany: vi.fn(),
    },
    $transaction: vi.fn(),
  },
}));

vi.mock("@repo/database", () => ({
  prisma: prismaMock,
}));

import { freezerRouter, rankFreezerMatches } from "../src/routers/freezer";

const HOUSEHOLD_ID = "00000000-0000-0000-0000-000000000100";
const USER = {
  id: "00000000-0000-0000-0000-000000000101",
  email: "user@example.com",
  name: "Test User",
  role: "USER" as const,
};

const createCaller = (
  ctx: Partial<{ user: typeof USER | null; householdId: string | null }> = {}
) =>
  freezerRouter.createCaller({
    user: USER,
    householdId: HOUSEHOLD_ID,
    ...ctx,
  });

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("freezer router", () => {
  it("lists household freezer items", async () => {
    prismaMock.freezerItem.findMany.mockResolvedValueOnce([
      {
        id: "00000000-0000-0000-0000-000000000001",
        recipeId: "00000000-0000-0000-0000-000000000201",
        quantity: 2,
        frozenAt: new Date("2024-01-01T00:00:00.000Z"),
        expiresAt: new Date("2024-03-01T00:00:00.000Z"),
        recipe: {
          id: "00000000-0000-0000-0000-000000000201",
          name: "Fiskegrateng",
          category: "FISK",
        },
      },
    ]);

    const result = await createCaller().list();

    expect(prismaMock.freezerItem.findMany).toHaveBeenCalledWith({
      where: { householdId: HOUSEHOLD_ID },
      include: { recipe: { select: { id: true, name: true, category: true } } },
      orderBy: { recipe: { name: "asc" } },
    });
    expect(result).toEqual([
      {
        id: "00000000-0000-0000-0000-000000000001",
        recipeId: "00000000-0000-0000-0000-000000000201",
        recipeName: "Fiskegrateng",
        recipeCategory: "FISK",
        quantity: 2,
        frozenAt: "2024-01-01T00:00:00.000Z",
        expiresAt: "2024-03-01T00:00:00.000Z",
      },
    ]);
  });

  it("removes items when upsert quantity is zero", async () => {
    prismaMock.freezerItem.deleteMany.mockResolvedValueOnce({ count: 1 });

    const result = await createCaller().upsert({
      recipeId: "00000000-0000-0000-0000-000000000202",
      quantity: 0,
    });

    expect(prismaMock.freezerItem.deleteMany).toHaveBeenCalledWith({
      where: {
        recipeId: "00000000-0000-0000-0000-000000000202",
        householdId: HOUSEHOLD_ID,
      },
    });
    expect(result).toBeNull();
  });

  it("upserts items with computed expiry dates", async () => {
    const frozenAt = new Date("2024-01-15T00:00:00.000Z");
    const expectedExpiresAt = new Date(frozenAt);
    expectedExpiresAt.setMonth(expectedExpiresAt.getMonth() + 4);

    prismaMock.recipe.findUniqueOrThrow.mockResolvedValueOnce({
      id: "00000000-0000-0000-0000-000000000203",
      name: "Kyllinggryte",
      category: "KYLLING",
    });
    prismaMock.freezerItem.upsert.mockResolvedValueOnce({
      id: "00000000-0000-0000-0000-000000000002",
      recipeId: "00000000-0000-0000-0000-000000000203",
      quantity: 3,
      frozenAt,
      expiresAt: expectedExpiresAt,
      recipe: {
        id: "00000000-0000-0000-0000-000000000203",
        name: "Kyllinggryte",
        category: "KYLLING",
      },
    });

    const result = await createCaller().upsert({
      recipeId: "00000000-0000-0000-0000-000000000203",
      quantity: 3,
      frozenAt: "2024-01-15T00:00:00.000Z",
    });

    expect(prismaMock.recipe.findUniqueOrThrow).toHaveBeenCalledWith({
      where: { id: "00000000-0000-0000-0000-000000000203" },
      select: { id: true, name: true, category: true },
    });
    expect(prismaMock.freezerItem.upsert).toHaveBeenCalledWith({
      where: {
        recipeId_householdId: {
          recipeId: "00000000-0000-0000-0000-000000000203",
          householdId: HOUSEHOLD_ID,
        },
      },
      update: {
        quantity: 3,
        frozenAt,
      },
      create: {
        recipeId: "00000000-0000-0000-0000-000000000203",
        householdId: HOUSEHOLD_ID,
        quantity: 3,
        frozenAt,
        expiresAt: expectedExpiresAt,
      },
      include: { recipe: { select: { id: true, name: true, category: true } } },
    });
    expect(result).toEqual({
      id: "00000000-0000-0000-0000-000000000002",
      recipeId: "00000000-0000-0000-0000-000000000203",
      recipeName: "Kyllinggryte",
      recipeCategory: "KYLLING",
      quantity: 3,
      frozenAt: "2024-01-15T00:00:00.000Z",
      expiresAt: expectedExpiresAt.toISOString(),
    });
  });

  it("updates freezer dates", async () => {
    prismaMock.freezerItem.update.mockResolvedValueOnce({
      id: "00000000-0000-0000-0000-000000000003",
      recipeId: "00000000-0000-0000-0000-000000000204",
      quantity: 1,
      frozenAt: new Date("2024-02-01T00:00:00.000Z"),
      expiresAt: new Date("2024-06-01T00:00:00.000Z"),
      recipe: {
        id: "00000000-0000-0000-0000-000000000204",
        name: "Lasagne",
        category: "ANNET",
      },
    });

    const result = await createCaller().updateDates({
      recipeId: "00000000-0000-0000-0000-000000000204",
      frozenAt: "2024-02-01T00:00:00.000Z",
      expiresAt: "2024-06-01T00:00:00.000Z",
    });

    expect(prismaMock.freezerItem.update).toHaveBeenCalledWith({
      where: {
        recipeId_householdId: {
          recipeId: "00000000-0000-0000-0000-000000000204",
          householdId: HOUSEHOLD_ID,
        },
      },
      data: {
        frozenAt: new Date("2024-02-01T00:00:00.000Z"),
        expiresAt: new Date("2024-06-01T00:00:00.000Z"),
      },
      include: { recipe: { select: { id: true, name: true, category: true } } },
    });
    expect(result.expiresAt).toBe("2024-06-01T00:00:00.000Z");
  });

  it("removes freezer items explicitly", async () => {
    prismaMock.freezerItem.deleteMany.mockResolvedValueOnce({ count: 1 });

    const result = await createCaller().remove({
      recipeId: "00000000-0000-0000-0000-000000000205",
    });

    expect(prismaMock.freezerItem.deleteMany).toHaveBeenCalledWith({
      where: {
        recipeId: "00000000-0000-0000-0000-000000000205",
        householdId: HOUSEHOLD_ID,
      },
    });
    expect(result).toEqual({ success: true });
  });

  it("decrements by deleting single-quantity items", async () => {
    const tx = {
      freezerItem: {
        deleteMany: vi.fn().mockResolvedValueOnce({ count: 1 }),
        updateMany: vi.fn(),
        findFirst: vi.fn(),
      },
    };
    prismaMock.$transaction.mockImplementationOnce(async (callback) => callback(tx));

    const result = await createCaller().decrement({
      recipeId: "00000000-0000-0000-0000-000000000206",
    });

    expect(tx.freezerItem.deleteMany).toHaveBeenCalledWith({
      where: {
        recipeId: "00000000-0000-0000-0000-000000000206",
        householdId: HOUSEHOLD_ID,
        quantity: 1,
      },
    });
    expect(tx.freezerItem.updateMany).not.toHaveBeenCalled();
    expect(result).toBeNull();
  });

  it("decrements multi-quantity items and returns the updated row", async () => {
    const tx = {
      freezerItem: {
        deleteMany: vi.fn().mockResolvedValueOnce({ count: 0 }),
        updateMany: vi.fn().mockResolvedValueOnce({ count: 1 }),
        findFirst: vi.fn().mockResolvedValueOnce({
          id: "00000000-0000-0000-0000-000000000004",
          recipeId: "00000000-0000-0000-0000-000000000207",
          quantity: 2,
        }),
      },
    };
    prismaMock.$transaction.mockImplementationOnce(async (callback) => callback(tx));

    const result = await createCaller().decrement({
      recipeId: "00000000-0000-0000-0000-000000000207",
    });

    expect(tx.freezerItem.updateMany).toHaveBeenCalledWith({
      where: {
        recipeId: "00000000-0000-0000-0000-000000000207",
        householdId: HOUSEHOLD_ID,
        quantity: { gt: 1 },
      },
      data: { quantity: { decrement: 1 } },
    });
    expect(result).toEqual({
      id: "00000000-0000-0000-0000-000000000004",
      recipeId: "00000000-0000-0000-0000-000000000207",
      quantity: 2,
    });
  });

  it("returns null when decrement finds nothing to update", async () => {
    const tx = {
      freezerItem: {
        deleteMany: vi.fn().mockResolvedValueOnce({ count: 0 }),
        updateMany: vi.fn().mockResolvedValueOnce({ count: 0 }),
        findFirst: vi.fn(),
      },
    };
    prismaMock.$transaction.mockImplementationOnce(async (callback) => callback(tx));

    const result = await createCaller().decrement({
      recipeId: "00000000-0000-0000-0000-000000000208",
    });

    expect(result).toBeNull();
    expect(tx.freezerItem.findFirst).not.toHaveBeenCalled();
  });

  it("increments freezer items and computes default expiry", async () => {
    vi.useFakeTimers();
    const frozenAt = new Date("2024-03-10T00:00:00.000Z");
    const expectedExpiresAt = new Date(frozenAt);
    expectedExpiresAt.setMonth(expectedExpiresAt.getMonth() + 2);
    vi.setSystemTime(frozenAt);

    prismaMock.recipe.findUniqueOrThrow.mockResolvedValueOnce({
      id: "00000000-0000-0000-0000-000000000209",
      name: "Torsk",
      category: "FISK",
    });
    prismaMock.freezerItem.upsert.mockResolvedValueOnce({
      id: "00000000-0000-0000-0000-000000000005",
      recipeId: "00000000-0000-0000-0000-000000000209",
      quantity: 4,
    });

    const result = await createCaller().increment({
      recipeId: "00000000-0000-0000-0000-000000000209",
    });

    expect(prismaMock.freezerItem.upsert).toHaveBeenCalledWith({
      where: {
        recipeId_householdId: {
          recipeId: "00000000-0000-0000-0000-000000000209",
          householdId: HOUSEHOLD_ID,
        },
      },
      update: { quantity: { increment: 1 } },
      create: {
        recipeId: "00000000-0000-0000-0000-000000000209",
        householdId: HOUSEHOLD_ID,
        quantity: 1,
        frozenAt,
        expiresAt: expectedExpiresAt,
      },
    });
    expect(result).toEqual({
      id: "00000000-0000-0000-0000-000000000005",
      recipeId: "00000000-0000-0000-0000-000000000209",
      quantity: 4,
    });
  });

  it("requires authentication and household membership", async () => {
    await expect(
      createCaller({ user: null, householdId: null }).list()
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });
});

const MINCE_ID = "00000000-0000-0000-0000-000000000301";
const PEAS_ID = "00000000-0000-0000-0000-000000000302";
const SALT_ID = "00000000-0000-0000-0000-000000000303";
const ONION_ID = "00000000-0000-0000-0000-000000000304";

const frozenMince = (quantity: number) => ({
  id: "00000000-0000-0000-0000-000000000401",
  ingredientId: MINCE_ID,
  quantity,
  note: null,
  frozenAt: new Date("2026-12-01T00:00:00.000Z"),
  expiresAt: null,
  ingredient: { id: MINCE_ID, name: "Kjøttdeig", unit: "g", category: "KJOTT" },
});

const ingredientRow = (
  id: string,
  name: string,
  category: string,
  isPantryItem = false,
) => ({
  ingredientId: id,
  quantity: null,
  notes: null,
  ingredient: { id, name, unit: null, category, isPantryItem },
});

const recipeRow = (
  id: string,
  name: string,
  ingredients: ReturnType<typeof ingredientRow>[],
  lastUsed: Date | null = null,
) => ({
  id,
  name,
  description: null,
  category: "STORFE",
  everydayScore: 3,
  healthScore: 3,
  servings: null,
  lastUsed,
  usageCount: 0,
  ingredients,
});

describe("freezer router – ingredients", () => {
  it("lists the household's frozen ingredients", async () => {
    prismaMock.freezerIngredient.findMany.mockResolvedValueOnce([frozenMince(10)]);

    const result = await createCaller().ingredientList();

    expect(prismaMock.freezerIngredient.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { householdId: HOUSEHOLD_ID } }),
    );
    expect(result).toEqual([
      {
        id: "00000000-0000-0000-0000-000000000401",
        ingredientId: MINCE_ID,
        name: "Kjøttdeig",
        unit: "g",
        category: "KJOTT",
        quantity: 10,
        note: null,
        frozenAt: "2026-12-01T00:00:00.000Z",
        expiresAt: null,
      },
    ]);
  });

  it("adds to an ingredient's stock, creating it when missing", async () => {
    prismaMock.freezerIngredient.upsert.mockResolvedValueOnce({ id: "row-1", quantity: 10 });
    prismaMock.freezerIngredient.findUniqueOrThrow.mockResolvedValueOnce(frozenMince(10));

    const result = await createCaller().ingredientAdjust({
      ingredientId: MINCE_ID,
      delta: 10,
    });

    // Exactly these keys and no nested read, so Prisma can run a native upsert.
    expect(prismaMock.freezerIngredient.upsert).toHaveBeenCalledWith({
      where: {
        ingredientId_householdId: { ingredientId: MINCE_ID, householdId: HOUSEHOLD_ID },
      },
      update: { quantity: { increment: 10 } },
      create: { ingredientId: MINCE_ID, householdId: HOUSEHOLD_ID, quantity: 10 },
    });
    expect(result).toMatchObject({ quantity: 10, changed: 10 });
  });

  it("takes out of stock in place while some is left, conditional on the count read", async () => {
    prismaMock.freezerIngredient.findUnique.mockResolvedValueOnce({ id: "row-1", quantity: 10 });
    prismaMock.freezerIngredient.updateMany.mockResolvedValueOnce({ count: 1 });
    prismaMock.freezerIngredient.findUniqueOrThrow.mockResolvedValueOnce(frozenMince(7));

    const result = await createCaller().ingredientAdjust({
      ingredientId: MINCE_ID,
      delta: -3,
    });

    expect(prismaMock.freezerIngredient.updateMany).toHaveBeenCalledWith({
      where: { id: "row-1", quantity: 10 },
      data: { quantity: 7 },
    });
    expect(prismaMock.freezerIngredient.deleteMany).not.toHaveBeenCalled();
    expect(result).toMatchObject({ quantity: 7, changed: -3 });
  });

  it("removes the ingredient when the last ones are taken out, and says how many moved", async () => {
    prismaMock.freezerIngredient.findUnique.mockResolvedValueOnce({ id: "row-1", quantity: 2 });
    prismaMock.freezerIngredient.deleteMany.mockResolvedValueOnce({ count: 1 });

    const result = await createCaller().ingredientAdjust({
      ingredientId: MINCE_ID,
      delta: -5,
    });

    expect(prismaMock.freezerIngredient.deleteMany).toHaveBeenCalledWith({
      where: { id: "row-1", quantity: 2 },
    });
    expect(result).toEqual({ item: null, quantity: 0, changed: -2 });
  });

  it("does not delete packs added while the last one was being taken out", async () => {
    // One left; before the delete lands, someone puts three more in.
    prismaMock.freezerIngredient.findUnique
      .mockResolvedValueOnce({ id: "row-1", quantity: 1 })
      .mockResolvedValueOnce({ id: "row-1", quantity: 4 });
    prismaMock.freezerIngredient.deleteMany.mockResolvedValueOnce({ count: 0 });
    prismaMock.freezerIngredient.updateMany.mockResolvedValueOnce({ count: 1 });
    prismaMock.freezerIngredient.findUniqueOrThrow.mockResolvedValueOnce(frozenMince(3));

    const result = await createCaller().ingredientAdjust({
      ingredientId: MINCE_ID,
      delta: -1,
    });

    expect(prismaMock.freezerIngredient.deleteMany).toHaveBeenCalledTimes(1);
    expect(prismaMock.freezerIngredient.updateMany).toHaveBeenCalledWith({
      where: { id: "row-1", quantity: 4 },
      data: { quantity: 3 },
    });
    expect(result).toMatchObject({ quantity: 3, changed: -1 });
  });

  it("reports nothing taken out when the ingredient is not in the freezer", async () => {
    prismaMock.freezerIngredient.findUnique.mockResolvedValueOnce(null);

    const result = await createCaller().ingredientAdjust({ ingredientId: MINCE_ID, delta: -1 });

    expect(result).toEqual({ item: null, quantity: 0, changed: 0 });
    expect(prismaMock.freezerIngredient.deleteMany).not.toHaveBeenCalled();
  });

  it("rejects a zero adjustment", async () => {
    await expect(
      createCaller().ingredientAdjust({ ingredientId: MINCE_ID, delta: 0 }),
    ).rejects.toThrow();
  });

  it("sets quantity, note and dates, and removes on zero", async () => {
    prismaMock.freezerIngredient.upsert.mockResolvedValueOnce({ id: "row-1" });
    prismaMock.freezerIngredient.findUniqueOrThrow.mockResolvedValueOnce({
      ...frozenMince(4),
      note: "400 g pakker",
    });

    const result = await createCaller().ingredientSet({
      ingredientId: MINCE_ID,
      quantity: 4,
      note: "400 g pakker",
      expiresAt: null,
    });

    expect(prismaMock.freezerIngredient.upsert).toHaveBeenCalledWith({
      where: {
        ingredientId_householdId: { ingredientId: MINCE_ID, householdId: HOUSEHOLD_ID },
      },
      update: { quantity: 4, note: "400 g pakker", expiresAt: null },
      create: {
        ingredientId: MINCE_ID,
        householdId: HOUSEHOLD_ID,
        quantity: 4,
        note: "400 g pakker",
        expiresAt: null,
      },
    });
    expect(result).toMatchObject({ quantity: 4, note: "400 g pakker" });

    const removed = await createCaller().ingredientSet({
      ingredientId: MINCE_ID,
      quantity: 0,
    });
    expect(removed).toBeNull();
    expect(prismaMock.freezerIngredient.deleteMany).toHaveBeenCalledWith({
      where: { ingredientId: MINCE_ID, householdId: HOUSEHOLD_ID },
    });
  });

  it("changes only the note when no quantity is sent, never the count", async () => {
    prismaMock.freezerIngredient.updateMany.mockResolvedValueOnce({ count: 1 });
    prismaMock.freezerIngredient.findUniqueOrThrow.mockResolvedValueOnce({
      ...frozenMince(9),
      note: "800 g",
    });

    const result = await createCaller().ingredientSet({ ingredientId: MINCE_ID, note: "800 g" });

    expect(prismaMock.freezerIngredient.updateMany).toHaveBeenCalledWith({
      where: { ingredientId: MINCE_ID, householdId: HOUSEHOLD_ID },
      data: { note: "800 g" },
    });
    expect(prismaMock.freezerIngredient.upsert).not.toHaveBeenCalled();
    expect(result).toMatchObject({ quantity: 9, note: "800 g" });
  });

  it("does not bring back stock that was taken out when only the note changes", async () => {
    prismaMock.freezerIngredient.updateMany.mockResolvedValueOnce({ count: 0 });

    await expect(
      createCaller().ingredientSet({ ingredientId: MINCE_ID, note: "800 g" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(prismaMock.freezerIngredient.upsert).not.toHaveBeenCalled();
  });

  it("finds no recipe matches with an empty freezer, without reading recipes", async () => {
    prismaMock.freezerIngredient.findMany.mockResolvedValueOnce([]);

    const result = await createCaller().recipeMatches();

    expect(result).toEqual([]);
    expect(prismaMock.recipe.findMany).not.toHaveBeenCalled();
  });

  it("returns recipes that use frozen ingredients, best match first", async () => {
    prismaMock.freezerIngredient.findMany.mockResolvedValueOnce([
      { ingredientId: MINCE_ID, quantity: 10 },
      { ingredientId: PEAS_ID, quantity: 1 },
    ]);
    prismaMock.recipe.findMany.mockResolvedValueOnce([
      recipeRow("00000000-0000-0000-0000-000000000501", "Ertesuppe", [
        ingredientRow(PEAS_ID, "Erter", "FRUKT_OG_GRONT"),
        ingredientRow(ONION_ID, "Løk", "FRUKT_OG_GRONT"),
      ]),
      recipeRow("00000000-0000-0000-0000-000000000502", "Taco", [
        ingredientRow(MINCE_ID, "Kjøttdeig", "KJOTT"),
        ingredientRow(ONION_ID, "Løk", "FRUKT_OG_GRONT"),
        ingredientRow(SALT_ID, "Salt", "TORRVARER", true),
      ]),
    ]);

    const result = await createCaller().recipeMatches();

    expect(prismaMock.recipe.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          ingredients: { some: { ingredientId: { in: [MINCE_ID, PEAS_ID] } } },
        },
      }),
    );
    expect(result.map((match) => match.recipe.name)).toEqual(["Taco", "Ertesuppe"]);
    expect(result[0]).toMatchObject({
      mainIngredientInFreezer: true,
      matchCount: 1,
      ingredientCount: 3,
      // Salt is a pantry item, so the mince covers one of two things to buy.
      coverage: 0.5,
      freezerIngredients: [
        { ingredientId: MINCE_ID, name: "Kjøttdeig", quantity: 10, isMain: true },
      ],
    });
  });
});

describe("rankFreezerMatches", () => {
  const freezer = new Map([
    [MINCE_ID, { quantity: 2 }],
    [PEAS_ID, { quantity: 1 }],
    [ONION_ID, { quantity: 1 }],
  ]);

  it("prefers more frozen ingredients, then coverage, then the recipe made longest ago", () => {
    const result = rankFreezerMatches(
      [
        recipeRow("a", "Ertestuing", [
          ingredientRow(PEAS_ID, "Erter", "FRUKT_OG_GRONT"),
          ingredientRow(SALT_ID, "Salt", "TORRVARER"),
        ]),
        recipeRow("b", "Grønnsakssuppe", [
          ingredientRow(PEAS_ID, "Erter", "FRUKT_OG_GRONT"),
          ingredientRow(ONION_ID, "Løk", "FRUKT_OG_GRONT"),
        ]),
        recipeRow(
          "c",
          "Erter i saus, nylig",
          [ingredientRow(PEAS_ID, "Erter", "FRUKT_OG_GRONT"), ingredientRow(SALT_ID, "Salt", "TORRVARER")],
          new Date("2026-12-01T00:00:00.000Z"),
        ),
        recipeRow("d", "Uten fryservarer", [ingredientRow(SALT_ID, "Salt", "TORRVARER")]),
      ] as any,
      freezer,
    );

    expect(result.map((match) => match.recipe.name)).toEqual([
      "Grønnsakssuppe",
      "Ertestuing",
      "Erter i saus, nylig",
    ]);
  });
});
