import { pgTable, serial, text, jsonb, timestamp, integer, customType } from "drizzle-orm/pg-core";

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return "bytea";
  },
});

/** FALAK projects — the scene document is stored as portable JSON (falak.scene format). */
export const projects = pgTable("projects", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  data: jsonb("data").notNull(),
  thumbnail: text("thumbnail"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

/** User-imported assets (GLB models, audio). Binary payload is kept in the DB so it survives rebuilds. */
export const assets = pgTable("assets", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  kind: text("kind").notNull(), // character | vehicle | prop | audio
  mime: text("mime").notNull(),
  size: integer("size").notNull(),
  meta: jsonb("meta"),
  data: bytea("data").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});
