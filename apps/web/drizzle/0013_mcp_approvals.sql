CREATE TABLE "mcp_approval" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"grant_id" text NOT NULL,
	"client_name" text NOT NULL,
	"workspace_id" text NOT NULL,
	"kind" text NOT NULL,
	"detail" text NOT NULL,
	"reasons" jsonb NOT NULL,
	"action_hash" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp NOT NULL,
	"expires_at" timestamp NOT NULL,
	"decided_at" timestamp
);
--> statement-breakpoint
ALTER TABLE "mcp_approval" ADD CONSTRAINT "mcp_approval_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mcp_approval_user_idx" ON "mcp_approval" USING btree ("user_id");