import { afterEach, describe, expect, it, vi } from "vitest";

type ProviderHarness = {
	toolDef: any;
	attachCommand: (args: string, ctx: any) => Promise<void>;
	zellijOpenInteractive: ReturnType<typeof vi.fn>;
	piTuiOpenInteractive: ReturnType<typeof vi.fn>;
	zellijOpenReattach: ReturnType<typeof vi.fn>;
	restartAutoCleanup: ReturnType<typeof vi.fn>;
	restore: ReturnType<typeof vi.fn>;
	remove: ReturnType<typeof vi.fn>;
	getMonitor: ReturnType<typeof vi.fn>;
};

async function setupHarness(configOverrides: Partial<any> = {}): Promise<ProviderHarness> {
	const restartAutoCleanup = vi.fn();
	const restore = vi.fn();
	const remove = vi.fn();
	const getMonitor = vi.fn(() => undefined);
	const piTuiOpenInteractive = vi.fn(async () => ({
		exitCode: 0,
		backgrounded: false,
		cancelled: false,
	}));
	const zellijOpenInteractive = vi.fn(async () => ({
		exitCode: 0,
		backgrounded: false,
		cancelled: false,
	}));
	const zellijOpenReattach = vi.fn(async () => ({
		exitCode: null,
		backgrounded: true,
		backgroundId: "session-1",
		cancelled: false,
	}));

	vi.resetModules();
	vi.doMock("@mariozechner/pi-coding-agent", () => ({
		getAgentDir: () => "/tmp/pi-agent",
	}));
	vi.doMock("@mariozechner/pi-tui", () => ({
		isKeyRelease: () => false,
		isKeyRepeat: () => false,
		matchesKey: () => false,
		truncateToWidth: (value: string) => value,
		visibleWidth: (value: string) => value.length,
	}));
	vi.doMock("../config.js", async () => {
		const actual = await vi.importActual<typeof import("../config.js")>("../config.js");
		return {
			...actual,
			loadConfig: vi.fn(() => ({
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
				...configOverrides,
			})),
		};
	});
	vi.doMock("../display-provider-pi-tui.js", () => ({
		createPiTuiDisplayProvider: vi.fn(() => ({
			name: "pi-tui",
			openInteractive: piTuiOpenInteractive,
			openReattach: vi.fn(),
		})),
	}));
	vi.doMock("../display-provider-zellij.js", () => ({
		ZellijTransportLaunchError: class ZellijTransportLaunchError extends Error {},
		createZellijDisplayProvider: vi.fn(() => ({
			name: "zellij",
			canActivate: () => true,
			openInteractive: zellijOpenInteractive,
			openReattach: zellijOpenReattach,
		})),
	}));
	vi.doMock("../overlay-component.js", () => ({
		InteractiveShellOverlay: class MockInteractiveShellOverlay {},
	}));
	vi.doMock("../reattach-overlay.js", () => ({
		ReattachOverlay: class MockReattachOverlay {},
	}));
	vi.doMock("../pty-session.js", () => ({
		PtyTerminalSession: class MockPtyTerminalSession {},
	}));
	vi.doMock("../headless-monitor.js", () => ({
		HeadlessDispatchMonitor: class MockHeadlessDispatchMonitor {},
	}));
	vi.doMock("../background-widget.js", () => ({
		setupBackgroundWidget: vi.fn(() => vi.fn()),
	}));
	vi.doMock("../session-manager.js", () => {
		const session = {
			id: "session-1",
			name: "named-session",
			command: "pi",
			reason: "testing",
			startedAt: new Date("2026-04-08T00:00:00.000Z"),
			session: { setEventHandlers: vi.fn(), exited: false },
		};
		return {
			sessionManager: {
				getActive: vi.fn(() => undefined),
				unregisterActive: vi.fn(),
				list: vi.fn(() => [session]),
				add: vi.fn(() => "session-1"),
				take: vi.fn((id: string) => id === "session-1" ? session : undefined),
				get: vi.fn(() => session),
			restore,
			remove,
			scheduleCleanup: vi.fn(),
			restartAutoCleanup,
			registerActive: vi.fn(),
			killAll: vi.fn(),
			onChange: vi.fn(() => () => {}),
				setActiveUpdateInterval: vi.fn(() => false),
				setActiveQuietThreshold: vi.fn(() => false),
				writeToActive: vi.fn(() => false),
			},
			generateSessionId: vi.fn(() => "session-1"),
		};
	});
	vi.doMock("../runtime-coordinator.js", () => ({
		InteractiveShellCoordinator: class MockCoordinator {
			markAgentHandledCompletion = vi.fn();
			consumeAgentHandledCompletion = vi.fn(() => false);
			getMonitor = getMonitor;
			focusOverlay = vi.fn();
			unfocusOverlay = vi.fn();
			setOverlayHandle = vi.fn();
			clearOverlayHandle = vi.fn();
			isOverlayOpen = vi.fn(() => false);
			beginOverlay = vi.fn(() => true);
			endOverlay = vi.fn();
			replaceBackgroundWidgetCleanup = vi.fn();
			clearBackgroundWidget = vi.fn();
			disposeAllMonitors = vi.fn();
			disposeMonitor = vi.fn();
			deleteMonitor = vi.fn();
			setMonitor = vi.fn();
		}
	}));

	const extensionModule = await import("../index.js");
	const extension = extensionModule.default;

	let toolDef: any;
	let attachCommand: ((args: string, ctx: any) => Promise<void>) | undefined;
	const pi = {
		registerShortcut: vi.fn(),
		registerCommand: vi.fn((name: string, definition: any) => {
			if (name === "attach") {
				attachCommand = definition.handler;
			}
		}),
		registerTool: vi.fn((definition: any) => {
			toolDef = definition;
		}),
		on: vi.fn(),
		events: { emit: vi.fn() },
		sendMessage: vi.fn(),
	};
	extension(pi as any);

	return { toolDef, attachCommand: attachCommand!, zellijOpenInteractive, piTuiOpenInteractive, zellijOpenReattach, restartAutoCleanup, restore, remove, getMonitor };
}

describe("display provider integration", () => {
	afterEach(() => {
		delete process.env.ZELLIJ;
		vi.doUnmock("@mariozechner/pi-coding-agent");
		vi.doUnmock("@mariozechner/pi-tui");
		vi.doUnmock("../config.js");
		vi.doUnmock("../display-provider-pi-tui.js");
		vi.doUnmock("../display-provider-zellij.js");
		vi.doUnmock("../overlay-component.js");
		vi.doUnmock("../reattach-overlay.js");
		vi.doUnmock("../pty-session.js");
		vi.doUnmock("../headless-monitor.js");
		vi.doUnmock("../background-widget.js");
		vi.doUnmock("../session-manager.js");
		vi.doUnmock("../runtime-coordinator.js");
	});

	it("auto-detects zellij in the real index path", async () => {
		process.env.ZELLIJ = "0";
		const { toolDef, zellijOpenInteractive, piTuiOpenInteractive } = await setupHarness();

		await toolDef.execute("tc", { command: "pi" }, undefined, undefined, {
			hasUI: true,
			cwd: "/tmp/project",
			sessionManager: { getSessionFile: () => "/tmp/project/session.jsonl" },
			ui: {},
		} as any);

		expect(zellijOpenInteractive).toHaveBeenCalledTimes(1);
		expect(piTuiOpenInteractive).not.toHaveBeenCalled();
	});

	it("forces pi-tui when multiplexer popup is disabled", async () => {
		process.env.ZELLIJ = "0";
		const { toolDef, zellijOpenInteractive, piTuiOpenInteractive } = await setupHarness({
			allowMultiplexerPopup: false,
		});

		await toolDef.execute("tc", { command: "pi" }, undefined, undefined, {
			hasUI: true,
			cwd: "/tmp/project",
			sessionManager: { getSessionFile: () => "/tmp/project/session.jsonl" },
			ui: {},
		} as any);

		expect(piTuiOpenInteractive).toHaveBeenCalledTimes(1);
		expect(zellijOpenInteractive).not.toHaveBeenCalled();
	});

	it("keeps reattach/background authority in the runtime even when zellij is active", async () => {
		process.env.ZELLIJ = "0";
		const { toolDef, attachCommand, zellijOpenInteractive, zellijOpenReattach, restartAutoCleanup, restore, remove, getMonitor } = await setupHarness({
			allowMultiplexerPopup: true,
		});
		getMonitor.mockReturnValueOnce(undefined).mockReturnValueOnce({ disposed: false });
		zellijOpenInteractive.mockResolvedValue({
			exitCode: null,
			backgrounded: true,
			backgroundId: "session-1",
			cancelled: false,
		});

		await toolDef.execute("tc", { attach: "session-1" }, undefined, undefined, {
			hasUI: true,
			cwd: "/tmp/project",
			sessionManager: { getSessionFile: () => "/tmp/project/session.jsonl" },
			ui: {},
		} as any);

		expect(zellijOpenInteractive).toHaveBeenCalledTimes(1);
		expect(restartAutoCleanup).toHaveBeenCalledWith("session-1");

		await toolDef.execute("tc-2", { attach: "session-1" }, undefined, undefined, {
			hasUI: true,
			cwd: "/tmp/project",
			sessionManager: { getSessionFile: () => "/tmp/project/session.jsonl" },
			ui: {},
		} as any);

		expect(restore).toHaveBeenCalled();
		expect(restore).toHaveBeenCalledWith(expect.objectContaining({ id: "session-1" }), { noAutoCleanup: true });

		zellijOpenReattach.mockReset();
		zellijOpenReattach.mockResolvedValueOnce({
			exitCode: 0,
			backgrounded: false,
			cancelled: false,
		});
		getMonitor.mockReset();
		getMonitor.mockReturnValue({
			disposed: false,
			handleExternalCompletion: vi.fn(),
		});

		await attachCommand("session-1", {
			cwd: "/tmp/project",
			ui: {
				notify: vi.fn(),
				select: vi.fn(),
			},
		} as any);

		expect(zellijOpenReattach).toHaveBeenCalledTimes(1);
		expect(remove).toHaveBeenCalledWith("session-1");
	});
});
