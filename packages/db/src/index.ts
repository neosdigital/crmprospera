import { PrismaClient } from "@prisma/client";

declare global {
  // eslint-disable-next-line no-var
  var __prisma: PrismaClient | undefined;
}

export const prisma = global.__prisma ?? new PrismaClient();

if (process.env.NODE_ENV !== "production") {
  global.__prisma = prisma;
}

export * from "@prisma/client";
export * from "./rotation";
export * from "./crypto";
export * from "./whatsapp";
export * from "./quiet-hours";
export * from "./push";
export * from "./meta-ads";
export * from "./notification-health";
export * from "./lost-return";
export * from "./backup-merge";
export * from "./personal-leads";
export * from "./reactivation";
