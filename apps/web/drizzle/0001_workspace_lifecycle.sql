ALTER TABLE "workspace" ADD COLUMN "started_at" timestamp;--> statement-breakpoint
ALTER TABLE "workspace" ADD COLUMN "last_error" text;--> statement-breakpoint
CREATE INDEX "workspace_status_idx" ON "workspace" USING btree ("status");