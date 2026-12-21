-- "7 dager" is replaced by "Kun egne", a shopping list with own items only
-- and nothing from the week plan. Those who had seven days keep a window
-- that covers at least the same days: fourteen days, also the new default.
CREATE TYPE "ShoppingHorizon_new" AS ENUM ('TODAY', 'THREE_DAYS', 'REST_OF_WEEK', 'FOURTEEN_DAYS', 'OWN_ITEMS');

ALTER TABLE "UserPreference" ALTER COLUMN "shoppingHorizon" DROP DEFAULT;

ALTER TABLE "UserPreference"
ALTER COLUMN "shoppingHorizon" TYPE "ShoppingHorizon_new"
USING (
  CASE "shoppingHorizon"::text
    WHEN 'SEVEN_DAYS' THEN 'FOURTEEN_DAYS'
    ELSE "shoppingHorizon"::text
  END
)::"ShoppingHorizon_new";

DROP TYPE "ShoppingHorizon";
ALTER TYPE "ShoppingHorizon_new" RENAME TO "ShoppingHorizon";

ALTER TABLE "UserPreference" ALTER COLUMN "shoppingHorizon" SET DEFAULT 'FOURTEEN_DAYS';
