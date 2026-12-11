-- Reativação: tabelas novas e isoladas; nenhuma tabela existente é alterada.
-- CreateTable
CREATE TABLE "reactivation_settings" (
    "organization_id" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "interval_minutes" INTEGER NOT NULL DEFAULT 40,
    "start_minute" INTEGER NOT NULL DEFAULT 480,
    "end_minute" INTEGER NOT NULL DEFAULT 1200,
    "updated_by_user_id" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "reactivation_settings_pkey" PRIMARY KEY ("organization_id")
);

-- CreateTable
CREATE TABLE "reactivation_broker_states" (
    "broker_id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "last_sent_at" TIMESTAMP(3),

    CONSTRAINT "reactivation_broker_states_pkey" PRIMARY KEY ("broker_id")
);

-- CreateTable
CREATE TABLE "reactivation_items" (
    "lead_id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "broker_id" TEXT NOT NULL,
    "last_notified_at" TIMESTAMP(3),
    "pending_since" TIMESTAMP(3),
    "opened_at" TIMESTAMP(3),
    "opt_out_at" TIMESTAMP(3),
    "opt_out_reason" TEXT,

    CONSTRAINT "reactivation_items_pkey" PRIMARY KEY ("lead_id")
);

-- CreateTable
CREATE TABLE "reactivation_events" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "broker_id" TEXT NOT NULL,
    "lead_id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "reactivation_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "reactivation_broker_states_organization_id_idx" ON "reactivation_broker_states"("organization_id");

-- CreateIndex
CREATE INDEX "reactivation_items_organization_id_broker_id_idx" ON "reactivation_items"("organization_id", "broker_id");

-- CreateIndex
CREATE INDEX "reactivation_events_organization_id_created_at_idx" ON "reactivation_events"("organization_id", "created_at");

-- CreateIndex
CREATE INDEX "reactivation_events_lead_id_idx" ON "reactivation_events"("lead_id");

-- AddForeignKey
ALTER TABLE "reactivation_settings" ADD CONSTRAINT "reactivation_settings_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reactivation_broker_states" ADD CONSTRAINT "reactivation_broker_states_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reactivation_broker_states" ADD CONSTRAINT "reactivation_broker_states_broker_id_fkey" FOREIGN KEY ("broker_id") REFERENCES "brokers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reactivation_items" ADD CONSTRAINT "reactivation_items_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reactivation_items" ADD CONSTRAINT "reactivation_items_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "leads"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reactivation_items" ADD CONSTRAINT "reactivation_items_broker_id_fkey" FOREIGN KEY ("broker_id") REFERENCES "brokers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reactivation_events" ADD CONSTRAINT "reactivation_events_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reactivation_events" ADD CONSTRAINT "reactivation_events_broker_id_fkey" FOREIGN KEY ("broker_id") REFERENCES "brokers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reactivation_events" ADD CONSTRAINT "reactivation_events_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "leads"("id") ON DELETE CASCADE ON UPDATE CASCADE;

