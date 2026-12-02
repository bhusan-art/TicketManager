ALTER TABLE "payments" ADD COLUMN "bank" text;--> statement-breakpoint
ALTER TABLE "vouchers" ADD COLUMN "particulars" text;--> statement-breakpoint
ALTER TABLE "vouchers" ADD COLUMN "payee" text;--> statement-breakpoint
ALTER TABLE "vouchers" ADD COLUMN "preferred_payment_mode" text;