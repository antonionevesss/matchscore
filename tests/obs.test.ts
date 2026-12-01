import assert from "node:assert/strict";
import test from "node:test";
import { ObsWebSocketClient } from "../src/obs";

interface SentMessage {
  op: number;
  d: Record<string, unknown>;
}

class FakeWebSocket {
  static readonly OPEN = 1;
  static instances: FakeWebSocket[] = [];
  readonly url: string;
  readyState = 0;
  sent: SentMessage[] = [];
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
    queueMicrotask(() => {
      this.readyState = FakeWebSocket.OPEN;
      this.onmessage?.({ data: JSON.stringify({ op: 0, d: { rpcVersion: 1 } }) });
    });
  }

  send(value: string): void {
    const message = JSON.parse(value) as SentMessage;
    this.sent.push(message);
    if (message.op === 1) {
      queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ op: 2, d: {} }) }));
    }
    if (message.op === 6) {
      const responseData = message.d.requestType === "GetCurrentProgramScene"
        ? { sceneName: "Marcador" }
        : undefined;
      queueMicrotask(() => this.onmessage?.({
        data: JSON.stringify({
          op: 7,
          d: {
            requestId: message.d.requestId,
            requestStatus: { result: true },
            ...(responseData ? { responseData } : {}),
          },
        }),
      }));
    }
  }

  close(): void {
    this.readyState = 3;
    this.onclose?.();
  }
}

class FlakyProjectorWebSocket extends FakeWebSocket {
  static projectorAttempts = 0;

  override send(value: string): void {
    const message = JSON.parse(value) as SentMessage;
    if (message.op !== 6 || message.d.requestType !== "OpenVideoMixProjector") {
      super.send(value);
      return;
    }

    this.sent.push(message);
    FlakyProjectorWebSocket.projectorAttempts += 1;
    const succeeded = FlakyProjectorWebSocket.projectorAttempts > 1;
    queueMicrotask(() => this.onmessage?.({
      data: JSON.stringify({
        op: 7,
        d: {
          requestId: message.d.requestId,
          requestStatus: succeeded
            ? { result: true }
            : { result: false, comment: "Projector is not ready." },
        },
      }),
    }));
  }
}

class HangingWebSocket {
  static readonly OPEN = 1;
  readyState = 0;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;

  constructor(readonly url: string) {}

  send(): void {}

  close(): void {
    this.readyState = 3;
  }
}

class RecoveringWebSocket {
  static readonly OPEN = 1;
  static instances: RecoveringWebSocket[] = [];
  readonly index: number;
  readyState = 0;
  sent: SentMessage[] = [];
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;

  constructor(readonly url: string) {
    this.index = RecoveringWebSocket.instances.length;
    RecoveringWebSocket.instances.push(this);
    queueMicrotask(() => {
      this.readyState = RecoveringWebSocket.OPEN;
      this.onmessage?.({ data: JSON.stringify({ op: 0, d: { rpcVersion: 1 } }) });
    });
  }

  send(value: string): void {
    const message = JSON.parse(value) as SentMessage;
    this.sent.push(message);
    if (message.op === 1) {
      queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ op: 2, d: {} }) }));
      return;
    }
    if (message.op !== 6) return;
    if (this.index === 0 && message.d.requestType === "SetCurrentProgramScene") return;
    const responseData = message.d.requestType === "GetCurrentProgramScene"
      ? { sceneName: "Marcador" }
      : undefined;
    queueMicrotask(() => this.onmessage?.({
      data: JSON.stringify({
        op: 7,
        d: {
          requestId: message.d.requestId,
          requestStatus: { result: true },
          ...(responseData ? { responseData } : {}),
        },
      }),
    }));
  }

  close(): void {
    this.readyState = 3;
    this.onclose?.();
  }
}

test("cliente OBS autentica, liga e troca a cena", async () => {
  const original = globalThis.WebSocket;
  Object.defineProperty(globalThis, "WebSocket", {
    configurable: true,
    value: FakeWebSocket as unknown as typeof WebSocket,
  });
  try {
    const client = new ObsWebSocketClient({
      enabled: true,
      host: "127.0.0.1",
      port: 4455,
      password: "obs-secret",
      scenes: {
        matchscore: "Marcador",
        goal: "Alerta de golo",
        sponsors: "Patrocinadores",
        music: "Música inicial",
      },
      sceneLabels: { music: "Música inicial" },
      previewProjector: { enabled: true, monitorIndex: 1, autoOpen: false },
    }, { detectPreviewProjectors: async () => 0 });
    client.start();
    await client.testConnection();
    assert.equal(client.status().currentSceneName, "Marcador");
    const result = await client.setScene("goal");
    assert.deepEqual(result, { sceneKey: "goal", sceneName: "Alerta de golo" });
    assert.equal(client.status().connected, true);
    const socket = FakeWebSocket.instances.at(-1)!;
    assert.equal(socket.url, "ws://127.0.0.1:4455");
    assert.equal(socket.sent.some((message) => message.op === 1), true);
    const sceneRequest = socket.sent.find((message) => message.d.requestType === "SetCurrentProgramScene");
    assert.equal(sceneRequest?.d.requestType, "SetCurrentProgramScene");
    assert.deepEqual(sceneRequest?.d.requestData, { sceneName: "Alerta de golo" });
    const music = await client.setScene("music");
    assert.deepEqual(music, { sceneKey: "music", sceneName: "Música inicial" });
    const musicRequest = socket.sent.filter((message) => message.op === 6).at(-1);
    assert.equal(musicRequest?.d.requestType, "SetCurrentProgramScene");
    assert.deepEqual(musicRequest?.d.requestData, { sceneName: "Música inicial" });
    const projector = await client.openPreviewProjector();
    assert.deepEqual(projector, { monitorIndex: 1, alreadyOpen: false });
    assert.equal(client.status().previewProjectorOpen, null);
    const projectorRequest = socket.sent.filter((message) => message.op === 6).at(-1);
    assert.equal(projectorRequest?.d.requestType, "OpenVideoMixProjector");
    assert.deepEqual(projectorRequest?.d.requestData, {
      videoMixType: "OBS_WEBSOCKET_VIDEO_MIX_TYPE_PREVIEW",
      monitorIndex: 1,
    });
    const duplicate = await client.openPreviewProjector();
    assert.deepEqual(duplicate, { monitorIndex: 1, alreadyOpen: true });
    assert.equal(socket.sent.filter((message) => message.d.requestType === "OpenVideoMixProjector").length, 1);
    client.stop();
  } finally {
    Object.defineProperty(globalThis, "WebSocket", { configurable: true, value: original });
  }
});

test("cliente OBS abre o projetor automaticamente ao ligar", async () => {
  const original = globalThis.WebSocket;
  Object.defineProperty(globalThis, "WebSocket", {
    configurable: true,
    value: FakeWebSocket as unknown as typeof WebSocket,
  });
  try {
    const client = new ObsWebSocketClient({
      enabled: true,
      host: "127.0.0.1",
      port: 4455,
      password: "",
      scenes: { matchscore: "Marcador" },
      previewProjector: { enabled: true, monitorIndex: 1, autoOpen: true },
    }, { detectPreviewProjectors: async () => 0 });
    client.start();
    await client.testConnection();
    await Bun.sleep(10);
    const socket = FakeWebSocket.instances.at(-1)!;
    assert.equal(client.status().previewProjectorOpen, null);
    assert.equal(socket.sent.some((message) => message.d.requestType === "OpenVideoMixProjector"), true);
    assert.equal(socket.sent.filter((message) => message.d.requestType === "OpenVideoMixProjector").length, 1);
    client.stop();
  } finally {
    Object.defineProperty(globalThis, "WebSocket", { configurable: true, value: original });
  }
});

test("projetor automático repete uma falha transitória de forma limitada", async () => {
  const original = globalThis.WebSocket;
  FakeWebSocket.instances = [];
  FlakyProjectorWebSocket.projectorAttempts = 0;
  Object.defineProperty(globalThis, "WebSocket", {
    configurable: true,
    value: FlakyProjectorWebSocket as unknown as typeof WebSocket,
  });
  try {
    const client = new ObsWebSocketClient({
      enabled: true,
      host: "127.0.0.1",
      port: 4455,
      password: "",
      scenes: { matchscore: "Marcador" },
      previewProjector: { enabled: true, monitorIndex: 1, autoOpen: true },
    }, {
      detectPreviewProjectors: async () => 0,
      autoProjectorRetryDelaysMs: [1],
    });
    client.start();
    await client.testConnection();
    await Bun.sleep(25);

    const socket = FakeWebSocket.instances.at(-1)!;
    assert.equal(
      socket.sent.filter((message) => message.d.requestType === "OpenVideoMixProjector").length,
      2,
    );
    assert.equal(FlakyProjectorWebSocket.projectorAttempts, 2);
    assert.equal(client.status().lastError, null);
    client.stop();
  } finally {
    Object.defineProperty(globalThis, "WebSocket", { configurable: true, value: original });
  }
});

test("cliente OBS não envia outro pedido quando já existe uma janela confirmada", async () => {
  const original = globalThis.WebSocket;
  Object.defineProperty(globalThis, "WebSocket", {
    configurable: true,
    value: FakeWebSocket as unknown as typeof WebSocket,
  });
  try {
    const client = new ObsWebSocketClient({
      enabled: true,
      host: "127.0.0.1",
      port: 4455,
      password: "",
      scenes: { matchscore: "Marcador" },
      previewProjector: { enabled: true, monitorIndex: 1, autoOpen: false },
    }, { detectPreviewProjectors: async () => 1 });
    client.start();
    await client.testConnection();
    const result = await client.openPreviewProjector();
    const socket = FakeWebSocket.instances.at(-1)!;
    assert.deepEqual(result, { monitorIndex: 1, alreadyOpen: true });
    assert.equal(client.status().previewProjectorOpen, true);
    assert.equal(socket.sent.filter((message) => message.d.requestType === "OpenVideoMixProjector").length, 0);
    client.stop();
  } finally {
    Object.defineProperty(globalThis, "WebSocket", { configurable: true, value: original });
  }
});

test("cliente OBS abandona um handshake bloqueado e agenda reconexão", async () => {
  const original = globalThis.WebSocket;
  Object.defineProperty(globalThis, "WebSocket", {
    configurable: true,
    value: HangingWebSocket as unknown as typeof WebSocket,
  });
  try {
    const client = new ObsWebSocketClient({
      enabled: true,
      host: "127.0.0.1",
      port: 4455,
      password: "",
      scenes: { matchscore: "Marcador" },
      previewProjector: { enabled: false, monitorIndex: 1, autoOpen: false },
    }, {
      connectionTimeoutMs: 25,
      healthCheckIntervalMs: 10_000,
      reconnectDelaysMs: [1_000],
    });
    client.start();
    await assert.rejects(() => client.testConnection(), /handshake timed out/);
    assert.equal(client.status().connected, false);
    assert.equal(client.status().reconnecting, true);
    client.stop();
  } finally {
    Object.defineProperty(globalThis, "WebSocket", { configurable: true, value: original });
  }
});

test("evento tardio de um socket antigo não derruba a ligação reconfigurada", async () => {
  const original = globalThis.WebSocket;
  Object.defineProperty(globalThis, "WebSocket", {
    configurable: true,
    value: FakeWebSocket as unknown as typeof WebSocket,
  });
  try {
    const config = {
      enabled: true,
      host: "127.0.0.1",
      port: 4455,
      password: "",
      scenes: { matchscore: "Marcador" },
      previewProjector: { enabled: false, monitorIndex: 1, autoOpen: false },
    };
    const client = new ObsWebSocketClient(config);
    client.start();
    await client.testConnection();
    const oldSocket = FakeWebSocket.instances.at(-1)!;
    const delayedOldClose = oldSocket.onclose;

    client.reconfigure({ ...config, host: "localhost" });
    await client.testConnection();
    const newSocket = FakeWebSocket.instances.at(-1)!;
    assert.notEqual(newSocket, oldSocket);
    delayedOldClose?.();
    assert.equal(client.status().connected, true);
    assert.equal(newSocket.readyState, FakeWebSocket.OPEN);
    client.stop();
  } finally {
    Object.defineProperty(globalThis, "WebSocket", { configurable: true, value: original });
  }
});

test("comando de cena é repetido uma vez após uma quebra transitória", async () => {
  const original = globalThis.WebSocket;
  RecoveringWebSocket.instances = [];
  Object.defineProperty(globalThis, "WebSocket", {
    configurable: true,
    value: RecoveringWebSocket as unknown as typeof WebSocket,
  });
  try {
    const client = new ObsWebSocketClient({
      enabled: true,
      host: "127.0.0.1",
      port: 4455,
      password: "",
      scenes: { matchscore: "Marcador", goal: "Golo" },
      previewProjector: { enabled: false, monitorIndex: 1, autoOpen: false },
    }, {
      requestTimeoutMs: 25,
      healthCheckIntervalMs: 10_000,
      reconnectDelaysMs: [1_000],
    });
    client.start();
    await client.testConnection();

    const result = await client.setScene("goal");
    assert.deepEqual(result, { sceneKey: "goal", sceneName: "Golo" });
    assert.equal(RecoveringWebSocket.instances.length, 2);
    assert.equal(client.status().connected, true);
    assert.equal(client.status().currentSceneName, "Golo");
    assert.equal(
      RecoveringWebSocket.instances.every((socket) =>
        socket.sent.some((message) => message.d.requestType === "SetCurrentProgramScene")
      ),
      true,
    );
    client.stop();
  } finally {
    Object.defineProperty(globalThis, "WebSocket", { configurable: true, value: original });
  }
});

test("cliente OBS desativado não tenta ligar", async () => {
  const client = new ObsWebSocketClient();
  assert.equal(client.status().enabled, false);
  assert.equal(client.status().previewProjectorOpen, null);
  await assert.rejects(() => client.setScene("matchscore"), /disabled/);
  client.stop();
});

test("verificação assíncrona do processo não bloqueia e atualiza o estado", async () => {
  let checks = 0;
  const client = new ObsWebSocketClient({
    enabled: true,
    host: "127.0.0.1",
    port: 4455,
    password: "",
    scenes: { matchscore: "Marcador" },
    previewProjector: { enabled: true, monitorIndex: 1, autoOpen: false },
  }, {
    detectObsProcessStateAsync: async () => {
      checks += 1;
      await Bun.sleep(5);
      return "visible";
    },
    detectPreviewProjectors: async () => 0,
  });

  const [first, second] = await Promise.all([
    client.refreshProcessStateAsync(),
    client.refreshProcessStateAsync(),
  ]);
  assert.equal(first, "visible");
  assert.equal(second, "visible");
  assert.equal(checks, 1);
  assert.equal(client.status().processState, "visible");
  assert.ok(client.status().processLastCheckedAt);
  client.stop();
});

test("cliente OBS transita para o host de backup quando o primário falha", async () => {
  const original = globalThis.WebSocket;
  const attempts: string[] = [];

  class FailoverWebSocket extends FakeWebSocket {
    constructor(url: string) {
      attempts.push(url);
      if (url.includes("192.168.1.100")) {
        super(url);
        queueMicrotask(() => {
          this.readyState = 3;
          this.onerror?.();
          this.onclose?.();
        });
        return;
      }
      super(url);
    }
  }

  Object.defineProperty(globalThis, "WebSocket", { configurable: true, value: FailoverWebSocket });
  try {
    const client = new ObsWebSocketClient({
      enabled: true,
      host: "192.168.1.100",
      backupHost: "192.168.1.101",
      port: 4455,
      password: "",
      scenes: { matchscore: "Marcador" },
      previewProjector: { enabled: false, monitorIndex: 1, autoOpen: false },
    });

    const status = await client.testConnection();
    assert.equal(status.connected, true);
    assert.equal(status.activeHost, "192.168.1.101");
    assert.equal(status.host, "192.168.1.100");
    assert.equal(status.backupHost, "192.168.1.101");
    assert.equal(attempts.length, 2);
    assert.ok(attempts[0].includes("192.168.1.100"));
    assert.ok(attempts[1].includes("192.168.1.101"));
    client.stop();
  } finally {
    Object.defineProperty(globalThis, "WebSocket", { configurable: true, value: original });
  }
});

test("host malformado rejeita sem ReferenceError de TDZ e não bloqueia tentativas seguintes", async () => {
  const original = globalThis.WebSocket;
  Object.defineProperty(globalThis, "WebSocket", {
    configurable: true,
    value: FakeWebSocket as unknown as typeof WebSocket,
  });
  try {
    const client = new ObsWebSocketClient({
      enabled: true,
      host: "127.0.0.1:4455",
      port: 4455,
      password: "",
      scenes: { matchscore: "Marcador" },
      previewProjector: { enabled: false, monitorIndex: 1, autoOpen: false },
    }, {
      reconnectDelaysMs: [10_000],
      healthCheckIntervalMs: 10_000,
    });

    await assert.rejects(() => client.testConnection(), /Invalid OBS WebSocket host/);
    // Must not wedge `this.connecting` on subsequent calls.
    await assert.rejects(() => client.testConnection(), /Invalid OBS WebSocket host/);
    assert.equal(client.status().connected, false);
    client.stop();
  } finally {
    Object.defineProperty(globalThis, "WebSocket", { configurable: true, value: original });
  }
});

test("host primário malformado faz failover para o host de backup válido", async () => {
  const original = globalThis.WebSocket;
  FakeWebSocket.instances = [];
  Object.defineProperty(globalThis, "WebSocket", {
    configurable: true,
    value: FakeWebSocket as unknown as typeof WebSocket,
  });
  try {
    const client = new ObsWebSocketClient({
      enabled: true,
      host: "ws://127.0.0.1/bad",
      backupHost: "127.0.0.1",
      port: 4455,
      password: "",
      scenes: { matchscore: "Marcador" },
      previewProjector: { enabled: false, monitorIndex: 1, autoOpen: false },
    });

    const status = await client.testConnection();
    assert.equal(status.connected, true);
    assert.equal(status.activeHost, "127.0.0.1");
    client.stop();
  } finally {
    Object.defineProperty(globalThis, "WebSocket", { configurable: true, value: original });
  }
});

test("connect() após stop() rejeita imediatamente em vez de ficar pendente", async () => {
  const original = globalThis.WebSocket;
  Object.defineProperty(globalThis, "WebSocket", {
    configurable: true,
    value: FakeWebSocket as unknown as typeof WebSocket,
  });
  try {
    const client = new ObsWebSocketClient({
      enabled: true,
      host: "127.0.0.1",
      port: 4455,
      password: "",
      scenes: { matchscore: "Marcador" },
      previewProjector: { enabled: false, monitorIndex: 1, autoOpen: false },
    });
    client.start();
    client.stop();

    await assert.rejects(() => client.testConnection(), /OBS connection stopped/);
  } finally {
    Object.defineProperty(globalThis, "WebSocket", { configurable: true, value: original });
  }
});

test("verificação periódica de saúde respeita o backoff de reconexão", async () => {
  const original = globalThis.WebSocket;
  let attempts = 0;

  class FailingWebSocket {
    static readonly OPEN = 1;
    readyState = 3;
    onmessage: ((event: { data: string }) => void) | null = null;
    onerror: (() => void) | null = null;
    onclose: (() => void) | null = null;

    constructor(readonly url: string) {
      attempts += 1;
      queueMicrotask(() => {
        this.onerror?.();
        this.onclose?.();
      });
    }

    send(): void {}
    close(): void {}
  }

  Object.defineProperty(globalThis, "WebSocket", {
    configurable: true,
    value: FailingWebSocket as unknown as typeof WebSocket,
  });
  try {
    const client = new ObsWebSocketClient({
      enabled: true,
      host: "127.0.0.1",
      port: 4455,
      password: "",
      scenes: { matchscore: "Marcador" },
      previewProjector: { enabled: false, monitorIndex: 1, autoOpen: false },
    }, {
      healthCheckIntervalMs: 15,
      reconnectDelaysMs: [250],
    });
    client.start();
    await Bun.sleep(90);
    assert.equal(attempts, 1);
    assert.equal(client.status().reconnecting, true);
    client.stop();
  } finally {
    Object.defineProperty(globalThis, "WebSocket", { configurable: true, value: original });
  }
});

test("refreshPreviewProjectorState e refreshProcessStateAsync coalescem chamadas concorrentes e fazem cache de resultados negativos", async () => {
  let projectorChecks = 0;
  let processChecks = 0;
  const client = new ObsWebSocketClient({
    enabled: true,
    host: "127.0.0.1",
    port: 4455,
    password: "",
    scenes: { matchscore: "Marcador" },
    previewProjector: { enabled: true, monitorIndex: 1, autoOpen: false },
  }, {
    detectPreviewProjectors: async () => {
      projectorChecks += 1;
      await Bun.sleep(10);
      return null;
    },
    detectObsProcessStateAsync: async () => {
      processChecks += 1;
      await Bun.sleep(10);
      return "unknown";
    },
  });

  const [p1, p2] = await Promise.all([
    client.refreshPreviewProjectorState(),
    client.refreshPreviewProjectorState(),
  ]);
  assert.equal(p1, null);
  assert.equal(p2, null);
  assert.equal(projectorChecks, 1);

  // Subsequent call within TTL must hit negative-result cache.
  const p3 = await client.refreshPreviewProjectorState();
  assert.equal(p3, null);
  assert.equal(projectorChecks, 1);

  const [s1, s2] = await Promise.all([
    client.refreshProcessStateAsync(),
    client.refreshProcessStateAsync(),
  ]);
  assert.equal(s1, "unknown");
  assert.equal(s2, "unknown");
  assert.equal(processChecks, 1);

  // Subsequent call within TTL must hit negative-result cache for "unknown".
  const s3 = await client.refreshProcessStateAsync();
  assert.equal(s3, "unknown");
  assert.equal(processChecks, 1);

  client.stop();
});
