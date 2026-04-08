import type { ExtensionContext } from "@mariozechner/pi-coding-agent";
import type { InteractiveShellConfig } from "./config.js";
import type { DisplayProvider, ReattachDisplaySession } from "./display-provider.js";
import { InteractiveShellOverlay } from "./overlay-component.js";
import { ReattachOverlay } from "./reattach-overlay.js";
import type { InteractiveShellCoordinator } from "./runtime-coordinator.js";
import type { InteractiveShellOptions, InteractiveShellResult } from "./types.js";

export function createPiTuiDisplayProvider(
	ctx: Pick<ExtensionContext, "ui">,
	coordinator: Pick<InteractiveShellCoordinator, "setOverlayHandle" | "unfocusOverlay">,
	config: InteractiveShellConfig,
): DisplayProvider {
	const uiOptions = {
		overlay: true,
		overlayOptions: {
			width: `${config.overlayWidthPercent}%`,
			maxHeight: `${config.overlayHeightPercent}%`,
			anchor: "center",
			margin: 1,
			nonCapturing: true,
		},
		onHandle: (handle: { focus(): void; unfocus(): void; isFocused(): boolean }) => {
			coordinator.setOverlayHandle(handle);
			handle.focus();
		},
	};

	return {
		name: "pi-tui",
		openInteractive(options: InteractiveShellOptions): Promise<InteractiveShellResult> {
			const { onUnfocus, ...overlayOptions } = options;
			return ctx.ui.custom<InteractiveShellResult>(
				(tui, theme, _kb, done) =>
					new InteractiveShellOverlay(tui, theme, {
						...overlayOptions,
						onUnfocus: () => {
							coordinator.unfocusOverlay();
							onUnfocus?.();
						},
					}, config, done),
				uiOptions,
			);
		},
		openReattach(session: ReattachDisplaySession): Promise<InteractiveShellResult> {
			return ctx.ui.custom<InteractiveShellResult>(
				(tui, theme, _kb, done) =>
					new ReattachOverlay(
						tui,
						theme,
						session,
						config,
						done,
						() => coordinator.unfocusOverlay(),
					),
				uiOptions,
			);
		},
	};
}
