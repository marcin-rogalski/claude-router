import { existsSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const sqliteCannotOpenCode = 14;
// Orca replaces, checkpoints and backs up its database family while it runs; a try a moment later finds it whole.
const retryDelaysMs = [150, 400];

export function getOrcaProfileDatabasePath(homeDir) {
	return join(homeDir, "Library", "Application Support", "orca", "profiles", "local-default", "profile-state.db");
}

async function readHaikuModel(databasePath) {
	let database;
	try {
		const { DatabaseSync } = await import("node:sqlite");
		database = new DatabaseSync(databasePath, { readOnly: true });
		const row = database.prepare("SELECT payload FROM profile_state_documents WHERE domain = ?").get("settings");
		const model = JSON.parse(row?.payload ?? "{}")?.agentDefaultEnv?.claude?.ANTHROPIC_DEFAULT_HAIKU_MODEL;
		return typeof model === "string" && model ? model : undefined;
	} finally {
		database?.close();
	}
}

// Orca injects ANTHROPIC_DEFAULT_HAIKU_MODEL into the agents it starts; the panel only shows it.
export async function findHaikuModel(databasePath, { wait = sleep } = {}) {
	for (const delayMs of [...retryDelaysMs, undefined]) {
		if (!existsSync(databasePath)) return undefined;
		try {
			return await readHaikuModel(databasePath);
		} catch (error) {
			if (error.errcode !== sqliteCannotOpenCode || delayMs === undefined) {
				console.error(`claude-router: cannot read the haiku model from Orca: ${error.message}`);
				return undefined;
			}
			await wait(delayMs);
		}
	}
}
