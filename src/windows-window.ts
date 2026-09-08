import { dlopen, FFIType, JSCallback, ptr } from "bun:ffi";

type NativeHandle = number | bigint | null;

interface User32WindowApi {
  EnumWindows: (callback: number | bigint | null, parameter: number | bigint | null) => boolean;
  GetWindowTextLengthW: (window: NativeHandle) => number;
  GetWindowTextW: (window: NativeHandle, buffer: number | bigint, maximumCharacters: number) => number;
  GetWindowThreadProcessId: (window: NativeHandle, processId: number | bigint) => number;
  IsWindowVisible: (window: NativeHandle) => boolean;
}

export interface VisibleWindow {
  processId: number;
  title: string;
}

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
    });
    user32 = library.symbols as unknown as User32WindowApi;
  } catch {
    user32 = null;
  }
}

/**
 * Enumerates visible top-level windows owned by the requested processes.
 * Returns null when Win32 window enumeration is unavailable or fails.
 */
export function visibleWindowsForProcesses(
  processIds: ReadonlySet<number>,
  platform: NodeJS.Platform = process.platform,
): VisibleWindow[] | null {
  if (platform !== "win32" || !user32) return null;
  if (processIds.size === 0) return [];

  const windows: VisibleWindow[] = [];
  const processIdBuffer = Buffer.alloc(4);
  const callback = new JSCallback((window: NativeHandle) => {
    if (!user32?.IsWindowVisible(window)) return true;

    processIdBuffer.writeUInt32LE(0, 0);
    user32.GetWindowThreadProcessId(window, ptr(processIdBuffer));
    const processId = processIdBuffer.readUInt32LE(0);
    if (!processIds.has(processId)) return true;

    const titleLength = user32.GetWindowTextLengthW(window);
    if (titleLength <= 0) {
      windows.push({ processId, title: "" });
      return true;
    }

    const titleBuffer = Buffer.alloc((titleLength + 1) * 2);
    const copiedCharacters = user32.GetWindowTextW(window, ptr(titleBuffer), titleLength + 1);
    const title = copiedCharacters > 0
      ? titleBuffer.toString("utf16le", 0, copiedCharacters * 2)
      : "";
    windows.push({ processId, title });
    return true;
  }, {
    args: [FFIType.ptr, FFIType.ptr],
    returns: FFIType.bool,
  });

  try {
    return user32.EnumWindows(callback.ptr, null) ? windows : null;
  } catch {
    return null;
  } finally {
    callback.close();
  }
}
