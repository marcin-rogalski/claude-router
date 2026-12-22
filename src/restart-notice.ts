import { attachTooltip, showNotice, type NoticeHandle } from "orca-plugin-ui";
import type { PanelState } from "./panel-store.ts";

type NoticeKind = { key: string; text: string; variant: "default" | "danger"; actionLabel: string; isActionDisabled: boolean };

function describeNotice(state: PanelState): NoticeKind | undefined {
	const { restart } = state;
	if (restart.phase === "running") {
		return { key: "running", text: "Uruchamiam router ponownie…", variant: "default", actionLabel: "Uruchom ponownie", isActionDisabled: true };
	}
	if (restart.phase === "failed") {
		return {
			key: `failed:${restart.message}`,
			text: `Nie udało się uruchomić routera ponownie: ${restart.message}. Sprawdź ~/Library/Logs/claude-router.log i spróbuj jeszcze raz.`,
			variant: "danger",
			actionLabel: "Spróbuj ponownie",
			isActionDisabled: false,
		};
	}
	if (!state.config?.isRestartPending) return undefined;
	return {
		key: "pending",
		text: "Nowa wersja routera czeka na restart.",
		variant: "default",
		actionLabel: "Uruchom ponownie",
		isActionDisabled: false,
	};
}

/** Shows the floating restart notice while a restart is pending, running or failed, and redraws it only when it changes. */
export function createRestartNotice(onRestart: () => void) {
	let shown: { key: string; handle: NoticeHandle } | undefined;
	return {
		sync(state: PanelState): void {
			const next = describeNotice(state);
			if (!next) {
				shown?.handle.dismiss();
				shown = undefined;
				return;
			}
			if (shown?.key === next.key && shown.handle.element.isConnected) return;
			shown?.handle.dismiss();
			const handle = showNotice({ text: next.text, variant: next.variant, action: { label: next.actionLabel, onClick: onRestart } });
			const actionButton = handle.element.querySelector("button")!;
			actionButton.disabled = next.isActionDisabled;
			attachTooltip(actionButton, "Restart przerwie zapytania, które właśnie idą przez router.", { align: "end" });
			shown = { key: next.key, handle };
		},
	};
}
