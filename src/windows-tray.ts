import { dlopen, FFIType, JSCallback, ptr } from "bun:ffi";

export interface TrayHandle {
  close: () => void;
}

export interface TrayOptions {
  tooltip: string;
  onOpenPanel: () => void;
  onQuit: () => void;
}

const SW_HIDE = 0;
const SW_SHOW = 5;
const WM_USER = 0x0400;
const WM_TRAYICON = WM_USER + 1;
const WM_LBUTTONDBLCLK = 0x0203;
const WM_RBUTTONUP = 0x0205;
const WM_CONTEXTMENU = 0x007b;
const NIM_ADD = 0x00000000;
const NIM_DELETE = 0x00000002;
const NIF_MESSAGE = 0x00000001;
const NIF_ICON = 0x00000002;
const NIF_TIP = 0x00000004;
const IDI_APPLICATION = 32512;
const MF_STRING = 0x00000000;
const MF_SEPARATOR = 0x00000800;
const TPM_RIGHTBUTTON = 0x0002;
const TPM_RETURNCMD = 0x0100;
const PM_REMOVE = 0x0001;

const CMD_OPEN = 1001;
const CMD_TOGGLE_CONSOLE = 1002;
const CMD_QUIT = 1003;

function wideNull(text: string): Uint8Array {
  return new Uint8Array(Buffer.from(`${text}\0`, "utf16le"));
}

export function startWindowsTray(options: TrayOptions): TrayHandle | null {
  if (process.platform !== "win32") return null;

  try {
    const kernel32 = dlopen("kernel32.dll", {
      GetModuleHandleW: { args: [FFIType.ptr], returns: FFIType.ptr },
      GetConsoleWindow: { args: [], returns: FFIType.ptr },
    });
    const user32 = dlopen("user32.dll", {
      RegisterClassExW: { args: [FFIType.ptr], returns: FFIType.u16 },
      CreateWindowExW: {
        args: [
          FFIType.u32, FFIType.ptr, FFIType.ptr, FFIType.u32,
          FFIType.i32, FFIType.i32, FFIType.i32, FFIType.i32,
          FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr,
        ],
        returns: FFIType.ptr,
      },
      DestroyWindow: { args: [FFIType.ptr], returns: FFIType.i32 },
      DefWindowProcW: {
        args: [FFIType.ptr, FFIType.u32, FFIType.u64, FFIType.i64],
        returns: FFIType.i64,
      },
      LoadIconW: { args: [FFIType.ptr, FFIType.u64], returns: FFIType.ptr },
      PeekMessageW: {
        args: [FFIType.ptr, FFIType.ptr, FFIType.u32, FFIType.u32, FFIType.u32],
        returns: FFIType.i32,
      },
      TranslateMessage: { args: [FFIType.ptr], returns: FFIType.i32 },
      DispatchMessageW: { args: [FFIType.ptr], returns: FFIType.i64 },
      CreatePopupMenu: { args: [], returns: FFIType.ptr },
      AppendMenuW: {
        args: [FFIType.ptr, FFIType.u32, FFIType.u64, FFIType.ptr],
        returns: FFIType.i32,
      },
      DestroyMenu: { args: [FFIType.ptr], returns: FFIType.i32 },
      TrackPopupMenu: {
        args: [FFIType.ptr, FFIType.u32, FFIType.i32, FFIType.i32, FFIType.i32, FFIType.ptr, FFIType.ptr],
        returns: FFIType.i32,
      },
      GetCursorPos: { args: [FFIType.ptr], returns: FFIType.i32 },
      SetForegroundWindow: { args: [FFIType.ptr], returns: FFIType.i32 },
      ShowWindow: { args: [FFIType.ptr, FFIType.i32], returns: FFIType.i32 },
      IsWindowVisible: { args: [FFIType.ptr], returns: FFIType.i32 },
    });
    const shell32 = dlopen("shell32.dll", {
      Shell_NotifyIconW: { args: [FFIType.u32, FFIType.ptr], returns: FFIType.i32 },
      ExtractIconW: { args: [FFIType.ptr, FFIType.ptr, FFIType.u32], returns: FFIType.ptr },
    });

    const hInstance = kernel32.symbols.GetModuleHandleW(null);
    const consoleHwnd = kernel32.symbols.GetConsoleWindow();
    const isBunExe = process.execPath.toLowerCase().endsWith("bun.exe");
    const exeIcon = !isBunExe
      ? shell32.symbols.ExtractIconW(hInstance, ptr(wideNull(process.execPath)), 0)
      : null;
    const hIcon = exeIcon || user32.symbols.LoadIconW(null, IDI_APPLICATION);
    const className = wideNull(`MatchdayControlTray_${process.pid}`);
    const windowTitle = wideNull("Matchday Control Tray");

    let hwnd: ReturnType<typeof user32.symbols.CreateWindowExW> = null;

    const showContextMenu = () => {
      if (!hwnd) return;
      const menu = user32.symbols.CreatePopupMenu();
      if (!menu) return;
      try {
        const openLabel = wideNull("Open Control Panel");
        const consoleVisible = consoleHwnd ? user32.symbols.IsWindowVisible(consoleHwnd) !== 0 : false;
        const toggleLabel = wideNull(consoleVisible ? "Hide Console" : "Show Console");
        const quitLabel = wideNull("Quit Matchday Control");

        user32.symbols.AppendMenuW(menu, MF_STRING, CMD_OPEN, ptr(openLabel));
        if (consoleHwnd) {
          user32.symbols.AppendMenuW(menu, MF_STRING, CMD_TOGGLE_CONSOLE, ptr(toggleLabel));
        }
        user32.symbols.AppendMenuW(menu, MF_SEPARATOR, 0, null);
        user32.symbols.AppendMenuW(menu, MF_STRING, CMD_QUIT, ptr(quitLabel));

        const pt = new Int32Array(2);
        user32.symbols.GetCursorPos(ptr(pt));
        user32.symbols.SetForegroundWindow(hwnd);
        const cmd = user32.symbols.TrackPopupMenu(
          menu,
          TPM_RETURNCMD | TPM_RIGHTBUTTON,
          pt[0] ?? 0,
          pt[1] ?? 0,
          0,
          hwnd,
          null,
        );
        if (cmd === CMD_OPEN) {
          options.onOpenPanel();
        } else if (cmd === CMD_TOGGLE_CONSOLE && consoleHwnd) {
          user32.symbols.ShowWindow(consoleHwnd, consoleVisible ? SW_HIDE : SW_SHOW);
        } else if (cmd === CMD_QUIT) {
          options.onQuit();
        }
      } finally {
        user32.symbols.DestroyMenu(menu);
      }
    };

    const wndProc = new JSCallback(
      (h: number, msg: number, wParam: bigint, lParam: bigint) => {
        if (msg === WM_TRAYICON) {
          const mouseMsg = Number(lParam & 0xffffn);
          if (mouseMsg === WM_LBUTTONDBLCLK) {
            options.onOpenPanel();
          } else if (mouseMsg === WM_RBUTTONUP || mouseMsg === WM_CONTEXTMENU) {
            showContextMenu();
          }
          return 0n;
        }
        return user32.symbols.DefWindowProcW(h, msg, wParam, lParam);
      },
      {
        args: [FFIType.ptr, FFIType.u32, FFIType.u64, FFIType.i64],
        returns: FFIType.i64,
      },
    );

    const wc = Buffer.alloc(80);
    wc.writeUInt32LE(80, 0);
    wc.writeBigUInt64LE(BigInt(wndProc.ptr ?? 0), 8);
    wc.writeBigUInt64LE(BigInt(Number(hInstance ?? 0)), 24);
    wc.writeBigUInt64LE(BigInt(Number(hIcon ?? 0)), 32);
    wc.writeBigUInt64LE(BigInt(ptr(className)), 64);

    const atom = user32.symbols.RegisterClassExW(ptr(wc));
    if (!atom) {
      wndProc.close();
      return null;
    }

    hwnd = user32.symbols.CreateWindowExW(
      0,
      ptr(className),
      ptr(windowTitle),
      0,
      0, 0, 0, 0,
      null, null, hInstance, null,
    );
    if (!hwnd) {
      wndProc.close();
      return null;
    }

    const nid = Buffer.alloc(976);
    nid.writeUInt32LE(976, 0);
    nid.writeBigUInt64LE(BigInt(Number(hwnd)), 8);
    nid.writeUInt32LE(1, 16);
    nid.writeUInt32LE(NIF_MESSAGE | NIF_ICON | NIF_TIP, 20);
    nid.writeUInt32LE(WM_TRAYICON, 24);
    nid.writeBigUInt64LE(BigInt(Number(hIcon ?? 0)), 32);
    const tipBytes = Buffer.from(options.tooltip.slice(0, 127), "utf16le");
    tipBytes.copy(nid, 40);

    const added = shell32.symbols.Shell_NotifyIconW(NIM_ADD, ptr(nid));
    if (!added) {
      user32.symbols.DestroyWindow(hwnd);
      wndProc.close();
      return null;
    }

    // Hide the console window only after the tray icon is confirmed visible.
    if (consoleHwnd) {
      user32.symbols.ShowWindow(consoleHwnd, SW_HIDE);
    }

    const msgBuf = Buffer.alloc(48);
    const pump = setInterval(() => {
      while (user32.symbols.PeekMessageW(ptr(msgBuf), hwnd, 0, 0, PM_REMOVE) !== 0) {
        user32.symbols.TranslateMessage(ptr(msgBuf));
        user32.symbols.DispatchMessageW(ptr(msgBuf));
      }
    }, 100);
    pump.unref?.();

    let closed = false;
    return {
      close: () => {
        if (closed) return;
        closed = true;
        clearInterval(pump);
        try {
          shell32.symbols.Shell_NotifyIconW(NIM_DELETE, ptr(nid));
        } catch {
          // ignore
        }
        try {
          if (hwnd) user32.symbols.DestroyWindow(hwnd);
        } catch {
          // ignore
        }
        try {
          wndProc.close();
        } catch {
          // ignore
        }
      },
    };
  } catch {
    return null;
  }
}
