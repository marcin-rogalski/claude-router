import { existsSync } from "node:fs";
import { join } from "node:path";

export function getOrcaProfileDatabasePath(homeDir) {
	return join(homeDir, "Library", "Application Support", "orca", "profiles", "local-default", "profile-state.db");
}

// Orca injects ANTHROPIC_DEFAULT_HAIKU_MODEL into the agents it starts; the panel only shows it.
export async function findHaikuModel(databasePath) {
	if (!existsSync(databasePath)) return undefined;
	let database;
	try {
		const { DatabaseSync } = await import("node:sqlite");
		database = new DatabaseSync(databasePath, { readOnly: true });
		const row = database.prepare("SELECT payload FROM profile_state_documents WHERE domain = ?").get("settings");
		const model = JSON.parse(row?.payload ?? "{}")?.agentDefaultEnv?.claude?.ANTHROPIC_DEFAULT_HAIKU_MODEL;
		return typeof model === "string" && model ? model : undefined;
	} catch (error) {
		console.error(`claude-router: cannot read the haiku model from Orca: ${error.message}`);
		return undefined;
	} finally {
		database?.close();
	}
}
