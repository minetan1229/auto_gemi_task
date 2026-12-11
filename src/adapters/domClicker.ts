export interface IdempotentClickerOptions {
  readonly maxRetries?: number;
  readonly retryCooldownMs?: number;
  readonly foregroundDebounceMs?: number;
  readonly now?: () => number;
  readonly canClick?: (button: HTMLElement) => boolean;
}

export interface IdempotentClicker {
  scheduleClick(button: HTMLElement, hiddenDocument: boolean, onClicked?: () => void): boolean;
  cancelAll(): void;
}

interface ClickState {
  pending: boolean;
  attempts: number;
  lastAttemptAt: number;
}

interface PendingTask {
  readonly timer: ReturnType<typeof setTimeout>;
  readonly button: HTMLElement;
}

const DEFAULT_MAX_RETRIES = 5;
const DEFAULT_RETRY_COOLDOWN_MS = 1500;
const DEFAULT_FOREGROUND_DEBOUNCE_MS = 180;

function isButtonStillClickable(button: HTMLElement): boolean {
  if (!button.isConnected) {
    return false;
  }
  if ((button as HTMLButtonElement).disabled || button.hasAttribute('disabled')) {
    return false;
  }
  if (button.getAttribute('aria-disabled') === 'true') {
    return false;
  }
  if (button.closest('[inert]') !== null) {
    return false;
  }
  if (button.closest('gem-button.gem-button-disabled') !== null) {
    return false;
  }
  return true;
}

export function createIdempotentClicker(options: IdempotentClickerOptions = {}): IdempotentClicker {
  const maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
  const retryCooldownMs = options.retryCooldownMs ?? DEFAULT_RETRY_COOLDOWN_MS;
  const foregroundDebounceMs = options.foregroundDebounceMs ?? DEFAULT_FOREGROUND_DEBOUNCE_MS;
  const now = options.now ?? (() => Date.now());
  const canClick = options.canClick;

  const states = new WeakMap<HTMLElement, ClickState>();
  const pendingTasks = new Set<PendingTask>();

  const executeClick = (button: HTMLElement, state: ClickState, onClicked?: () => void): void => {
    state.pending = false;
    if (!isButtonStillClickable(button) || (canClick !== undefined && !canClick(button))) {
      states.set(button, state);
      return;
    }
    state.attempts += 1;
    state.lastAttemptAt = now();
    states.set(button, state);
    button.click();
    if (onClicked !== undefined) {
      onClicked();
    }
  };

  return {
    scheduleClick(button: HTMLElement, hiddenDocument: boolean, onClicked?: () => void): boolean {
      const state = states.get(button) ?? {
        pending: false,
        attempts: 0,
        lastAttemptAt: 0,
      };

      if (state.pending) {
        return false;
      }

      if (state.attempts >= maxRetries) {
        return false;
      }

      const currentTime = now();
      if (state.attempts > 0 && currentTime - state.lastAttemptAt < retryCooldownMs) {
        return false;
      }

      if (!isButtonStillClickable(button) || (canClick !== undefined && !canClick(button))) {
        return false;
      }

      if (hiddenDocument) {
        executeClick(button, state, onClicked);
        return true;
      }

      state.pending = true;
      states.set(button, state);

      const task: PendingTask = {
        button,
        timer: setTimeout(() => {
          pendingTasks.delete(task);
          executeClick(button, state, onClicked);
        }, foregroundDebounceMs),
      };
      pendingTasks.add(task);
      return true;
    },

    cancelAll(): void {
      for (const task of pendingTasks) {
        clearTimeout(task.timer);
        const state = states.get(task.button);
        if (state !== undefined) {
          state.pending = false;
        }
      }
      pendingTasks.clear();
    },
  };
}
