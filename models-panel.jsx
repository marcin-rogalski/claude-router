import {
	atom,
	Badge,
	Box,
	Button,
	Callout,
	Code,
	Collapsible,
	EmptyState,
	IconButton,
	Input,
	plugin,
	read,
	RelativeTime,
	Row,
	Select,
	Separator,
	set,
	Skeleton,
	Stack,
	Tab,
	Tabs,
	Text,
	update,
} from "orca";

const refreshIntervalMs = 60 * 1000;
const visibilityCheckIntervalMs = 1000;
// Each provider gets 5 s, and oMLX needs two more admin calls to tell chat models apart.
const listRequestTimeoutMs = 30 * 1000;

const config = atom(null);
const catalogs = atom(null);
const refreshedAtMs = atom(null);
const isRefreshing = atom(false);
const loadError = atom(null);
const actionError = atom(null);
const busyTextByModel = atom({});
const busyProviderId = atom(null);
const isRestarting = atom(false);
const isHaikuSaving = atom(false);
const providerIdPendingRemoval = atom(null);
const selectedTab = atom("selectedTab", "models", { persist: "plugin" });
const query = atom("");
const isFormOpen = atom(false);
const formKind = atom(null);
const formName = atom(null);
const formBaseUrl = atom(null);
const formApiKey = atom("");
const formCheck = atom(null);
const isFormBusy = atom(false);

let isRefreshInFlight = false;
let isRefreshQueued = false;
let lastRefreshStartedAtMs = 0;

function getErrorMessage(error) {
	return error?.message ?? String(error);
}

function formatModelCount(count) {
	const lastDigit = count % 10;
	const lastTwoDigits = count % 100;
	if (count === 1) return "1 model";
	if (lastDigit >= 2 && lastDigit <= 4 && (lastTwoDigits < 12 || lastTwoDigits > 14)) return `${count} modele`;
	return `${count} modeli`;
}

async function refreshModels() {
	if (isRefreshInFlight) {
		isRefreshQueued = true;
		return;
	}
	isRefreshInFlight = true;
	lastRefreshStartedAtMs = Date.now();
	set(isRefreshing, true);
	try {
		const answer = await plugin.request("models.list", undefined, { timeoutMs: listRequestTimeoutMs });
		set(config, answer);
		set(catalogs, answer.catalogs);
		set(refreshedAtMs, answer.refreshedAtMs);
		set(loadError, null);
	} catch (error) {
		set(loadError, getErrorMessage(error));
	} finally {
		isRefreshInFlight = false;
		set(isRefreshing, false);
	}
	if (isRefreshQueued) {
		isRefreshQueued = false;
		await refreshModels();
	}
}

async function runAction(failureTitle, action) {
	set(actionError, null);
	try {
		set(config, await action());
		return true;
	} catch (error) {
		set(actionError, { title: failureTitle, message: getErrorMessage(error) });
		return false;
	}
}

async function changePin(requestName, input, busyText, failureTitle) {
	update(busyTextByModel, (previous) => ({ ...previous, [input.model]: busyText }));
	await runAction(failureTitle, () => plugin.request(requestName, input));
	update(busyTextByModel, (previous) => {
		const next = { ...previous };
		delete next[input.model];
		return next;
	});
}

const pinModel = (providerId, model) => changePin("models.pin", { providerId, model }, "przypinam…", `Nie udało się przypiąć ${model}`);
const unpinModel = (model) => changePin("models.unpin", { model }, "odpinam…", `Nie udało się odpiąć ${model}`);

async function changeProvider(providerId, requestName, failureTitle) {
	set(busyProviderId, providerId);
	const isChanged = await runAction(failureTitle, () => plugin.request(requestName, { providerId }));
	set(busyProviderId, null);
	set(providerIdPendingRemoval, null);
	if (isChanged && requestName === "providers.remove") void refreshModels();
}

const claudeHaikuValue = "claude";

function createHaikuValue(haikuRoute) {
	return haikuRoute ? `${haikuRoute.providerId}|${haikuRoute.model}` : claudeHaikuValue;
}

async function chooseHaiku(value) {
	const separatorIndex = value.indexOf("|");
	const input = value === claudeHaikuValue ? {} : { providerId: value.slice(0, separatorIndex), model: value.slice(separatorIndex + 1) };
	set(isHaikuSaving, true);
	await runAction("Nie udało się zmienić modelu haiku", () => plugin.request("haiku.set", input));
	set(isHaikuSaving, false);
}

async function restartRouter() {
	set(isRestarting, true);
	await runAction("Nie udało się uruchomić routera ponownie", () => plugin.request("router.restart"));
	set(isRestarting, false);
}

export function setup(ctx) {
	void refreshModels();
	let wasVisible = read(ctx.visible);
	// Orca gives no visibility event, so a cheap local check notices the panel coming back into view.
	const timer = setInterval(() => {
		const isVisible = read(ctx.visible);
		const isStale = Date.now() - lastRefreshStartedAtMs >= refreshIntervalMs;
		if (isVisible && (!wasVisible || isStale)) void refreshModels();
		wasVisible = isVisible;
	}, visibilityCheckIntervalMs);
	return () => clearInterval(timer);
}

function SectionLabel({ children, hint }) {
	return (
		<Row justify="between" align="center">
			<Text size="xs" muted weight="semibold">
				{children}
			</Text>
			{hint ? (
				<Text size="xs" muted>
					{hint}
				</Text>
			) : null}
		</Row>
	);
}

function ModelRow({ model, name, detail, tone, isMuted, isPinned, isHaiku, busyText, onToggle }) {
	return (
		<Box direction="row" gap="sm" align="center" paddingY="xs">
			<Text size="xs" tone={tone} muted={!tone}>
				●
			</Text>
			<Box grow shrink minWidth={0}>
				<Text truncate muted={isMuted}>
					{name}
				</Text>
				{detail ? (
					<Text size="xs" muted truncate>
						{detail}
					</Text>
				) : null}
			</Box>
			{isHaiku ? <Badge tone="accent">haiku</Badge> : null}
			{busyText ? (
				<Text size="xs" muted>
					{busyText}
				</Text>
			) : onToggle ? (
				<IconButton
					icon="star"
					variant="ghost"
					size="sm"
					tone={isPinned ? "accent" : "neutral"}
					label={isPinned ? `Odepnij ${model}` : `Przypnij ${model}`}
					tooltip={isPinned ? "Odepnij z /model" : "Przypnij do /model"}
					onPress={onToggle}
				/>
			) : null}
		</Box>
	);
}

function matchesQuery(text, normalisedQuery) {
	return normalisedQuery === "" || text.toLowerCase().includes(normalisedQuery);
}

function describePinnedModel(pinned, catalog) {
	const providerName = pinned.providerName ?? "brak providera";
	const idPrefix = pinned.label === pinned.model ? "" : `${pinned.model} · `;
	if (!pinned.providerId) return { tone: "warning", detail: `${idPrefix}${providerName}` };
	if (!catalog) return { tone: undefined, detail: `${idPrefix}${providerName}` };
	if (!catalog.isReachable) return { tone: "warning", detail: `${providerName} · nie odpowiada` };
	if (!catalog.models.some((model) => model.id === pinned.model)) {
		return { tone: "warning", detail: `${idPrefix}${providerName} · provider nie ma takiego modelu` };
	}
	return { tone: "success", detail: `${idPrefix}${providerName}` };
}

function listModelSections(currentConfig, currentCatalogs) {
	const pinnedModelIds = new Set(currentConfig.pinnedModels.map((pinned) => pinned.model));
	const catalogsByProviderId = new Map((currentCatalogs ?? []).map((catalog) => [catalog.providerId, catalog]));
	const providerGroups = currentConfig.providers.map((provider) => {
		const models = (catalogsByProviderId.get(provider.id)?.models ?? []).filter((model) => !pinnedModelIds.has(model.id));
		return { provider, chatModels: models.filter((model) => model.canChat), otherModels: models.filter((model) => !model.canChat) };
	});
	return { catalogsByProviderId, providerGroups };
}

function countModels(currentConfig, currentCatalogs) {
	const { providerGroups } = listModelSections(currentConfig, currentCatalogs);
	return providerGroups.reduce((total, group) => total + group.chatModels.length + group.otherModels.length, currentConfig.pinnedModels.length);
}

function UnreachableProvidersCallout({ providers, catalogsByProviderId }) {
	const unreachable = providers.filter((provider) => catalogsByProviderId.get(provider.id)?.isReachable === false);
	if (unreachable.length === 0) return null;
	const names = unreachable.map((provider) => provider.name).join(", ");
	return (
		<Callout tone="warning" title={`${names} ${unreachable.length === 1 ? "nie odpowiada" : "nie odpowiadają"}`}>
			<Stack gap="xs">
				<Text size="sm">Ich modele zniknęły z listy do czasu, aż wrócą. Przypięte zostają.</Text>
				{unreachable.map((provider) => (
					<Text key={provider.id} size="xs" muted>
						{`${provider.name}: ${catalogsByProviderId.get(provider.id).error}`}
					</Text>
				))}
			</Stack>
		</Callout>
	);
}

function listHaikuOptions(currentConfig, currentCatalogs) {
	const options = [{ value: claudeHaikuValue, label: "Claude Haiku (Anthropic)" }];
	for (const provider of currentConfig.providers) {
		const catalog = (currentCatalogs ?? []).find((candidate) => candidate.providerId === provider.id);
		for (const model of catalog?.models ?? []) {
			if (model.canChat) options.push({ value: `${provider.id}|${model.id}`, label: `${model.id} (${provider.name})` });
		}
	}
	const currentValue = createHaikuValue(currentConfig.haikuRoute);
	if (!options.some((option) => option.value === currentValue)) {
		options.push({ value: currentValue, label: `${currentConfig.haikuRoute.model} (nie odpowiada)` });
	}
	return options;
}

function HaikuPicker({ currentConfig }) {
	const orcaHaikuModel = currentConfig.orcaHaikuModel;
	return (
		<Stack gap="xs">
			<Select
				label="Haiku"
				value={createHaikuValue(currentConfig.haikuRoute)}
				options={listHaikuOptions(currentConfig, read(catalogs))}
				disabled={read(isHaikuSaving)}
				onChange={chooseHaiku}
			/>
			{orcaHaikuModel ? (
				<Callout tone="warning" title={`Haiku ustawia teraz Orca: ${orcaHaikuModel}`}>
					Orca podaje agentom Claude zmienną ANTHROPIC_DEFAULT_HAIKU_MODEL, więc Claude Code pyta wprost o ten model i wybór powyżej nie działa. Usuń tę zmienną w ustawieniach Orca, a router weźmie model haiku stąd.
				</Callout>
			) : (
				<Text size="xs" muted>
					Claude Code pyta o Claude Haiku przy drobnych zadaniach. Router wyśle je do wybranego tu modelu.
				</Text>
			)}
		</Stack>
	);
}

function ModelsTab({ currentConfig }) {
	const currentCatalogs = read(catalogs);
	const busyTexts = read(busyTextByModel);
	const normalisedQuery = read(query).trim().toLowerCase();
	if (currentConfig.providers.length === 0) {
		return (
			<EmptyState icon="plug" title="Brak providerów" description="Dodaj oMLX, LM Studio albo Ollamę, żeby zobaczyć ich modele.">
				<Button icon="add" onPress={() => set(selectedTab, "providers")}>
					Dodaj providera
				</Button>
			</EmptyState>
		);
	}
	const { catalogsByProviderId, providerGroups } = listModelSections(currentConfig, currentCatalogs);
	const pinnedModels = currentConfig.pinnedModels.filter((pinned) => matchesQuery(`${pinned.model} ${pinned.label}`, normalisedQuery));
	const visibleGroups = providerGroups
		.map((group) => ({
			...group,
			chatModels: group.chatModels.filter((model) => matchesQuery(model.id, normalisedQuery)),
			otherModels: group.otherModels.filter((model) => matchesQuery(model.id, normalisedQuery)),
		}))
		.filter((group) => group.chatModels.length > 0 || group.otherModels.length > 0);
	const availableCount = visibleGroups.reduce((total, group) => total + group.chatModels.length, 0);
	const otherModels = visibleGroups.flatMap((group) => group.otherModels.map((model) => ({ model, provider: group.provider })));
	const haikuModel = currentConfig.orcaHaikuModel ?? currentConfig.haikuRoute?.model;
	const isHaiku = (model) => model === haikuModel;
	return (
		<Stack gap="md">
			<HaikuPicker currentConfig={currentConfig} />
			<Separator />
			<Input label="Szukaj modelu" labelHidden type="search" placeholder="Szukaj modelu" value={read(query)} onChange={(value) => set(query, value)} />
			<UnreachableProvidersCallout providers={currentConfig.providers} catalogsByProviderId={catalogsByProviderId} />
			<Stack gap="xs">
				<SectionLabel hint="widoczne w /model">{`Przypięte · ${pinnedModels.length}`}</SectionLabel>
				{pinnedModels.length === 0 ? (
					<Text size="sm" muted>
						{normalisedQuery ? "Żaden przypięty model nie pasuje." : "Przypnij model gwiazdką, a pojawi się w /model."}
					</Text>
				) : (
					pinnedModels.map((pinned) => (
						<ModelRow
							key={pinned.model}
							model={pinned.model}
							name={pinned.label}
							{...describePinnedModel(pinned, catalogsByProviderId.get(pinned.providerId))}
							isPinned
							isHaiku={isHaiku(pinned.model)}
							busyText={busyTexts[pinned.model]}
							onToggle={() => unpinModel(pinned.model)}
						/>
					))
				)}
			</Stack>
			<Separator />
			<Stack gap="xs">
				<SectionLabel>{`Dostępne · ${availableCount}`}</SectionLabel>
				{currentCatalogs === null ? <Skeleton lines={4} label="Pobieram modele od providerów" /> : null}
				{currentCatalogs !== null && availableCount === 0 ? (
					<Text size="sm" muted>
						{normalisedQuery ? `Nic nie pasuje do „${read(query).trim()}”.` : "Brak innych modeli z czatem."}
					</Text>
				) : null}
				{visibleGroups
					.filter((group) => group.chatModels.length > 0)
					.map((group) => (
						<Stack key={group.provider.id} gap="none">
							<Text size="xs" muted>
								{group.provider.name}
							</Text>
							{group.chatModels.map((model) => (
								<ModelRow
									key={model.id}
									model={model.id}
									name={model.id}
									isHaiku={isHaiku(model.id)}
									busyText={busyTexts[model.id]}
									onToggle={() => pinModel(group.provider.id, model.id)}
								/>
							))}
						</Stack>
					))}
			</Stack>
			{otherModels.length > 0 ? (
				<Collapsible title={`Bez czatu: mowa, embedding · ${otherModels.length}`}>
					<Stack gap="none">
						{otherModels.map(({ model, provider }) => (
							<ModelRow key={`${provider.id}/${model.id}`} model={model.id} name={model.id} detail={provider.name} isMuted />
						))}
					</Stack>
				</Collapsible>
			) : null}
			<Text size="xs" muted>
				Przypięty model trafia do ~/.claude/settings.json. /model pokaże go najpóźniej w nowej sesji Claude Code.
			</Text>
		</Stack>
	);
}

function describeApiKey(apiKeySource) {
	if (apiKeySource === "omlx") return "klucz z ~/.omlx";
	if (apiKeySource === "own") return "własny klucz";
	return "bez klucza";
}

function ProviderStatus({ provider, catalog }) {
	if (!catalog) {
		return (
			<Text size="xs" muted>
				sprawdzam…
			</Text>
		);
	}
	if (!catalog.isReachable) {
		return (
			<Text size="xs" tone="warning">
				{`● nie odpowiada: ${catalog.error}`}
			</Text>
		);
	}
	return (
		<Row gap="xs" align="center">
			<Text size="xs" tone="success">
				●
			</Text>
			<Text size="xs" muted>
				{`odpowiada · ${formatModelCount(catalog.models.length)} · ${describeApiKey(provider.apiKeySource)}`}
			</Text>
		</Row>
	);
}

function ProviderCard({ provider, catalog, pinnedModels }) {
	const isBusy = read(busyProviderId) === provider.id;
	const isPendingRemoval = read(providerIdPendingRemoval) === provider.id;
	const routedModels = pinnedModels.filter((pinned) => pinned.providerId === provider.id);
	const requestRemoval = () =>
		routedModels.length === 0 ? changeProvider(provider.id, "providers.remove", `Nie udało się usunąć ${provider.name}`) : set(providerIdPendingRemoval, provider.id);
	return (
		<Box border radius="md" padding="sm" gap="xs">
			<Row gap="sm" align="center">
				<Text weight="semibold" truncate>
					{provider.name}
				</Text>
				{provider.isDefault ? <Badge tone="accent">domyślny</Badge> : null}
				<Box grow />
				{provider.isDefault ? null : (
					<IconButton
						icon="star"
						variant="ghost"
						size="sm"
						label={`Ustaw ${provider.name} jako domyślny`}
						tooltip="Ustaw jako domyślny: dostanie modele bez przypięcia"
						disabled={isBusy}
						onPress={() => changeProvider(provider.id, "providers.setDefault", `Nie udało się ustawić ${provider.name} jako domyślnego`)}
					/>
				)}
				<IconButton
					icon="delete"
					variant="ghost"
					size="sm"
					tone="danger"
					label={`Usuń ${provider.name}`}
					tooltip={provider.isDefault ? "Domyślnego providera nie da się usunąć. Najpierw ustaw innego jako domyślny." : "Usuń providera"}
					disabled={provider.isDefault || isBusy}
					onPress={requestRemoval}
				/>
			</Row>
			<Code>{provider.baseUrl}</Code>
			<ProviderStatus provider={provider} catalog={catalog} />
			{isPendingRemoval ? (
				<Callout tone="danger" title={`Usunąć ${provider.name}?`}>
					<Stack gap="sm">
						<Text size="sm">{`Odepnie też z /model: ${routedModels.map((pinned) => pinned.model).join(", ")}.`}</Text>
						<Row gap="sm">
							<Button
								tone="danger"
								size="sm"
								disabled={isBusy}
								onPress={() => changeProvider(provider.id, "providers.remove", `Nie udało się usunąć ${provider.name}`)}
							>
								Usuń i odepnij
							</Button>
							<Button variant="ghost" size="sm" onPress={() => set(providerIdPendingRemoval, null)}>
								Anuluj
							</Button>
						</Row>
					</Stack>
				</Callout>
			) : null}
		</Box>
	);
}

function getSuggestedKind(currentConfig) {
	const usedKinds = new Set(currentConfig.providers.map((provider) => provider.kind));
	return currentConfig.providerKinds.find((providerKind) => !usedKinds.has(providerKind.kind))?.kind ?? "compatible";
}

function getSuggestedName(currentConfig, providerKind) {
	const takenNames = new Set(currentConfig.providers.map((provider) => provider.name));
	if (!takenNames.has(providerKind.name)) return providerKind.name;
	let suffix = 2;
	while (takenNames.has(`${providerKind.name} ${suffix}`)) suffix += 1;
	return `${providerKind.name} ${suffix}`;
}

function getFormValues(currentConfig) {
	const kind = read(formKind) ?? getSuggestedKind(currentConfig);
	const providerKind = currentConfig.providerKinds.find((candidate) => candidate.kind === kind);
	return {
		providerKind,
		kind,
		name: read(formName) ?? getSuggestedName(currentConfig, providerKind),
		baseUrl: read(formBaseUrl) ?? providerKind.baseUrl,
		apiKey: providerKind.apiKeySource === "routes" ? read(formApiKey) : "",
	};
}

function resetForm() {
	set(formKind, null);
	set(formName, null);
	set(formBaseUrl, null);
	set(formApiKey, "");
	set(formCheck, null);
}

async function checkProvider({ kind, baseUrl, apiKey }) {
	set(isFormBusy, true);
	try {
		const answer = await plugin.request("providers.check", { kind, baseUrl, apiKey }, { timeoutMs: listRequestTimeoutMs });
		set(formCheck, { tone: "success", text: `połączenie działa · ${formatModelCount(answer.modelCount)}` });
	} catch (error) {
		set(formCheck, { tone: "danger", text: getErrorMessage(error) });
	} finally {
		set(isFormBusy, false);
	}
}

async function addProvider({ kind, name, baseUrl, apiKey }) {
	set(isFormBusy, true);
	const isAdded = await runAction(`Nie udało się dodać ${name}`, () => plugin.request("providers.add", { kind, name, baseUrl, apiKey }));
	set(isFormBusy, false);
	if (!isAdded) return;
	resetForm();
	set(isFormOpen, false);
	void refreshModels();
}

function NewProviderForm({ currentConfig }) {
	const values = getFormValues(currentConfig);
	const check = read(formCheck);
	const isBusy = read(isFormBusy);
	const changeKind = (kind) => {
		set(formKind, kind);
		set(formName, null);
		set(formBaseUrl, null);
		set(formCheck, null);
	};
	return (
		<Collapsible title="Nowy provider" open={read(isFormOpen) || currentConfig.providers.length === 0} onChange={(open) => set(isFormOpen, open)}>
			<Stack gap="sm">
				<Select
					label="Rodzaj"
					value={values.kind}
					options={currentConfig.providerKinds.map((providerKind) => ({ value: providerKind.kind, label: providerKind.name }))}
					onChange={changeKind}
				/>
				<Input label="Nazwa" value={values.name} onChange={(value) => set(formName, value)} />
				<Input label="Adres" value={values.baseUrl} placeholder="http://127.0.0.1:11434" onChange={(value) => set(formBaseUrl, value)} />
				{values.providerKind.apiKeySource === "routes" ? (
					<Input label="Klucz API" type="password" placeholder="brak (lokalny)" value={values.apiKey} onChange={(value) => set(formApiKey, value)} />
				) : (
					<Text size="xs" muted>
						Klucz API wtyczka bierze z ~/.omlx/settings.json.
					</Text>
				)}
				{values.apiKey ? (
					<Text size="xs" muted>
						Klucz trafi do pliku tras routera z prawami tylko dla Ciebie.
					</Text>
				) : null}
				{check ? (
					<Text size="xs" tone={check.tone}>
						{check.text}
					</Text>
				) : null}
				<Row gap="sm" justify="end">
					<Button variant="ghost" disabled={isBusy || !values.baseUrl} onPress={() => checkProvider(values)}>
						Sprawdź połączenie
					</Button>
					<Button icon="add" disabled={isBusy || !values.baseUrl} onPress={() => addProvider(values)}>
						Dodaj
					</Button>
				</Row>
			</Stack>
		</Collapsible>
	);
}

function ProvidersTab({ currentConfig }) {
	const catalogsByProviderId = new Map((read(catalogs) ?? []).map((catalog) => [catalog.providerId, catalog]));
	return (
		<Stack gap="md">
			{currentConfig.providers.length === 0 ? (
				<EmptyState icon="plug" title="Brak providerów" description="Dodaj oMLX, LM Studio albo Ollamę, żeby zobaczyć ich modele." />
			) : (
				currentConfig.providers.map((provider) => (
					<ProviderCard
						key={provider.id}
						provider={provider}
						catalog={catalogsByProviderId.get(provider.id)}
						pinnedModels={currentConfig.pinnedModels}
					/>
				))
			)}
			<NewProviderForm currentConfig={currentConfig} />
			<Text size="xs" muted>
				Model bez przypięcia idzie do providera domyślnego.
			</Text>
		</Stack>
	);
}

function PanelHeader() {
	const at = read(refreshedAtMs);
	return (
		<Row gap="sm" align="center" justify="between">
			<Text weight="semibold">Claude router</Text>
			<Row gap="xs" align="center">
				{at ? (
					<Text size="xs" muted>
						odświeżono <RelativeTime at={at} format="short" muted />
					</Text>
				) : null}
				<IconButton icon="refresh" variant="ghost" size="sm" label="Odśwież modele" disabled={read(isRefreshing)} onPress={refreshModels} />
			</Row>
		</Row>
	);
}

function RestartCallout() {
	return (
		<Callout tone="warning" title="Nowa wersja routera nie działa jeszcze">
			<Stack gap="sm">
				<Text size="sm">Przypięcia i providerzy zapisują się, ale router użyje ich po restarcie. Restart przerwie zapytania, które właśnie przez niego idą.</Text>
				<Row>
					<Button variant="outline" size="sm" icon="refresh" disabled={read(isRestarting)} onPress={restartRouter}>
						{read(isRestarting) ? "Uruchamiam…" : "Uruchom ponownie"}
					</Button>
				</Row>
			</Stack>
		</Callout>
	);
}

export default function ClaudeRouterPanel() {
	const currentConfig = read(config);
	const error = read(actionError);
	if (!currentConfig) {
		const message = read(loadError);
		return message ? (
			<Callout tone="danger" title="Nie mogę wczytać stanu routera">
				{message}
			</Callout>
		) : (
			<Skeleton lines={6} label="Wczytuję modele i providerów" />
		);
	}
	return (
		<Stack gap="md">
			<PanelHeader />
			{currentConfig.isRestartPending ? <RestartCallout /> : null}
			{read(loadError) ? (
				<Callout tone="danger" title="Odświeżenie nie udało się">
					{read(loadError)}
				</Callout>
			) : null}
			{error ? (
				<Callout tone="danger" title={error.title}>
					{error.message}
				</Callout>
			) : null}
			<Tabs label="Widok panelu" value={read(selectedTab)} onChange={(value) => set(selectedTab, value)}>
				<Tab value="models" label={`Modele ${countModels(currentConfig, read(catalogs))}`}>
					<ModelsTab currentConfig={currentConfig} />
				</Tab>
				<Tab value="providers" label={`Providerzy ${currentConfig.providers.length}`}>
					<ProvidersTab currentConfig={currentConfig} />
				</Tab>
			</Tabs>
		</Stack>
	);
}
