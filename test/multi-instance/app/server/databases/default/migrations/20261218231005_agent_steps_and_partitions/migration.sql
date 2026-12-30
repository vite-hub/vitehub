CREATE TABLE "vitehub_agent_invocations_steps" (
	"invocation_sequence" bigint,
	"key" text,
	"value" text NOT NULL,
	CONSTRAINT "vitehub_agent_invocations_steps_pk" PRIMARY KEY("invocation_sequence","key")
);
--> statement-breakpoint
CREATE TABLE "workspace_history_partitions" (
	"parent" text,
	"partition" text,
	"workspace" text NOT NULL UNIQUE,
	CONSTRAINT "workspace_history_partitions_pkey" PRIMARY KEY("parent","partition")
);
--> statement-breakpoint
ALTER TABLE "vitehub_agent_invocations_steps" ADD CONSTRAINT "vitehub_agent_invocations_steps_invocation_fk" FOREIGN KEY ("invocation_sequence") REFERENCES "vitehub_agent_invocations"("sequence") ON DELETE CASCADE;