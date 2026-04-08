import { describe, expect, it, vi } from "vitest";

describe("display provider selection", () => {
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
});
