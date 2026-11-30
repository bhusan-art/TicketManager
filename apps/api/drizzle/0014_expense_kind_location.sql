ALTER TABLE "projects" ADD COLUMN "added_by_id" uuid;--> statement-breakpoint
ALTER TABLE "vouchers" ADD COLUMN "expense_kind" text;--> statement-breakpoint
ALTER TABLE "vouchers" ADD COLUMN "location" text;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_added_by_id_users_id_fk" FOREIGN KEY ("added_by_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
UPDATE "vouchers" SET "expense_kind" = 'project' WHERE "project_id" IS NOT NULL;