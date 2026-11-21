CREATE TABLE "recap" (
	"workspace_id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"workspace_name" text NOT NULL,
	"body_wrapped" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "recap_enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "recap" ADD CONSTRAINT "recap_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "recap_user_idx" ON "recap" USING btree ("user_id");