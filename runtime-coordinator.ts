import type { HeadlessDispatchMonitor } from "./headless-monitor.js";

export interface DisplaySurfaceHandle {
	focus(): void;
	unfocus(): void;
	isFocused(): boolean;
}

/** Centralizes overlay, monitor, widget, and completion-suppression state for the extension runtime. */
export class InteractiveShellCoordinator {
	private displaySurfaceOpen = false;
	private displaySurfaceHandle: DisplaySurfaceHandle | null = null;
	private headlessMonitors = new Map<string, HeadlessDispatchMonitor>();
	private bgWidgetCleanup: (() => void) | null = null;
	private agentHandledCompletion = new Set<string>();

	isDisplaySurfaceOpen(): boolean {
		return this.displaySurfaceOpen;
	}

	beginDisplaySurface(): boolean {
		if (this.displaySurfaceOpen) return false;
		this.displaySurfaceOpen = true;
		return true;
	}

	endDisplaySurface(): void {
		this.displaySurfaceOpen = false;
		this.clearDisplaySurfaceHandle();
	}

	focusDisplaySurface(): void {
		this.displaySurfaceHandle?.focus();
	}

	unfocusDisplaySurface(): void {
		this.displaySurfaceHandle?.unfocus();
	}

	isDisplaySurfaceFocused(): boolean {
		return this.displaySurfaceHandle?.isFocused() === true;
	}

	setDisplaySurfaceHandle(handle: DisplaySurfaceHandle): void {
		this.displaySurfaceHandle = handle;
	}

	clearDisplaySurfaceHandle(): void {
		this.displaySurfaceHandle = null;
	}

	isOverlayOpen(): boolean {
		return this.isDisplaySurfaceOpen();
	}

	beginOverlay(): boolean {
		return this.beginDisplaySurface();
	}

	endOverlay(): void {
		this.endDisplaySurface();
	}

	focusOverlay(): void {
		this.focusDisplaySurface();
	}

	unfocusOverlay(): void {
		this.unfocusDisplaySurface();
	}

	isOverlayFocused(): boolean {
		return this.isDisplaySurfaceFocused();
	}

	setOverlayHandle(handle: DisplaySurfaceHandle): void {
		this.setDisplaySurfaceHandle(handle);
	}

	clearOverlayHandle(): void {
		this.clearDisplaySurfaceHandle();
	}

	markAgentHandledCompletion(sessionId: string): void {
		this.agentHandledCompletion.add(sessionId);
	}

	consumeAgentHandledCompletion(sessionId: string): boolean {
		const had = this.agentHandledCompletion.has(sessionId);
		this.agentHandledCompletion.delete(sessionId);
		return had;
	}

	setMonitor(id: string, monitor: HeadlessDispatchMonitor): void {
		this.headlessMonitors.set(id, monitor);
	}

	getMonitor(id: string): HeadlessDispatchMonitor | undefined {
		return this.headlessMonitors.get(id);
	}

	deleteMonitor(id: string): void {
		this.headlessMonitors.delete(id);
	}

	disposeMonitor(id: string): void {
		const monitor = this.headlessMonitors.get(id);
		if (!monitor) return;
		monitor.dispose();
		this.headlessMonitors.delete(id);
	}

	disposeAllMonitors(): void {
		for (const monitor of this.headlessMonitors.values()) {
			monitor.dispose();
		}
		this.headlessMonitors.clear();
	}

	replaceBackgroundWidgetCleanup(cleanup: (() => void) | null): void {
		this.bgWidgetCleanup?.();
		this.bgWidgetCleanup = cleanup;
	}

	clearBackgroundWidget(): void {
		this.bgWidgetCleanup?.();
		this.bgWidgetCleanup = null;
	}
}
