CREATE TABLE "chat_devices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"public_key" text NOT NULL,
	"label" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "chat_key_shares" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"key_id" uuid NOT NULL,
	"device_id" uuid,
	"team" text,
	"wrapped" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chat_key_shares_one_target" CHECK (("chat_key_shares"."device_id" is null) <> ("chat_key_shares"."team" is null))
);
--> statement-breakpoint
CREATE TABLE "chat_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"voucher_id" uuid,
	"advance_id" uuid,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chat_keys_one_parent" CHECK (("chat_keys"."voucher_id" is null) <> ("chat_keys"."advance_id" is null))
);
--> statement-breakpoint
CREATE TABLE "chat_team_shares" (
	"team" text NOT NULL,
	"device_id" uuid NOT NULL,
	"wrapped" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chat_team_shares_team_device_id_pk" PRIMARY KEY("team","device_id")
);
--> statement-breakpoint
CREATE TABLE "chat_teams" (
	"team" text PRIMARY KEY NOT NULL,
	"public_key" text NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "chat_messages" ADD COLUMN "key_id" uuid;--> statement-breakpoint
ALTER TABLE "chat_devices" ADD CONSTRAINT "chat_devices_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_key_shares" ADD CONSTRAINT "chat_key_shares_key_id_chat_keys_id_fk" FOREIGN KEY ("key_id") REFERENCES "public"."chat_keys"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_key_shares" ADD CONSTRAINT "chat_key_shares_device_id_chat_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."chat_devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_key_shares" ADD CONSTRAINT "chat_key_shares_team_chat_teams_team_fk" FOREIGN KEY ("team") REFERENCES "public"."chat_teams"("team") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_keys" ADD CONSTRAINT "chat_keys_voucher_id_vouchers_id_fk" FOREIGN KEY ("voucher_id") REFERENCES "public"."vouchers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_keys" ADD CONSTRAINT "chat_keys_advance_id_advances_id_fk" FOREIGN KEY ("advance_id") REFERENCES "public"."advances"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_keys" ADD CONSTRAINT "chat_keys_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_team_shares" ADD CONSTRAINT "chat_team_shares_team_chat_teams_team_fk" FOREIGN KEY ("team") REFERENCES "public"."chat_teams"("team") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_team_shares" ADD CONSTRAINT "chat_team_shares_device_id_chat_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."chat_devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_teams" ADD CONSTRAINT "chat_teams_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "chat_devices_user_idx" ON "chat_devices" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "chat_key_shares_device_idx" ON "chat_key_shares" USING btree ("key_id","device_id");--> statement-breakpoint
CREATE UNIQUE INDEX "chat_key_shares_team_idx" ON "chat_key_shares" USING btree ("key_id","team");--> statement-breakpoint
CREATE INDEX "chat_key_shares_by_device_idx" ON "chat_key_shares" USING btree ("device_id");--> statement-breakpoint
CREATE UNIQUE INDEX "chat_keys_voucher_idx" ON "chat_keys" USING btree ("voucher_id");--> statement-breakpoint
CREATE UNIQUE INDEX "chat_keys_advance_idx" ON "chat_keys" USING btree ("advance_id");--> statement-breakpoint
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_key_id_chat_keys_id_fk" FOREIGN KEY ("key_id") REFERENCES "public"."chat_keys"("id") ON DELETE cascade ON UPDATE no action;