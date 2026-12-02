-- Claims now get their EXP number when first saved. Give existing drafts a number too,
-- continuing each year's counter in the order the drafts were created (Indian time).
CREATE TEMP TABLE "unnumbered_drafts" AS
  SELECT "id", "yr", row_number() OVER (PARTITION BY "yr" ORDER BY "created_at", "id") AS "rn"
  FROM (
    SELECT "id", "created_at", EXTRACT(YEAR FROM "created_at" AT TIME ZONE 'Asia/Kolkata')::int AS "yr"
    FROM "vouchers" WHERE "number" IS NULL
  ) AS "d";--> statement-breakpoint
INSERT INTO "document_counters" ("kind", "year", "last_value")
  SELECT DISTINCT 'EXP', "yr", 0 FROM "unnumbered_drafts"
  ON CONFLICT ("kind", "year") DO NOTHING;--> statement-breakpoint
UPDATE "vouchers" AS "v"
  SET "number" = 'EXP-' || "u"."yr" || '-' || lpad(("c"."last_value" + "u"."rn")::text, 5, '0')
  FROM "unnumbered_drafts" AS "u"
  JOIN "document_counters" AS "c" ON "c"."kind" = 'EXP' AND "c"."year" = "u"."yr"
  WHERE "v"."id" = "u"."id";--> statement-breakpoint
UPDATE "document_counters" AS "c"
  SET "last_value" = "c"."last_value" + "n"."cnt"
  FROM (SELECT "yr", count(*)::int AS "cnt" FROM "unnumbered_drafts" GROUP BY "yr") AS "n"
  WHERE "c"."kind" = 'EXP' AND "c"."year" = "n"."yr";--> statement-breakpoint
DROP TABLE "unnumbered_drafts";
