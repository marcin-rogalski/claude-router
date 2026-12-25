import type { Translate } from "../runtime/i18n/translator.mjs";
import { getErrorMessage } from "./format.ts";
import type { Job } from "./protocol.ts";

/** `Preview` is what the worker tells of a file that is there. */
export type FilePreview<Preview> = { status: "loading" } | ({ status: "shown" } & Preview) | { status: "missing" } | { status: "failed"; error: string };

export type JobState<Request, Result, Preview> = {
	job: Job<Request, Result> | null;
	/** When the running job started, on this frame's clock. */
	startedAtMs: number;
	isCancelling: boolean;
	/** The router restarted during the job, so nobody knows its result. */
	isResultLost: boolean;
	jobError: string | null;
	/** Why the last start failed. It is not part of `job`, which every refresh replaces with the router's state. */
	startError: string | null;
	/** The file the job made. */
	selectedPath: string | null;
	preview: FilePreview<Preview>;
	actionResult: { text: string; isFailure: boolean } | null;
};

/** What a job store asks of the worker about one kind of job and the files it makes. */
export type JobPort<Request, Result, Preview> = {
	getJob(): Promise<Job<Request, Result>>;
	startJob(request: Request): Promise<Job<Request, Result>>;
	cancelJob(): Promise<Job<Request, Result>>;
	getPath(result: Result): string;
	/** Answers null when the file is gone. */
	findPreview(path: string): Promise<Preview | null>;
	showInFinder(path: string): Promise<void>;
	copyPath(path: string): Promise<void>;
};

export type JobStore<Request, Result, Preview> = ReturnType<typeof createJobStore<Request, Result, Preview>>;

export function createJobStore<Request, Result, Preview>(
	port: JobPort<Request, Result, Preview>,
	translate: Translate,
	{ getNowMs = Date.now, onFileMade = () => {} }: { getNowMs?: () => number; onFileMade?: () => void } = {},
) {
	type State = JobState<Request, Result, Preview>;
	type FinishedJob = Extract<Job<Request, Result>, { phase: "finished" }>;
	let state: State = {
		job: null,
		startedAtMs: 0,
		isCancelling: false,
		isResultLost: false,
		jobError: null,
		startError: null,
		selectedPath: null,
		preview: { status: "loading" },
		actionResult: null,
	};
	const listeners = new Set<() => void>();
	const finishedJobsByPath = new Map<string, FinishedJob>();
	let isPolling = false;
	let isStartingOrCancelling = false;
	/** Resolves to whether the router accepted the job. */
	let starting: Promise<boolean> | undefined;
	// Counts starts and cancels, so a state asked for before one does not overwrite what came after it.
	let jobRevision = 0;

	function change(patch: Partial<State>) {
		state = { ...state, ...patch };
		for (const listener of listeners) listener();
	}

	async function refreshPreview(path: string): Promise<void> {
		let preview: State["preview"];
		try {
			const found = await port.findPreview(path);
			preview = found ? { status: "shown", ...found } : { status: "missing" };
		} catch (error) {
			preview = { status: "failed", error: getErrorMessage(error) };
		}
		if (state.selectedPath === path) change({ preview });
	}

	function select(path: string): Promise<void> {
		change({ selectedPath: path, preview: { status: "loading" }, actionResult: null });
		return refreshPreview(path);
	}

	function applyJob(job: Job<Request, Result>) {
		const previous = state.job;
		const wasRunning = previous?.phase === "running";
		const isResultLost = (wasRunning && job.phase === "idle") || (state.isResultLost && job.phase === "idle");
		const startedAtMs = job.phase === "running" ? getNowMs() - job.elapsedMs : state.startedAtMs;
		change({ job, startedAtMs, isResultLost, jobError: null, isCancelling: state.isCancelling && job.phase === "running" });
		if (job.phase !== "finished") return;
		const path = port.getPath(job);
		finishedJobsByPath.set(path, job);
		if (previous !== null && previous.phase === "finished" && port.getPath(previous) === path) return;
		if (previous !== null) onFileMade();
		void select(path).then(() => {
			// A panel opened after the file was deleted has nothing to say about it.
			if (previous === null && state.selectedPath === path && state.preview.status === "missing") change({ selectedPath: null });
		});
	}

	async function refreshJob(): Promise<void> {
		if (isStartingOrCancelling) return;
		const revision = jobRevision;
		try {
			const job = await port.getJob();
			if (revision === jobRevision) applyJob(job);
		} catch (error) {
			if (revision === jobRevision) change({ jobError: getErrorMessage(error) });
		}
	}

	async function startJob(request: Request): Promise<boolean> {
		const { job: previousJob, selectedPath: previousPath } = state;
		jobRevision += 1;
		isStartingOrCancelling = true;
		change({ job: { phase: "running", elapsedMs: 0, ...request }, startedAtMs: getNowMs(), isResultLost: false, jobError: null, startError: null });
		let isAccepted = false;
		try {
			const startedJob = await port.startJob(request);
			isAccepted = true;
			if (state.selectedPath === previousPath) change({ selectedPath: null, actionResult: null });
			applyJob(startedJob);
		} catch (error) {
			// Another panel may have started a job first; that one is worth showing.
			const actualJob = await port.getJob().catch(() => undefined);
			if (actualJob?.phase === "running") applyJob(actualJob);
			else change({ job: previousJob, startError: getErrorMessage(error) });
			change({ isCancelling: false });
		}
		isStartingOrCancelling = false;
		starting = undefined;
		return isAccepted;
	}

	async function refresh(): Promise<void> {
		const shownPath = state.selectedPath;
		await Promise.all([refreshJob(), shownPath === null ? undefined : refreshPreview(shownPath)]);
	}

	async function runAction(path: string, action: (path: string) => Promise<void>, successText?: string): Promise<void> {
		change({ actionResult: null });
		try {
			await action(path);
			if (successText !== undefined) change({ actionResult: { text: successText, isFailure: false } });
		} catch (error) {
			change({ actionResult: { text: getErrorMessage(error), isFailure: true } });
			await refreshPreview(path);
		}
	}

	return {
		getState: () => state,
		subscribe(listener: () => void) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		findFinishedJob: (path: string) => finishedJobsByPath.get(path),
		refresh,
		clearStartError: () => change({ startError: null }),
		/** Asks for the job only while one is running, and never twice at once. */
		async pollRunningJob(): Promise<void> {
			if (isPolling || state.job?.phase !== "running") return;
			isPolling = true;
			await refreshJob();
			isPolling = false;
		},
		async start(request: Request): Promise<void> {
			if (state.job?.phase !== "running") starting = startJob(request);
			await starting;
		},
		async cancel(): Promise<void> {
			if (state.isCancelling) return;
			change({ isCancelling: true });
			// A cancel that overtakes its start would find nothing to cancel, and after a refused start only another panel's job.
			if (starting && !(await starting)) return;
			jobRevision += 1;
			isStartingOrCancelling = true;
			try {
				applyJob(await port.cancelJob());
			} catch (error) {
				change({ isCancelling: false, jobError: getErrorMessage(error) });
			}
			isStartingOrCancelling = false;
		},
		select,
		/** Stops showing a file that is no longer there. */
		forget(paths: string[]) {
			if (state.selectedPath !== null && paths.includes(state.selectedPath)) change({ selectedPath: null, actionResult: null });
		},
		/** Runs an action on the shown file and keeps what to say about it. */
		runAction,
		showInFinder: (path: string) => runAction(path, port.showInFinder),
		copyPath: (path: string) => runAction(path, port.copyPath, translate("images.pathCopied")),
	};
}
