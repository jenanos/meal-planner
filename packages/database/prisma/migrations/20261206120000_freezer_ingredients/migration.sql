-- Raw ingredients kept in the freezer (packs of minced meat, fish fillets ...),
-- counted per household alongside the frozen meals in "FreezerItem".
CREATE TABLE "FreezerIngredient" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "ingredientId" UUID NOT NULL,
    "householdId" UUID NOT NULL,
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "note" TEXT,
    "frozenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FreezerIngredient_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "FreezerIngredient_ingredientId_householdId_key" ON "FreezerIngredient"("ingredientId", "householdId");
CREATE INDEX "FreezerIngredient_householdId_idx" ON "FreezerIngredient"("householdId");

ALTER TABLE "FreezerIngredient" ADD CONSTRAINT "FreezerIngredient_ingredientId_fkey" FOREIGN KEY ("ingredientId") REFERENCES "Ingredient"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "FreezerIngredient" ADD CONSTRAINT "FreezerIngredient_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "Household"("id") ON DELETE CASCADE ON UPDATE CASCADE;
