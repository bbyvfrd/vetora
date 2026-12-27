ALTER TABLE "product_species_dose" ADD COLUMN "active" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "practice_settings" ADD COLUMN "lock_after_minutes" integer DEFAULT 10 NOT NULL;--> statement-breakpoint
ALTER TABLE "practice_settings" ADD COLUMN "logo_hash" text;--> statement-breakpoint
ALTER TABLE "practice_settings" ADD CONSTRAINT "practice_settings_lock_after_minutes_check" CHECK ("lock_after_minutes" between 1 and 120);--> statement-breakpoint
ALTER TABLE "practice_settings" ADD CONSTRAINT "practice_settings_logo_check" CHECK ("logo_hash" ~ '^[0-9a-f]{64}$');