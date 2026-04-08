import { afterEach, describe, expect, it, vi } from "vitest";

async function setupHarness() {
	const activeSession = {
		getResult: vi.fn(() => undefined),
		getOutput: vi.fn(() => ({
			output: "",
			truncated: false,
			totalBytes: 0,
			totalLines: 0,
			hasMore: false,
		})),
		getStatus: vi.fn(() => "running"),
		getRuntime: vi.fn(() => 1000),
		getDisplayState: vi.fn(() => ({
			controlState: "agent-control",
			visibilityState: "readonly-visible",
		})),
		write: vi.fn(),
		kill: vi.fn(),
		background: vi.fn(),
		onComplete: vi.fn(),
	};

	const sessionManager = {
		getActive: vi.fn(() => activeSession),
		unregisterActive: vi.fn(),
		list: vi.fn(() => []),
		add: vi.fn(() => "id"),
		take: vi.fn(() => undefined),
		get: vi.fn(() => undefined),
		restore: vi.fn(),
		remove: vi.fn(),
		scheduleCleanup: vi.fn(),
		restartAutoCleanup: vi.fn(),
		registerActive: vi.fn(),
		killAll: vi.fn(),
		onChange: vi.fn(() => () => {}),
		setActiveUpdateInterval: vi.fn(() => false),
		setActiveQuietThreshold: vi.fn(() => false),
		writeToActive: vi.fn(() => false),
	};

	vi.resetModules();
	vi.doMock("@mariozechner/pi-coding-agent", () => ({
		getAgentDir: () => "/tmp/pi-agent",
	}));
	vi.doMock("@mariozechner/pi-tui", () => ({
		matchesKey: () => false,
		truncateToWidth: (value: string) => value,
		visibleWidth: (value: string) => value.length,
	}));
	vi.doMock("../overlay-component.js", () => ({
		InteractiveShellOverlay: class MockInteractiveShellOverlay {},
	}));
	vi.doMock("../reattach-overlay.js", () => ({
		ReattachOverlay: class MockReattachOverlay {},
	}));
	vi.doMock("../session-manager.js", () => ({
		sessionManager,
		generateSessionId: () => "mock-session-id",
	}));
	vi.doMock("../runtime-coordinator.js", () => ({
		InteractiveShellCoordinator: class MockCoordinator {
			markAgentHandledCompletion = vi.fn();
			consumeAgentHandledCompletion = vi.fn(() => false);
			getMonitor = vi.fn(() => ({ disposed: false }));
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
	const pi = {
		registerShortcut: vi.fn(),
		registerCommand: vi.fn(),
		registerTool: vi.fn((definition: any) => {
			toolDef = definition;
		}),
		on: vi.fn(),
		events: { emit: vi.fn() },
		sendMessage: vi.fn(),
	};
	
	extension(pi as any);
	return { toolDef, activeSession };
}

describe("active session display state queries", () => {
	afterEach(() => {
		vi.doUnmock("@mariozechner/pi-coding-agent");
		vi.doUnmock("@mariozechner/pi-tui");
		vi.doUnmock("../overlay-component.js");
		vi.doUnmock("../reattach-overlay.js");
		vi.doUnmock("../runtime-coordinator.js");
		vi.doUnmock("../session-manager.js");
	});

	it("includes display-control metadata in session query details", async () => {
		const { toolDef, activeSession } = await setupHarness();
		expect(toolDef).toBeDefined();

		const result = await toolDef.execute("tc", { sessionId: "mock-session-id" }, undefined, undefined, {
			hasUI: false,
			cwd: "/tmp/project",
			ui: {},
		} as any);

		expect(activeSession.getDisplayState).toHaveBeenCalled();
		expect(result.details).toMatchObject({
			sessionId: "mock-session-id",
			status: "running",
			displayControlState: "agent-control",
			displayVisibilityState: "readonly-visible",
		});
	});
});
