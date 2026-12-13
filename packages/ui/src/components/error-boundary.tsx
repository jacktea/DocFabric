import * as React from "react";

export interface ErrorBoundaryProps {
  children: React.ReactNode;
  /**
   * Rendered instead of `children` while a render-phase error is held. It must
   * not throw: an error thrown by the fallback propagates to the next boundary.
   */
  fallback: (error: unknown, reset: () => void) => React.ReactNode;
  /** Reported once per captured error, after React's own console output. */
  onError?: (error: unknown, info: React.ErrorInfo) => void;
  /** A captured error is cleared whenever any key changes (e.g. a route key). */
  resetKeys?: readonly unknown[];
}

export interface ErrorBoundaryState {
  error: unknown;
  hasError: boolean;
}

/**
 * Captures uncaught errors thrown while rendering `children` (including lazy
 * chunk load failures) so one broken subtree cannot unmount the whole root.
 * Errors thrown in event handlers or async code are not caught; handle those
 * where they originate.
 */
export class ErrorBoundary extends React.Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { error: undefined, hasError: false };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return { error, hasError: true };
  }

  componentDidCatch(error: unknown, info: React.ErrorInfo) {
    this.props.onError?.(error, info);
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps) {
    const { resetKeys } = this.props;
    if (!this.state.hasError || resetKeys === undefined) return;
    const previous = prevProps.resetKeys;
    const changed =
      previous === undefined ||
      resetKeys.length !== previous.length ||
      resetKeys.some((key, index) => !Object.is(key, previous[index]));
    if (changed) this.setState({ error: undefined, hasError: false });
  }

  reset = () => {
    this.setState({ error: undefined, hasError: false });
  };

  render() {
    return this.state.hasError
      ? this.props.fallback(this.state.error, this.reset)
      : this.props.children;
  }
}
