import { createECDH, randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import webpush from 'web-push';
import { Monitor, readStatus, validSubscription } from './monitor.mjs';

const UUID_V4_RE = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const ORIGIN = 'https://stonehousedesk.cn';

export function formatBeijingTime(ms) {
  return new Date(ms + 8 * 3600_000).toISOString().replace('T', ' ').replace('Z', ' +08:00');
}

export function syntheticDrillDevice() {
  return {
    id: randomUUID(),
    subscription: {
      endpoint: 'https://web.push.apple.com/' + randomUUID(),
      keys: {
        p256dh: createECDH('prime256v1').generateKeys().toString('base64url'),
        auth: randomBytes(16).toString('base64url'),
      },
    },
  };
}

export function parseDrillArgs(argv) {
  let mode = null;
  let confirmLivePush = '';
  let deviceId = null;
  let allDevices = false;
  let listDevices = false;
  let offline = false;
  let recoveryDelayMs = null;
  let extraFailures = 1;
  let ackExpired = false;

  const takeValue = (arg, index) => {
    const eq = arg.indexOf('=');
    if (eq !== -1) return { value: arg.slice(eq + 1), nextIndex: index };
    if (index + 1 >= argv.length) throw new Error(`missing value for ${arg}`);
    return { value: argv[index + 1], nextIndex: index + 1 };
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--dry-run') {
      if (mode === 'live') throw new Error('cannot combine --dry-run and --live');
      mode = 'dry-run';
    } else if (arg === '--live') {
      if (mode === 'dry-run') throw new Error('cannot combine --dry-run and --live');
      mode = 'live';
    } else if (arg === '--confirm-live-push' || arg.startsWith('--confirm-live-push=')) {
      const taken = takeValue(arg, i);
      confirmLivePush = taken.value;
      i = taken.nextIndex;
    } else if (arg === '--device-id' || arg.startsWith('--device-id=')) {
      const taken = takeValue(arg, i);
      if (!UUID_V4_RE.test(taken.value)) throw new Error('invalid --device-id UUID');
      deviceId = taken.value;
      i = taken.nextIndex;
    } else if (arg === '--all-devices') {
      allDevices = true;
    } else if (arg === '--list-devices') {
      listDevices = true;
    } else if (arg === '--offline') {
      offline = true;
    } else if (arg === '--recovery-delay-ms' || arg.startsWith('--recovery-delay-ms=')) {
      const taken = takeValue(arg, i);
      if (!/^\d+$/.test(taken.value)) throw new Error('invalid --recovery-delay-ms');
      const parsed = Number(taken.value);
      if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > 300_000) {
        throw new Error('--recovery-delay-ms must be between 0 and 300000');
      }
      recoveryDelayMs = parsed;
      i = taken.nextIndex;
    } else if (arg === '--extra-failures' || arg.startsWith('--extra-failures=')) {
      const taken = takeValue(arg, i);
      if (!/^\d+$/.test(taken.value)) throw new Error('invalid --extra-failures');
      const parsed = Number(taken.value);
      if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > 5) {
        throw new Error('--extra-failures must be between 0 and 5');
      }
      extraFailures = parsed;
      i = taken.nextIndex;
    } else if (arg === '--ack-expired') {
      ackExpired = true;
    } else {
      throw new Error(`unknown drill option: ${arg}`);
    }
  }

  const resolvedMode = mode ?? 'dry-run';
  if (listDevices && resolvedMode === 'live') {
    throw new Error('--list-devices is read-only and cannot be combined with --live');
  }
  if (resolvedMode === 'live') {
    if (offline) throw new Error('--live cannot be combined with --offline');
    if (confirmLivePush !== 'AUTHORIZED') {
      throw new Error('live Apple push drill requires --confirm-live-push=AUTHORIZED');
    }
  }

  return {
    mode: resolvedMode,
    confirmLivePush,
    deviceId,
    allDevices,
    listDevices,
    offline,
    recoveryDelayMs: recoveryDelayMs ?? (resolvedMode === 'live' ? 15_000 : 0),
    extraFailures,
    ackExpired,
  };
}

export function readBaselineStatus(databasePath) {
  if (!databasePath || !existsSync(databasePath)) return null;
  let db;
  try {
    db = new DatabaseSync(databasePath, { readOnly: true });
    return readStatus(db);
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

function createLocalDryRunPush(identity) {
  return async (sub, type, topic) => {
    if (!validSubscription(sub) || !['outage', 'recovery'].includes(type)) {
      throw new Error('invalid push destination or event');
    }
    const sentAt = Date.now();
    if (identity?.publicKey && identity?.privateKey) {
      const audience = new URL(sub.endpoint).origin;
      const vapidHeaders = webpush.getVapidHeaders(
        audience, ORIGIN, identity.publicKey, identity.privateKey, 'aes128gcm',
      );
      webpush.generateRequestDetails(sub, JSON.stringify({ type }), {
        TTL: 3600, urgency: 'high', topic, headers: vapidHeaders,
      });
    }
    const receivedAt = Date.now();
    return {
      status: 201,
      retryMs: 0,
      sentAt,
      receivedAt,
      serverDate: new Date(receivedAt).toUTCString(),
      apnsId: null,
    };
  };
}

export async function runDrill({
  mode = 'dry-run',
  confirmLivePush = '',
  deviceId = null,
  allDevices = false,
  listDevices = false,
  offline = false,
  recoveryDelayMs = 0,
  extraFailures = 1,
  ackExpired = false,
  databasePath = null,
  identity = null,
  ports = null,
  dryRunPush = null,
  wait = ms => sleep(ms),
}) {
  if (mode === 'live') {
    if (offline) throw new Error('--live cannot be combined with --offline');
    if (confirmLivePush !== 'AUTHORIZED') {
      throw new Error('live Apple push drill requires --confirm-live-push=AUTHORIZED');
    }
    if (!ports?.snapshot || !ports?.push) {
      throw new Error('live drill requires snapshot and push ports');
    }
  }

  const baselineStatus = readBaselineStatus(databasePath);
  let snapshot;
  if (offline) {
    snapshot = { revision: 0, devices: [syntheticDrillDevice()] };
  } else {
    if (!ports?.snapshot) throw new Error('snapshot port is required when not using --offline');
    const challenge = randomBytes(24).toString('base64url');
    const fetched = await ports.snapshot(challenge);
    if (!fetched || fetched.challenge !== challenge || !Array.isArray(fetched.devices)) {
      throw new Error('invalid snapshot response from private tunnel');
    }
    snapshot = { revision: fetched.revision, devices: fetched.devices };
  }

  if (listDevices) {
    return {
      mode: 'list-devices',
      trigger: 'read-only-inventory',
      generatedAt: new Date().toISOString(),
      generatedAtBeijing: formatBeijingTime(Date.now()),
      baselineStatus,
      snapshot: {
        revision: snapshot.revision,
        totalDevices: snapshot.devices.length,
        devices: snapshot.devices.map(d => ({
          id: d.id,
          host: new URL(d.subscription.endpoint).hostname,
        })),
      },
    };
  }

  let selectedDevices = snapshot.devices;
  if (deviceId) {
    selectedDevices = snapshot.devices.filter(d => d.id === deviceId);
    if (selectedDevices.length === 0) {
      throw new Error(`target device ${deviceId} not found in current snapshot`);
    }
  } else if (mode === 'live' && selectedDevices.length > 1 && !allDevices) {
    throw new Error('multiple devices registered; specify --device-id <uuid> or --all-devices');
  }
  if (selectedDevices.length === 0) {
    throw new Error('no registered devices available for drill');
  }

  const simulatedPush = dryRunPush ?? createLocalDryRunPush(identity);
  const steps = [];
  const transitions = [];
  const deliveries = [];
  const skippedExpiredIds = new Set();
  const acknowledgedExpiredIds = new Set();
  let currentHealthy = true;
  let currentStepWallAt = Date.now();
  let incidentProbeAt = null;
  let recoveryProbeAt = null;

  const drillPorts = {
    probe: async () => currentHealthy,
    snapshot: async challenge => ({
      challenge,
      revision: snapshot.revision,
      devices: selectedDevices,
    }),
    expired: async id => {
      if (ackExpired && mode === 'live' && ports?.expired) {
        await ports.expired(id);
        acknowledgedExpiredIds.add(id);
      } else {
        skippedExpiredIds.add(id);
      }
    },
    push: async (sub, type, topic) => (
      mode === 'live' ? ports.push(sub, type, topic) : simulatedPush(sub, type, topic)
    ),
    onEvent: event => {
      if (event.event === 'outage_opened') {
        incidentProbeAt = currentStepWallAt;
        transitions.push({
          event: event.event,
          incident: event.incident,
          failures: event.failures,
          probeAt: new Date(currentStepWallAt).toISOString(),
          probeAtBeijing: formatBeijingTime(currentStepWallAt),
        });
      } else if (event.event === 'incident_recovered') {
        recoveryProbeAt = currentStepWallAt;
        transitions.push({
          event: event.event,
          incident: event.incident,
          failures: event.failures,
          probeAt: new Date(currentStepWallAt).toISOString(),
          probeAtBeijing: formatBeijingTime(currentStepWallAt),
        });
      } else if (event.event === 'delivery') {
        const triggerProbeAt = event.type === 'outage'
          ? (incidentProbeAt ?? currentStepWallAt)
          : (recoveryProbeAt ?? currentStepWallAt);
        deliveries.push({
          type: event.type,
          incident: event.incident,
          topic: event.topic,
          deviceId: event.deviceId,
          attempt: event.attempt,
          outcome: event.outcome,
          appleHttpStatus: event.status,
          simulated: mode !== 'live',
          probeAt: new Date(triggerProbeAt).toISOString(),
          probeAtBeijing: formatBeijingTime(triggerProbeAt),
          appleSentAt: new Date(event.sentAt).toISOString(),
          appleSentAtBeijing: formatBeijingTime(event.sentAt),
          appleReceivedAt: new Date(event.receivedAt).toISOString(),
          appleReceivedAtBeijing: formatBeijingTime(event.receivedAt),
          appleDateHeader: event.serverDate,
          apnsId: event.apnsId,
        });
      }
    },
  };

  // Strictly isolated in-memory SQLite: never opens or mutates production monitor.db.
  const monitor = new Monitor(':memory:', drillPorts);
  const baseWall = Date.now();
  const preRecoveryTicks = 4 + extraFailures;
  let tickClock = baseWall - preRecoveryTicks * 60_000;

  const runStep = async (name, healthy, nextTickClock) => {
    currentHealthy = healthy;
    currentStepWallAt = Date.now();
    tickClock = nextTickClock;
    const beforeDeliveries = deliveries.length;
    await monitor.tick(tickClock);
    const state = monitor.status(tickClock);
    const activeIncident = monitor.db.prepare('SELECT incident FROM monitor').get().incident;
    steps.push({
      step: name,
      healthy,
      probeAt: new Date(currentStepWallAt).toISOString(),
      probeAtBeijing: formatBeijingTime(currentStepWallAt),
      failures: state.failures,
      outage: state.outage,
      incident: activeIncident,
      deliveriesTriggered: deliveries.length - beforeDeliveries,
    });
  };

  try {
    await runStep('baseline', true, tickClock);
    await runStep('failure-1', false, tickClock + 60_000);
    await runStep('failure-2', false, tickClock + 60_000);
    await runStep('failure-3', false, tickClock + 60_000);
    for (let k = 1; k <= extraFailures; k++) {
      await runStep(`failure-${3 + k}-sustained`, false, tickClock + 60_000);
    }
    if (recoveryDelayMs > 0) await wait(recoveryDelayMs);
    await runStep('recovery', true, Math.max(Date.now(), tickClock + 60_000));
  } finally {
    monitor.close();
  }

  const opened = transitions.find(t => t.event === 'outage_opened') ?? null;
  const recovered = transitions.find(t => t.event === 'incident_recovered') ?? null;
  const incident = opened?.incident ?? null;
  const f1 = steps.find(s => s.step === 'failure-1');
  const f2 = steps.find(s => s.step === 'failure-2');
  const f3 = steps.find(s => s.step === 'failure-3');
  const sustainedSteps = steps.filter(s => s.step.endsWith('-sustained'));
  const recStep = steps.find(s => s.step === 'recovery');

  const threeConsecutiveFailuresOpenedOutage = Boolean(
    f1 && f1.failures === 1 && f1.outage === 0 && f1.deliveriesTriggered === 0 &&
    f2 && f2.failures === 2 && f2.outage === 0 && f2.deliveriesTriggered === 0 &&
    f3 && f3.failures === 3 && f3.outage === 1 && incident && opened,
  );
  const sustainedFailureDidNotDuplicate = Boolean(
    incident &&
    transitions.filter(t => t.event === 'outage_opened').length === 1 &&
    deliveries.filter(d => d.type === 'outage' && d.attempt === 1).length === selectedDevices.length &&
    sustainedSteps.every(s => s.failures === 3 && s.outage === 1 && s.incident === incident),
  );
  const firstSuccessTriggeredRecovery = Boolean(
    recStep && recStep.failures === 0 && recStep.outage === 0 &&
    recovered && incident && recovered.incident === incident,
  );
  const incidentIdConsistent = Boolean(
    incident && deliveries.length > 0 &&
    deliveries.every(d => d.incident === incident && d.topic === `${d.type}-${incident}`),
  );
  const outageDeliveredBeforeRecovery = selectedDevices.every(d => {
    const acceptedOutIdx = deliveries.findIndex(x => x.deviceId === d.id && x.type === 'outage' && x.outcome === 'accepted');
    const firstRecIdx = deliveries.findIndex(x => x.deviceId === d.id && x.type === 'recovery');
    if (acceptedOutIdx === -1 || firstRecIdx === -1) return false;
    return acceptedOutIdx < firstRecIdx &&
      Date.parse(deliveries[acceptedOutIdx].appleReceivedAt) <= Date.parse(deliveries[firstRecIdx].appleSentAt);
  });
  const allDeliveriesAccepted = selectedDevices.every(d => (
    deliveries.some(x => x.deviceId === d.id && x.type === 'outage' && x.outcome === 'accepted') &&
    deliveries.some(x => x.deviceId === d.id && x.type === 'recovery' && x.outcome === 'accepted')
  ));

  return {
    mode,
    trigger: 'synthetic',
    evidenceLevel: mode === 'live'
      ? 'apple-accepted-awaiting-iphone-check'
      : 'simulated-delivery',
    productionStateUntouched: true,
    baselineStatus,
    snapshot: {
      revision: snapshot.revision,
      totalDevices: snapshot.devices.length,
      selectedDeviceIds: selectedDevices.map(d => d.id),
      offlineSynthetic: offline,
    },
    incident,
    steps,
    transitions,
    deliveries,
    expirySideEffects: {
      ackExpiredEnabled: ackExpired && mode === 'live',
      acknowledgedExpiredIds: [...acknowledgedExpiredIds],
      skippedExpiredIds: [...skippedExpiredIds],
    },
    checks: {
      threeConsecutiveFailuresOpenedOutage,
      sustainedFailureDidNotDuplicate,
      firstSuccessTriggeredRecovery,
      incidentIdConsistent,
      outageDeliveredBeforeRecovery,
      allDeliveriesAccepted,
    },
    iphoneChecklist: [
      { type: 'outage', expectedTitle: 'Stone House 暂时无法访问', record: '核对 iPhone 锁屏/通知中心实际显示时间（北京时间）' },
      { type: 'recovery', expectedTitle: 'Stone House 已恢复访问', record: '核对 iPhone 锁屏/通知中心实际显示时间（北京时间），确认晚于故障通知' },
    ],
  };
}
