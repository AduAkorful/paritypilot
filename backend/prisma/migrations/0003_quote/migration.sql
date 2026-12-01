-- Keep the latest read-only quote beside the catalog snapshot.

ALTER TABLE "CatalogGroup" ADD COLUMN "quote" TEXT;
