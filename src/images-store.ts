import type { Translate } from "../runtime/i18n/translator.mjs";
import { getErrorMessage } from "./format.ts";
import type { ImageJob, ImageRequest, RecentImage } from "./protocol.ts";
import type { RouterAdminPort } from "./router-admin-port.ts";

export type ImagePreview = { status: "loading" } | { status: "shown"; previewUrl: string } | { status: "missing" } | { status: "failed"; error: string };

export type ImagesState = {
	job: ImageJob | null;
	/** When the running image started, on this frame's clock. */
	startedAtMs: number;
	isCancelling: boolean;
	/** The router restarted during the image, so nobody knows its result. */
	isImageLost: boolean;
	jobError: string | null;
	recentImages: RecentImage[] | null;
	recentError: string | null;
	selectedPath: string | null;
	preview: ImagePreview;
	actionResult: { text: string; isFailure: boolean } | null;
};

export type ImagesStore = ReturnType<typeof createImagesStore>;

export function createImagesStore(admin: RouterAdminPort, translate: Translate, { getNowMs = Date.now } = {}) {
	let state: ImagesState = {
		job: null,
		startedAtMs: 0,
		isCancelling: false,
		isImageLost: false,
		jobError: null,
		recentImages: null,
		recentError: null,
		selectedPath: null,
		preview: { status: "loading" },
		actionResult: null,
	};
	const listeners = new Set<() => void>();
	const finishedJobsByPath = new Map<string, Extract<ImageJob, { phase: "finished" }>>();
	let isPolling = false;
	let isStartingOrCancelling = false;
	let starting: Promise<void> = Promise.resolve();
	// Counts starts and cancels, so a state asked for before one does not overwrite what came after it.
	let jobRevision = 0;

	function change(patch: Partial<ImagesState>) {
		state = { ...state, ...patch };
		for (const listener of listeners) listener();
	}

	async function refreshPreview(path: string): Promise<void> {
		let preview: ImagePreview;
		try {
			const found = await admin.findImagePreview(path);
			preview = found ? { status: "shown", previewUrl: found.previewUrl } : { status: "missing" };
		} catch (error) {
			preview = { status: "failed", error: getErrorMessage(error) };
		}
		if (state.selectedPath === path) change({ preview });
	}

	function select(path: string): Promise<void> {
		change({ selectedPath: path, preview: { status: "loading" }, actionResult: null });
		return refreshPreview(path);
	}

	async function refreshRecent(): Promise<void> {
		try {
			change({ recentImages: await admin.listRecentImages(), recentError: null });
		} catch (error) {
			change({ recentError: getErrorMessage(error) });
		}
	}

	function applyJob(job: ImageJob) {
		const previous = state.job;
		const wasRunning = previous?.phase === "running";
		const isImageLost = (wasRunning && job.phase === "idle") || (state.isImageLost && job.phase === "idle");
		const startedAtMs = job.phase === "running" ? getNowMs() - job.elapsedMs : state.startedAtMs;
		change({ job, startedAtMs, isImageLost, jobError: null, isCancelling: state.isCancelling && job.phase === "running" });
		if (job.phase !== "finished") return;
		finishedJobsByPath.set(job.image.path, job);
		if (previous !== null && previous.phase === "finished" && previous.image.path === job.image.path) return;
		void select(job.image.path);
		if (previous !== null) void refreshRecent();
	}

	async function refreshJob(): Promise<void> {
		if (isStartingOrCancelling) return;
		const revision = jobRevision;
		try {
			const job = await admin.getImageJob();
			if (revision === jobRevision) applyJob(job);
		} catch (error) {
			if (revision === jobRevision) change({ jobError: getErrorMessage(error) });
		}
	}

	async function startJob(request: ImageRequest): Promise<void> {
		jobRevision += 1;
		isStartingOrCancelling = true;
		change({ job: { phase: "running", elapsedMs: 0, ...request }, startedAtMs: getNowMs(), isImageLost: false, jobError: null, selectedPath: null, actionResult: null });
		try {
			applyJob(await admin.startImageJob(request));
		} catch (error) {
			change({ job: { phase: "failed", error: getErrorMessage(error), ...request }, isCancelling: false });
			// Another panel may have started an image first; that one is worth showing.
			const actualJob = await admin.getImageJob().catch(() => undefined);
			if (actualJob?.phase === "running") applyJob(actualJob);
		}
		isStartingOrCancelling = false;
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
		async refresh(): Promise<void> {
			const shownPath = state.selectedPath;
			await Promise.all([refreshJob(), refreshRecent(), shownPath === null ? undefined : refreshPreview(shownPath)]);
		},
		/** Asks for the job only while an image is being made, and never twice at once. */
		async pollRunningJob(): Promise<void> {
			if (isPolling || state.job?.phase !== "running") return;
			isPolling = true;
			await refreshJob();
			isPolling = false;
		},
		start(request: ImageRequest): Promise<void> {
			if (state.job?.phase !== "running") starting = startJob(request);
			return starting;
		},
		async cancel(): Promise<void> {
			if (state.isCancelling) return;
			change({ isCancelling: true });
			// A cancel that overtakes its start would find nothing to cancel.
			await starting;
			jobRevision += 1;
			isStartingOrCancelling = true;
			try {
				applyJob(await admin.cancelImageJob());
			} catch (error) {
				change({ isCancelling: false, jobError: getErrorMessage(error) });
			}
			isStartingOrCancelling = false;
		},
		select,
		showInFinder: (path: string) => runAction(path, admin.showImageInFinder),
		copyPath: (path: string) => runAction(path, admin.copyImagePath, translate("images.pathCopied")),
	};
}
