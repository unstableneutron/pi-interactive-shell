import { afterEach, describe, expect, it, vi } from "vitest";

describe("display provider selection", () => {
	afterEach(() => {
		delete process.env.TMUX;
		delete process.env.ZELLIJ;
	});

	it("defaults to pi-tui when no multiplexer provider is available", async () => {
		vi.resetModules();
		const mod = await import("../display-provider.js");
		expect(mod.resolveDisplayProvider({
			configuredProvider: "auto",
			allowMultiplexerPopup: true,
			insideTmux: false,
			insideZellij: false,
		})).toBe("pi-tui");
	});

	it("detects the runtime environment from config and shell vars", async () => {
		vi.resetModules();
		process.env.TMUX = "/tmp/tmux-1000/default,123,0";
		process.env.ZELLIJ = "0";
		const mod = await import("../display-provider.js");
		expect(mod.detectDisplayEnvironment({
			displayProvider: "auto",
			allowMultiplexerPopup: true,
		})).toEqual({
			configuredProvider: "auto",
			allowMultiplexerPopup: true,
			insideTmux: true,
			insideZellij: true,
		});
	});
});
