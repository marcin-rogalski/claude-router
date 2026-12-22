import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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

// A file the owner cannot read stats fine and fails to open with SQLITE_CANTOPEN, the error the installed plugin logged.
function createUnreadableFile(path) {
	writeFileSync(path, "");
	chmodSync(path, 0o000);
}

test("a database that cannot be opened at first is read when it is readable again", async () => {
	const path = join(mkdtempSync(join(tmpdir(), "orca-profile-")), "profile-state.db");
	createUnreadableFile(path);
	const waits = [];
	const wait = async (delayMs) => {
		waits.push(delayMs);
		rmSync(path);
		createOrcaProfileDatabase(path, { agentDefaultEnv: { claude: { ANTHROPIC_DEFAULT_HAIKU_MODEL: "Qwen4-35B-A3B-oQ6e-mtp" } } });
	};
	assert.equal(await findHaikuModel(path, { wait }), "Qwen4-35B-A3B-oQ6e-mtp");
	assert.equal(waits.length, 1, "it waited once and read again");
});

test("a database that stays unopenable is reported once, after the retries, and gives no haiku model", async () => {
	const path = join(mkdtempSync(join(tmpdir(), "orca-profile-")), "profile-state.db");
	createUnreadableFile(path);
	const waits = [];
	const logged = [];
	const original = console.error;
	console.error = (message) => logged.push(message);
	try {
		assert.equal(await findHaikuModel(path, { wait: async (delayMs) => void waits.push(delayMs) }), undefined);
	} finally {
		console.error = original;
	}
	assert.equal(waits.length, 2);
	assert.equal(logged.length, 1);
	assert.match(logged[0], /cannot read the haiku model from Orca: unable to open database file/);
});

test("a database that vanishes while it is retried gives no haiku model and no error", async () => {
	const path = join(mkdtempSync(join(tmpdir(), "orca-profile-")), "profile-state.db");
	createUnreadableFile(path);
	const logged = [];
	const original = console.error;
	console.error = (message) => logged.push(message);
	try {
		assert.equal(await findHaikuModel(path, { wait: async () => rmSync(path) }), undefined);
	} finally {
		console.error = original;
	}
	assert.deepEqual(logged, []);
});

test("a broken file is not retried", async () => {
	const folder = mkdtempSync(join(tmpdir(), "orca-profile-"));
	writeFileSync(join(folder, "broken.db"), "not a database");
	let waits = 0;
	const original = console.error;
	console.error = () => {};
	try {
		assert.equal(await findHaikuModel(join(folder, "broken.db"), { wait: async () => void (waits += 1) }), undefined);
	} finally {
		console.error = original;
	}
	assert.equal(waits, 0);
});
