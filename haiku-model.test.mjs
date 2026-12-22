import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { findHaikuModel } from "./haiku-model.mjs";

function createOrcaProfileDatabase(path, settings) {
	const database = new DatabaseSync(path);
	database.exec("CREATE TABLE profile_state_documents (domain TEXT PRIMARY KEY, payload TEXT)");
	database.prepare("INSERT INTO profile_state_documents (domain, payload) VALUES (?, ?)").run("settings", JSON.stringify(settings));
	database.close();
}

test("the haiku model comes from the env Orca gives Claude agents", async () => {
	const path = join(mkdtempSync(join(tmpdir(), "orca-profile-")), "profile-state.db");
	createOrcaProfileDatabase(path, { agentDefaultEnv: { claude: { ANTHROPIC_DEFAULT_HAIKU_MODEL: "Qwen4-35B-A3B-oQ6e-mtp" } } });
	assert.equal(await findHaikuModel(path), "Qwen4-35B-A3B-oQ6e-mtp");
});

test("no profile, no haiku setting or an unreadable file give no haiku model", async () => {
	const folder = mkdtempSync(join(tmpdir(), "orca-profile-"));
	assert.equal(await findHaikuModel(join(folder, "missing.db")), undefined);
	createOrcaProfileDatabase(join(folder, "empty.db"), {});
	assert.equal(await findHaikuModel(join(folder, "empty.db")), undefined);
	writeFileSync(join(folder, "broken.db"), "not a database");
	assert.equal(await findHaikuModel(join(folder, "broken.db")), undefined);
});
