CREATE TABLE "qr_login" (
	"id_hash" text PRIMARY KEY NOT NULL,
	"code" text NOT NULL,
	"poll_secret_hash" text NOT NULL,
	"device" jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"user_id" text,
	"created_at" timestamp NOT NULL,
	"expires_at" timestamp NOT NULL,
	"decided_at" timestamp,
	CONSTRAINT "qr_login_code_unique" UNIQUE("code")
);
--> statement-breakpoint
ALTER TABLE "session" ADD COLUMN "lab" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "qr_login" ADD CONSTRAINT "qr_login_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "qr_expires_idx" ON "qr_login" USING btree ("expires_at");