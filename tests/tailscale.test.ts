import assert from "node:assert/strict";
import test from "node:test";
import {
  bringTailscaleUp,
  getTailscaleStatus,
  resolveTailscaleExecutable,
  setTailscaleFunnel,
  type TailscaleCommandResult,
} from "../src/tailscale";

test("resolveTailscaleExecutable checks ProgramFiles, ProgramFiles(x86), and PATH fallback on Windows", () => {
  assert.equal(resolveTailscaleExecutable({ platform: "linux" }), null);

  const primary = resolveTailscaleExecutable({
    platform: "win32",
    env: { ProgramFiles: "D:\\Programs", "ProgramFiles(x86)": "D:\\Programs (x86)" },
    exists: (path) => path === "D:\\Programs\\Tailscale\\tailscale.exe",
    findOnPath: () => null,
  });
  assert.equal(primary, "D:\\Programs\\Tailscale\\tailscale.exe");

  const x86 = resolveTailscaleExecutable({
    platform: "win32",
    env: { ProgramFiles: "D:\\Programs", "ProgramFiles(x86)": "D:\\Programs (x86)" },
    exists: (path) => path === "D:\\Programs (x86)\\Tailscale\\tailscale.exe",
    findOnPath: () => null,
  });
  assert.equal(x86, "D:\\Programs (x86)\\Tailscale\\tailscale.exe");

  const fromPath = resolveTailscaleExecutable({
    platform: "win32",
    env: {},
    exists: (path) => path === "E:\\Tools\\Tailscale\\tailscale.exe",
    findOnPath: () => "E:\\Tools\\Tailscale\\tailscale.exe",
  });
  assert.equal(fromPath, "E:\\Tools\\Tailscale\\tailscale.exe");

  const missing = resolveTailscaleExecutable({
    platform: "win32",
    env: {},
    exists: () => false,
    findOnPath: () => null,
  });
  assert.equal(missing, null);
});

test("getTailscaleStatus returns unavailable when tailscale.exe is missing", async () => {
  const status = await getTailscaleStatus(3000, {
    platform: "win32",
    exists: () => false,
    findOnPath: () => null,
  });
  assert.deepEqual(status, {
    available: false,
    running: false,
    dnsName: null,
    tailnetUrl: null,
    funnelActive: false,
    funnelUrl: null,
    error: null,
  });
});

test("getTailscaleStatus parses running status and active Funnel for the target port", async () => {
  const calls: Array<{ args: string[]; timeoutMs: number }> = [];
  const status = await getTailscaleStatus(4123, {
    platform: "win32",
    exists: (path) => path === "C:\\Program Files\\Tailscale\\tailscale.exe",
    runCommand: async (_exe, args, timeoutMs): Promise<TailscaleCommandResult> => {
      calls.push({ args, timeoutMs });
      if (args[0] === "status") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            BackendState: "Running",
            Self: { DNSName: "studio-pc.tailnet.ts.net." },
          }),
          stderr: "",
          timedOut: false,
        };
      }
      return {
        exitCode: 0,
        stdout: "https://studio-pc.tailnet.ts.net.:443/ (Funnel on)\n|-- / proxy http://127.0.0.1:4123\n",
        stderr: "",
        timedOut: false,
      };
    },
  });

  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], { args: ["status", "--json"], timeoutMs: 2_000 });
  assert.deepEqual(calls[1], { args: ["funnel", "status"], timeoutMs: 2_000 });
  assert.deepEqual(status, {
    available: true,
    running: true,
    dnsName: "studio-pc.tailnet.ts.net",
    tailnetUrl: "https://studio-pc.tailnet.ts.net",
    funnelActive: true,
    funnelUrl: "https://studio-pc.tailnet.ts.net",
    error: null,
  });
});

test("getTailscaleStatus handles stopped daemon and timeouts without throwing", async () => {
  const stopped = await getTailscaleStatus(3000, {
    platform: "win32",
    exists: (path) => path === "C:\\Program Files\\Tailscale\\tailscale.exe",
    runCommand: async () => ({
      exitCode: 0,
      stdout: JSON.stringify({ BackendState: "Stopped", Self: { DNSName: "pc.tail.ts.net." } }),
      stderr: "",
      timedOut: false,
    }),
  });
  assert.equal(stopped.available, true);
  assert.equal(stopped.running, false);
  assert.equal(stopped.funnelActive, false);
  assert.equal(stopped.error, "Tailscale is stopped.");

  const timedOut = await getTailscaleStatus(3000, {
    platform: "win32",
    exists: (path) => path === "C:\\Program Files\\Tailscale\\tailscale.exe",
    runCommand: async () => ({
      exitCode: -1,
      stdout: "",
      stderr: "",
      timedOut: true,
    }),
  });
  assert.equal(timedOut.available, true);
  assert.equal(timedOut.running, false);
  assert.equal(timedOut.error, "Timed out checking Tailscale status.");
});

test("setTailscaleFunnel enables and disables Funnel with 8s timeout and returns updated status", async () => {
  let funnelEnabled = false;
  const commands: Array<{ args: string[]; timeoutMs: number }> = [];
  const deps = {
    platform: "win32" as const,
    exists: (path: string) => path === "C:\\Program Files\\Tailscale\\tailscale.exe",
    runCommand: async (_exe: string, args: string[], timeoutMs: number): Promise<TailscaleCommandResult> => {
      commands.push({ args, timeoutMs });
      if (args[0] === "funnel" && args[1] === "--bg") {
        funnelEnabled = true;
        return { exitCode: 0, stdout: "", stderr: "", timedOut: false };
      }
      if (args[0] === "funnel" && args[1] === "--https=443") {
        funnelEnabled = false;
        return { exitCode: 0, stdout: "", stderr: "", timedOut: false };
      }
      if (args[0] === "status") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({ BackendState: "Running", Self: { DNSName: "pc.tail.ts.net." } }),
          stderr: "",
          timedOut: false,
        };
      }
      return {
        exitCode: 0,
        stdout: funnelEnabled
          ? "https://pc.tail.ts.net (Funnel on)\n|-- / proxy http://127.0.0.1:4123\n"
          : "No serve config\n",
        stderr: "",
        timedOut: false,
      };
    },
  };

  const enabledStatus = await setTailscaleFunnel(4123, true, deps);
  assert.deepEqual(commands[0], { args: ["status", "--json"], timeoutMs: 2_000 });
  assert.deepEqual(commands[1], { args: ["funnel", "--bg", "4123"], timeoutMs: 8_000 });
  assert.equal(enabledStatus.funnelActive, true);
  assert.equal(enabledStatus.funnelUrl, "https://pc.tail.ts.net");
  assert.equal(enabledStatus.tailnetUrl, "https://pc.tail.ts.net");

  const disabledStatus = await setTailscaleFunnel(4123, false, deps);
  assert.deepEqual(commands[4], { args: ["funnel", "--https=443", "off"], timeoutMs: 8_000 });
  assert.equal(disabledStatus.funnelActive, false);
  assert.equal(disabledStatus.funnelUrl, null);
});

test("setTailscaleFunnel brings Tailscale up when stopped and normalizes clean https://...ts.net URLs", async () => {
  let backendState = "Stopped";
  let funnelEnabled = false;
  const commands: Array<{ exe: string; args: string[]; timeoutMs: number }> = [];

  const status = await setTailscaleFunnel(4123, true, {
    platform: "win32",
    exists: (path) => path === "C:\\Program Files\\Tailscale\\tailscale.exe",
    runCommand: async (exe, args, timeoutMs): Promise<TailscaleCommandResult> => {
      commands.push({ exe, args, timeoutMs });
      if (args[0] === "status") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({ BackendState: backendState, Self: { DNSName: "club.tail.ts.net." } }),
          stderr: "",
          timedOut: false,
        };
      }
      if (args[0] === "up") {
        backendState = "Running";
        return { exitCode: 0, stdout: "", stderr: "", timedOut: false };
      }
      if (args[0] === "funnel" && args[1] === "--bg") {
        funnelEnabled = true;
        return { exitCode: 0, stdout: "", stderr: "", timedOut: false };
      }
      return {
        exitCode: 0,
        stdout: funnelEnabled
          ? "https://club.tail.ts.net:443/ (Funnel on)\n|-- / proxy http://127.0.0.1:4123\n"
          : "No serve config\n",
        stderr: "",
        timedOut: false,
      };
    },
  });

  assert.deepEqual(
    commands.map((c) => c.args),
    [
      ["status", "--json"],
      ["up", "--timeout=5s"],
      ["status", "--json"],
      ["funnel", "--bg", "4123"],
      ["status", "--json"],
      ["funnel", "status"],
    ],
  );
  assert.equal(status.running, true);
  assert.equal(status.funnelActive, true);
  assert.equal(status.funnelUrl, "https://club.tail.ts.net");
  assert.equal(status.tailnetUrl, "https://club.tail.ts.net");
  assert.equal(status.error, null);
});

test("setTailscaleFunnel starts Windows Tailscale service via sc.exe when tailscale up fails initially", async () => {
  let backendState = "Stopped";
  let upAttempts = 0;
  let funnelEnabled = false;
  const commands: Array<{ exe: string; args: string[] }> = [];

  const status = await setTailscaleFunnel(4123, true, {
    platform: "win32",
    env: { SystemRoot: "C:\\Windows" },
    exists: (path) => path === "C:\\Program Files\\Tailscale\\tailscale.exe",
    runCommand: async (exe, args): Promise<TailscaleCommandResult> => {
      commands.push({ exe, args });
      if (exe.endsWith("sc.exe")) {
        return { exitCode: 0, stdout: "SERVICE_NAME: Tailscale", stderr: "", timedOut: false };
      }
      if (args[0] === "status") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({ BackendState: backendState, Self: { DNSName: "club.tail.ts.net." } }),
          stderr: "",
          timedOut: false,
        };
      }
      if (args[0] === "up") {
        upAttempts += 1;
        if (upAttempts === 1) {
          return { exitCode: 1, stdout: "", stderr: "failed to connect to local tailscaled", timedOut: false };
        }
        backendState = "Running";
        return { exitCode: 0, stdout: "", stderr: "", timedOut: false };
      }
      if (args[0] === "funnel" && args[1] === "--bg") {
        funnelEnabled = true;
        return { exitCode: 0, stdout: "", stderr: "", timedOut: false };
      }
      return {
        exitCode: 0,
        stdout: funnelEnabled
          ? "https://club.tail.ts.net (Funnel on)\n|-- / proxy http://127.0.0.1:4123\n"
          : "No serve config\n",
        stderr: "",
        timedOut: false,
      };
    },
  });

  assert.equal(commands.some((c) => c.exe === "C:\\Windows\\System32\\sc.exe" && c.args[0] === "start" && c.args[1] === "Tailscale"), true);
  assert.equal(status.running, true);
  assert.equal(status.funnelActive, true);
  assert.equal(status.funnelUrl, "https://club.tail.ts.net");
  assert.equal(status.error, null);
});

test("bringTailscaleUp returns clear error without throwing when NeedsLogin is required", async () => {
  const result = await bringTailscaleUp("C:\\Program Files\\Tailscale\\tailscale.exe", {
    platform: "win32",
    runCommand: async () => ({
      exitCode: 0,
      stdout: JSON.stringify({ BackendState: "NeedsLogin" }),
      stderr: "",
      timedOut: false,
    }),
  });

  assert.equal(result.ok, false);
  assert.match(result.error ?? "", /sign-in|log in/i);
});
