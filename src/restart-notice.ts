import { attachTooltip, showNotice, type NoticeHandle } from "orca-plugin-ui";
import type { Translate } from "../runtime/i18n/translator.mjs";
import type { PanelState } from "./panel-store.ts";

type NoticeKind = { key: string; text: string; variant: "default" | "danger"; actionLabel: string; isActionDisabled: boolean };

function describeNotice(state: PanelState, translate: Translate): NoticeKind | undefined {
	const { restart } = state;
	if (restart.phase === "running") {
		return { key: "running", text: translate("restart.running"), variant: "default", actionLabel: translate("restart.button"), isActionDisabled: true };
	}
	if (restart.phase === "failed") {
		return {
			key: `failed:${restart.message}`,
			text: translate("restart.failed", { error: restart.message }),
			variant: "danger",
			actionLabel: translate("restart.retry"),
			isActionDisabled: false,
		};
	}
	if (!state.config?.isRestartPending) return undefined;
	return {
		key: "pending",
		text: translate("restart.pending"),
		variant: "default",
		actionLabel: translate("restart.button"),
		isActionDisabled: false,
	};
}

/** Shows the floating restart notice while a restart is pending, running or failed, and redraws it only when it changes. */
export function createRestartNotice(translate: Translate, onRestart: () => void) {
	let shown: { key: string; handle: NoticeHandle } | undefined;
	return {
		sync(state: PanelState): void {
			const next = describeNotice(state, translate);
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
			attachTooltip(actionButton, translate("restart.tooltip"), { align: "end" });
			shown = { key: next.key, handle };
		},
		dismiss(): void {
			shown?.handle.dismiss();
			shown = undefined;
		},
	};
}
