CREATE TABLE "control"."staff_pin" (
	"user_id" uuid PRIMARY KEY,
	"hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "control"."two_factor" (
	"id" uuid PRIMARY KEY,
	"secret" text NOT NULL,
	"backup_codes" text NOT NULL,
	"user_id" uuid NOT NULL,
	"verified" boolean DEFAULT true NOT NULL,
	"failed_verification_count" integer DEFAULT 0 NOT NULL,
	"locked_until" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "control"."session" ADD COLUMN "two_factor" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "control"."session" ADD COLUMN "acting_user_id" uuid;--> statement-breakpoint
ALTER TABLE "control"."session" ADD COLUMN "locked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "control"."user" ADD COLUMN "two_factor_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "control"."user" ADD COLUMN "temporary_password" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX "session_acting_user_id_idx" ON "control"."session" ("acting_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "two_factor_user_id_uidx" ON "control"."two_factor" ("user_id");--> statement-breakpoint
ALTER TABLE "control"."session" ADD CONSTRAINT "session_acting_user_id_user_id_fkey" FOREIGN KEY ("acting_user_id") REFERENCES "control"."user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "control"."staff_pin" ADD CONSTRAINT "staff_pin_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "control"."user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "control"."two_factor" ADD CONSTRAINT "two_factor_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "control"."user"("id") ON DELETE CASCADE;--> statement-breakpoint
-- Hand written from here (spec 0002, "Security model"; ADR 0019, ADR 0020; #101): the app role sets an authenticator
-- app up, removes a lost one, keeps the PINs, and changes a person's roles (control.member) for the staff screen. The
-- backup role reads both tables for dumps.
GRANT UPDATE ("two_factor_enabled", "temporary_password") ON TABLE "control"."user" TO vetora_app;
--> statement-breakpoint
GRANT UPDATE ("role") ON TABLE "control"."member" TO vetora_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "control"."two_factor", "control"."staff_pin" TO vetora_app;
--> statement-breakpoint
GRANT SELECT ON TABLE "control"."two_factor", "control"."staff_pin" TO vetora_backup;
