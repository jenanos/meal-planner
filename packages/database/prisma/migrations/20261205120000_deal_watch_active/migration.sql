-- A watched product can be paused: it stays on the watchlist, but the deal
-- hunt leaves it out until it is switched back on.
ALTER TABLE "DealWatchItem" ADD COLUMN "active" BOOLEAN NOT NULL DEFAULT true;
