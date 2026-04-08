import type { InteractiveShellOptions, InteractiveShellResult } from "./types.js";
import type { PtyTerminalSession } from "./pty-session.js";

export type DisplayProviderName = "auto" | "pi-tui" | "zellij" | "tmux";
export type ResolvedDisplayProviderName = "pi-tui" | "zellij" | "tmux";
export type DisplayMode = "readonly" | "interactive";

export interface DisplayEnvironment {
	configuredProvider: DisplayProviderName;
	allowMultiplexerPopup: boolean;
	insideTmux: boolean;
	insideZellij: boolean;
}

export interface ReattachDisplaySession {
	id: string;
	name?: string;
	command: string;
	reason?: string;
	startedAt?: number;
	session: PtyTerminalSession;
}

export interface DisplayProvider {
	name: ResolvedDisplayProviderName;
	openInteractive(options: InteractiveShellOptions): Promise<InteractiveShellResult>;
	openReattach(session: ReattachDisplaySession): Promise<InteractiveShellResult>;
}

export function resolveDisplayProvider(env: DisplayEnvironment): ResolvedDisplayProviderName {
	if (!env.allowMultiplexerPopup) return "pi-tui";
	if (env.configuredProvider === "pi-tui") return "pi-tui";
	if (env.configuredProvider === "zellij") {
		return env.insideZellij ? "zellij" : "pi-tui";
	}
	if (env.configuredProvider === "tmux") {
		return env.insideTmux ? "tmux" : "pi-tui";
	}
	if (env.insideZellij) return "zellij";
	if (env.insideTmux) return "tmux";
	return "pi-tui";
}

export function detectDisplayEnvironment(config: {
	displayProvider: DisplayProviderName;
	allowMultiplexerPopup: boolean;
}): DisplayEnvironment {
	return {
		configuredProvider: config.displayProvider,
		allowMultiplexerPopup: config.allowMultiplexerPopup,
		insideTmux: Boolean(process.env.TMUX),
		insideZellij: Boolean(process.env.ZELLIJ),
	};
}
