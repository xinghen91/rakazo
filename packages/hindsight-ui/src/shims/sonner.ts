/**
 * The control plane's toasts. The host wires its own toast host in through
 * `setToastSink`; until then calls are no-ops, so the ported components can
 * render before the host is ready.
 */
export interface ToastSink {
  success: (message: string, options?: { description?: string; duration?: number }) => void;
  error: (message: string, options?: { description?: string; duration?: number }) => void;
  info: (message: string, options?: { description?: string; duration?: number }) => void;
  warning: (message: string, options?: { description?: string; duration?: number }) => void;
}

let sink: ToastSink = {
  success: () => {},
  error: () => {},
  info: () => {},
  warning: () => {},
};

/** The host calls this once with its toast implementation. */
export function setToastSink(next: ToastSink): void {
  sink = next;
}

export const toast = {
  success: (message: string, options?: { description?: string; duration?: number }) =>
    sink.success(message, options),
  error: (message: string, options?: { description?: string; duration?: number }) =>
    sink.error(message, options),
  info: (message: string, options?: { description?: string; duration?: number }) =>
    sink.info(message, options),
  warning: (message: string, options?: { description?: string; duration?: number }) =>
    sink.warning(message, options),
};
