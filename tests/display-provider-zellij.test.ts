import { afterEach, describe, expect, it, vi } from "vitest";
import type { InteractiveShellConfig } from "../config.js";
import type { InteractiveShellOptions, InteractiveShellResult } from "../types.js";

const config: InteractiveShellConfig = {
	exitAutoCloseDelay: 10,
	overlayWidthPercent: 95,
	overlayHeightPercent: 60,
	focusShortcut: "alt+shift+f",
	ptyProvider: "auto",
	displayProvider: "auto",
	allowMultiplexerPopup: true,
	spawn: {
		defaultAgent: "pi",
		shortcut: "alt+shift+p",
		commands: { pi: "pi", codex: "codex", claude: "claude" },
		defaultArgs: { pi: [], codex: [], claude: [] },
		worktree: false,
		worktreeBaseDir: undefined,
	},
	scrollbackLines: 5000,
	ansiReemit: true,
	handoffPreviewEnabled: true,
	handoffPreviewLines: 30,
	handoffPreviewMaxChars: 2000,
	handoffSnapshotEnabled: false,
	handoffSnapshotLines: 200,
	handoffSnapshotMaxChars: 12000,
	transferLines: 200,
	transferMaxChars: 20000,
	completionNotifyLines: 50,
	completionNotifyMaxChars: 5000,
	handsFreeUpdateMode: "on-quiet",
	handsFreeUpdateInterval: 60000,
	handsFreeQuietThreshold: 8000,
	autoExitGracePeriod: 15000,
	handsFreeUpdateMaxChars: 1500,
	handsFreeMaxTotalChars: 100000,
	minQueryIntervalSeconds: 60,
};

describe("zellij display provider", () => {
	afterEach(() => {
		delete process.env.ZELLIJ;
		vi.restoreAllMocks();
		vi.doUnmock("@mariozechner/pi-tui");
		vi.doUnmock("@mariozechner/pi-coding-agent");
	});

	it("only activates when running inside zellij", async () => {
		vi.resetModules();
		vi.doMock("@mariozechner/pi-tui", () => ({
			matchesKey: () => false,
			truncateToWidth: (value: string) => value,
			visibleWidth: (value: string) => value.length,
		}));
		vi.doMock("@mariozechner/pi-coding-agent", () => ({ getAgentDir: () => "/tmp/pi-agent" }));
		const mod = await import("../display-provider-zellij.js");
		delete process.env.ZELLIJ;
		expect(mod.canActivateZellijDisplayProvider()).toBe(false);
		process.env.ZELLIJ = "0";
		expect(mod.canActivateZellijDisplayProvider()).toBe(true);
	});

	it("opens zellij sessions in read-only observer mode by default", async () => {
		process.env.ZELLIJ = "0";
		vi.resetModules();
		vi.doMock("@mariozechner/pi-tui", () => ({
			matchesKey: () => false,
			truncateToWidth: (value: string) => value,
			visibleWidth: (value: string) => value.length,
		}));
		vi.doMock("@mariozechner/pi-coding-agent", () => ({ getAgentDir: () => "/tmp/pi-agent" }));
		const mod = await import("../display-provider-zellij.js");
		const launchTransport = vi.fn(async ({ controller }: any) => {
			expect(controller.getDisplayState()).toEqual({
				controlState: "agent-control",
				visibilityState: "readonly-visible",
			});
			return controller.finish({
				exitCode: null,
				backgrounded: true,
				backgroundId: "bg-zellij",
				cancelled: false,
				displayControlState: "agent-control",
				displayVisibilityState: "hidden",
			} satisfies InteractiveShellResult);
		});

		const provider = mod.createZellijDisplayProvider(config, {
			launchTransport,
			createInteractiveController: ({ options, done }: { options: InteractiveShellOptions; done: (result: InteractiveShellResult) => void }) => ({
				getDisplayState: () => ({
					controlState: options.startReadOnly || options.mode === "hands-free" || options.mode === "dispatch" ? "agent-control" : "user-control",
					visibilityState: options.startReadOnly || options.mode === "hands-free" || options.mode === "dispatch" ? "readonly-visible" : "interactive-visible",
				}),
				finish: (result: InteractiveShellResult) => {
					done(result);
					return Promise.resolve(result);
				},
			}),
		});

		const result = await provider.openInteractive({
			command: "pi",
			sessionId: "session-1",
		});

		expect(launchTransport).toHaveBeenCalledTimes(1);
		expect(result).toMatchObject({
			backgrounded: true,
			backgroundId: "bg-zellij",
			displayControlState: "agent-control",
			displayVisibilityState: "hidden",
		});
	});

	it("reattaches in read-only observer mode before explicit takeover", async () => {
		process.env.ZELLIJ = "0";
		vi.resetModules();
		vi.doMock("@mariozechner/pi-tui", () => ({
			matchesKey: () => false,
			truncateToWidth: (value: string) => value,
			visibleWidth: (value: string) => value.length,
		}));
		vi.doMock("@mariozechner/pi-coding-agent", () => ({ getAgentDir: () => "/tmp/pi-agent" }));
		const mod = await import("../display-provider-zellij.js");
		const launchTransport = vi.fn(async ({ controller }: any) => {
			expect(controller.getDisplayState()).toEqual({
				controlState: "agent-control",
				visibilityState: "readonly-visible",
			});
			return controller.finish({
				exitCode: 0,
				backgrounded: false,
				cancelled: false,
				displayControlState: "agent-control",
				displayVisibilityState: "hidden",
			} satisfies InteractiveShellResult);
		});

		const provider = mod.createZellijDisplayProvider(config, {
			launchTransport,
			createReattachController: ({ done }: { done: (result: InteractiveShellResult) => void }) => ({
				getDisplayState: () => ({
					controlState: "agent-control",
					visibilityState: "readonly-visible",
				}),
				finish: (result: InteractiveShellResult) => {
					done(result);
					return Promise.resolve(result);
				},
			}),
		});

		const result = await provider.openReattach({
			id: "session-1",
			command: "pi",
			session: {} as any,
		});

		expect(launchTransport).toHaveBeenCalledTimes(1);
		expect(result).toMatchObject({
			exitCode: 0,
			backgrounded: false,
			displayControlState: "agent-control",
			displayVisibilityState: "hidden",
		});
	});
});
