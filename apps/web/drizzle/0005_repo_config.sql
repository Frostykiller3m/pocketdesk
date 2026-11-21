ALTER TABLE "workspace" ADD COLUMN "repo_url" text;--> statement-breakpoint
ALTER TABLE "workspace" ADD COLUMN "repo_sha" text;--> statement-breakpoint
ALTER TABLE "workspace" ADD COLUMN "config" jsonb;--> statement-breakpoint
ALTER TABLE "workspace" ADD COLUMN "config_approved_at" timestamp;