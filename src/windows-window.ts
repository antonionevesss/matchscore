import { dlopen, FFIType, JSCallback, ptr } from "bun:ffi";

export type NativeWindowHandle = number | bigint;
type NativeHandle = NativeWindowHandle | null;

interface User32WindowApi {
  EnumWindows: (callback: number | bigint | null, parameter: number | bigint | null) => boolean;
  GetWindowTextLengthW: (window: NativeHandle) => number;
  GetWindowTextW: (window: NativeHandle, buffer: number | bigint, maximumCharacters: number) => number;
  GetWindowThreadProcessId: (window: NativeHandle, processId: number | bigint) => number;
  IsWindowVisible: (window: NativeHandle) => boolean;
  ShowWindowAsync: (window: NativeHandle, cmdShow: number) => boolean;
  SetForegroundWindow: (window: NativeHandle) => boolean;
}

export interface VisibleWindow {
  hwnd: NativeWindowHandle;
  processId: number;
  title: string;
}

const MAX_WINDOW_TITLE_LENGTH = 4096;
const SW_RESTORE = 9;

let user32: User32WindowApi | null = null;

if (process.platform === "win32") {
  try {
    const library = dlopen("user32.dll", {
      EnumWindows: {
        args: [FFIType.function, FFIType.ptr],
        returns: FFIType.bool,
      },
      GetWindowTextLengthW: {
        args: [FFIType.ptr],
        returns: FFIType.i32,
      },
      GetWindowTextW: {
        args: [FFIType.ptr, FFIType.ptr, FFIType.i32],
        returns: FFIType.i32,
      },
      GetWindowThreadProcessId: {
        args: [FFIType.ptr, FFIType.ptr],
        returns: FFIType.u32,
      },
      IsWindowVisible: {
        args: [FFIType.ptr],
        returns: FFIType.bool,
      },
      ShowWindowAsync: {
        args: [FFIType.ptr, FFIType.i32],
        returns: FFIType.bool,
      },
      SetForegroundWindow: {
        args: [FFIType.ptr],
        returns: FFIType.bool,
      },
    });
    user32 = library.symbols as unknown as User32WindowApi;
  } catch {
    user32 = null;
  }
}

const processIdBuffer = Buffer.alloc(4);
const titleBuffer = Buffer.alloc((MAX_WINDOW_TITLE_LENGTH + 1) * 2);
let activeProcessIds: ReadonlySet<number> | null = null;
let activeWindows: VisibleWindow[] | null = null;

const enumWindowsCallback = user32
  ? new JSCallback((window: NativeHandle) => {
      try {
        if (!user32 || !activeProcessIds || !activeWindows) return true;
        if (window === null || window === 0 || window === 0n) return true;
        if (!user32.IsWindowVisible(window)) return true;

        processIdBuffer.writeUInt32LE(0, 0);
        user32.GetWindowThreadProcessId(window, ptr(processIdBuffer));
        const processId = processIdBuffer.readUInt32LE(0);
        if (!activeProcessIds.has(processId)) return true;

        const rawTitleLength = user32.GetWindowTextLengthW(window);
        if (rawTitleLength <= 0) {
          activeWindows.push({ hwnd: window, processId, title: "" });
          return true;
        }

        const titleLength = Math.min(rawTitleLength, MAX_WINDOW_TITLE_LENGTH);
        const copiedCharacters = user32.GetWindowTextW(window, ptr(titleBuffer), titleLength + 1);
        const safeCopied = Math.max(0, Math.min(copiedCharacters, titleLength));
        const title = safeCopied > 0
          ? titleBuffer.toString("utf16le", 0, safeCopied * 2)
          : "";
        activeWindows.push({ hwnd: window, processId, title });
        return true;
      } catch {
        return true;
      }
    }, {
      args: [FFIType.ptr, FFIType.ptr],
      returns: FFIType.bool,
    })
  : null;

/**
 * Enumerates visible top-level windows owned by the requested processes.
 * Returns null when Win32 window enumeration is unavailable or fails.
 */
export function visibleWindowsForProcesses(
  processIds: ReadonlySet<number>,
  platform: NodeJS.Platform = process.platform,
): VisibleWindow[] | null {
  if (platform !== "win32" || !user32 || !enumWindowsCallback) return null;
  if (processIds.size === 0) return [];

  const windows: VisibleWindow[] = [];
  activeProcessIds = processIds;
  activeWindows = windows;
  try {
    return user32.EnumWindows(enumWindowsCallback.ptr, null) ? windows : null;
  } catch {
    return null;
  } finally {
    activeProcessIds = null;
    activeWindows = null;
  }
}

/**
 * Restores and focuses a Win32 window directly via user32.dll without spawning
 * any subprocess.
 */
export function focusWindow(
  hwnd: NativeWindowHandle | null | undefined,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (platform !== "win32" || !user32 || hwnd === null || hwnd === undefined || hwnd === 0 || hwnd === 0n) {
    return false;
  }
  try {
    const restored = Boolean(user32.ShowWindowAsync(hwnd, SW_RESTORE));
    const focused = Boolean(user32.SetForegroundWindow(hwnd));
    return restored || focused;
  } catch {
    return false;
  }
}
